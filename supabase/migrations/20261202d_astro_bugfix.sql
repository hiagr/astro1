-- Bug fixes after device testing (only astro_* objects).
-- 1. astro_tick: End always ends a live session (active, awaiting_consent or locked), never errors, and is idempotent.
-- 4. Cancelled checkouts are recorded as 'cancelled' (payment) and labelled "Payment cancelled" (transaction meta.status = 'cancelled').

-- ---------- payments: 'cancelled' status ----------
alter table public.astro_payments drop constraint if exists astro_payments_status_check;
alter table public.astro_payments add constraint astro_payments_status_check check (status in ('created','pending','paid','failed','cancelled'));

-- ---------- transactions: free-form meta the client can read (e.g. {"status":"cancelled"}) ----------
alter table public.astro_transactions add column if not exists meta jsonb;

-- ---------- astro_tick: End wins over every other branch ----------
create or replace function public.astro_tick(p_session uuid, p_user uuid, p_end boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s astro_sessions; w astro_wallets; due int; aname text; idle_limit interval := interval '120 seconds';
begin
  select * into s from astro_sessions where id = p_session and user_id = p_user for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  select * into w from astro_wallets where user_id = p_user for update;
  if s.status = 'ended' then return astro_state(s, w); end if;
  select first_name into aname from astro_astrologers where id = s.astrologer_id;

  -- Explicit End: works in any live state (active, awaiting_consent after the trial, locked on low balance).
  -- Minutes are prepaid, so ending never charges anything more.
  if p_end then
    if now() - s.last_seen > idle_limit then
      update astro_sessions set status='ended', ended_at=s.last_seen, end_reason='idle' where id=s.id returning * into s;
    else
      update astro_sessions set status='ended', ended_at=now(), end_reason='user', last_seen=now() where id=s.id returning * into s;
    end if;
    return astro_state(s, w);
  end if;

  -- Closed tab / lost connection: end at the last heartbeat. Minutes are prepaid, so nothing more is charged.
  if now() - s.last_seen > idle_limit then
    update astro_sessions set status='ended', ended_at=s.last_seen, end_reason='idle' where id=s.id returning * into s;
    insert into astro_messages(session_id,user_id,astrologer_id,role,content)
      values (s.id,p_user,s.astrologer_id,'system','Chat ended automatically after 2 minutes without activity. You were not charged for the idle time.');
    return astro_state(s, w);
  end if;

  if s.mode = 'trial' and s.status = 'active' and extract(epoch from now()-s.started_at) >= s.trial_seconds then
    s.status := 'awaiting_consent';
    insert into astro_messages(session_id,user_id,astrologer_id,role,content)
      values (s.id,p_user,s.astrologer_id,'system','Free trial over. Continue at ₹'||s.rate||'/min only if you choose to. Nothing is charged automatically.');
  elsif s.mode in ('paid','pass') and s.status = 'active' then
    due := floor(extract(epoch from now()-s.paid_from) / s.minute_seconds)::int + 1;  -- current minute is prepaid
    while s.minutes_billed < due loop
      if s.mode = 'pass' then
        if w.pass_until > now() and w.pass_minutes > 0 then
          w.pass_minutes := w.pass_minutes - 1;
          s.minutes_billed := s.minutes_billed + 1; s.pass_minutes_used := s.pass_minutes_used + 1;
          insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
            values (p_user,'debit',0,'pass_minute','Chat with '||aname||' · Zo Pass minute '||s.minutes_billed,w.balance,s.id);
          continue;
        elsif w.balance >= s.rate then
          s.mode := 'paid';
          insert into astro_messages(session_id,user_id,astrologer_id,role,content)
            values (s.id,p_user,s.astrologer_id,'system','Zo Pass minutes used up. Now billing ₹'||s.rate||'/min from wallet.');
        else
          s.status := 'locked';
          insert into astro_messages(session_id,user_id,astrologer_id,role,content)
            values (s.id,p_user,s.astrologer_id,'system','Zo Pass minutes used up and wallet is low. Chat paused. Recharge to continue.');
          exit;
        end if;
      end if;
      if w.balance >= s.rate then
        w.balance := w.balance - s.rate;
        s.minutes_billed := s.minutes_billed + 1; s.amount_billed := s.amount_billed + s.rate;
        insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
          values (p_user,'debit',s.rate,'chat_minute','Chat with '||aname||' · minute '||s.minutes_billed,w.balance,s.id);
      else
        s.status := 'locked';
        insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
          values (p_user,'failed',s.rate,'chat_minute','Not charged: balance ₹'||w.balance||' below ₹'||s.rate||'/min. Chat paused.',w.balance,s.id);
        insert into astro_messages(session_id,user_id,astrologer_id,role,content)
          values (s.id,p_user,s.astrologer_id,'system','Balance ₹'||w.balance||' is below ₹'||s.rate||'. Chat paused, nothing charged. Recharge to continue.');
        exit;
      end if;
    end loop;
  end if;

  update astro_wallets set balance=w.balance, pass_minutes=w.pass_minutes, updated_at=now() where user_id=p_user;
  update astro_sessions set status=s.status, mode=s.mode, minutes_billed=s.minutes_billed, amount_billed=s.amount_billed,
    pass_minutes_used=s.pass_minutes_used, last_seen=now() where id=s.id returning * into s;
  return astro_state(s, w);
end $$;

-- ---------- astro_settle_payment: distinct 'cancelled' outcome ----------
drop function if exists public.astro_settle_payment(uuid,uuid,boolean,text,text);
create or replace function public.astro_settle_payment(p_payment uuid, p_user uuid, p_ok boolean, p_reason text default null, p_provider_payment text default null, p_cancelled boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p astro_payments; w astro_wallets; v_bonus int := 0; tid uuid;
begin
  -- wallet lock first: serialises settlements per user so the first-recharge bonus is granted once
  select * into w from astro_wallets where user_id=p_user for update;
  select * into p from astro_payments where id=p_payment and user_id=p_user for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  if p.status not in ('created','pending') then
    select id into tid from astro_transactions where ref_id=p.id and user_id=p_user and kind in ('recharge','pass') order by created_at limit 1;
    return jsonb_build_object('status',p.status,'balance',w.balance,'already',true,'bonus',p.bonus,'txn_id',tid,
      'reason',p.failure_reason,'pass_until',w.pass_until,'pass_minutes',w.pass_minutes,'pass_tarot',w.pass_tarot);
  end if;
  if not p_ok and p_cancelled then
    update astro_payments set status='cancelled', failure_reason=coalesce(p_reason,'Checkout closed'), settled_at=now() where id=p.id;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id,meta)
      values (p_user,'failed',p.amount,p.purpose,'Payment cancelled. No money taken.',w.balance,p.id,
              jsonb_build_object('status','cancelled','reason',coalesce(p_reason,'Checkout closed')))
      returning id into tid;
    return jsonb_build_object('status','cancelled','reason',coalesce(p_reason,'Checkout closed'),'balance',w.balance,'bonus',0,'txn_id',tid);
  end if;
  if not p_ok then
    update astro_payments set status='failed', failure_reason=coalesce(p_reason,'declined'), settled_at=now() where id=p.id;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id,meta)
      values (p_user,'failed',p.amount,p.purpose,'Payment failed: '||coalesce(p_reason,'declined')||'. No money taken.',w.balance,p.id,
              jsonb_build_object('status','failed','reason',coalesce(p_reason,'declined')))
      returning id into tid;
    insert into astro_notifications(user_id,kind,title,body,link)
      values (p_user,'payment','Payment failed','₹'||p.amount||' payment failed ('||coalesce(p_reason,'declined')||'). No money was taken.','#/wallet');
    return jsonb_build_object('status','failed','reason',coalesce(p_reason,'declined'),'balance',w.balance,'bonus',0,'txn_id',tid);
  end if;
  if p.purpose = 'recharge' then
    if not exists (select 1 from astro_payments where user_id=p_user and purpose='recharge' and status='paid') then
      v_bonus := least(100, (p.amount * 50) / 100);
    end if;
    update astro_payments set status='paid', provider_payment_id=p_provider_payment, settled_at=now(), bonus=v_bonus where id=p.id;
    update astro_wallets set balance = balance + p.amount, updated_at=now() where user_id=p_user returning * into w;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
      values (p_user,'credit',p.amount,'recharge','Wallet recharge ('||p.provider||' mode)',w.balance,p.id) returning id into tid;
    if v_bonus > 0 then
      update astro_wallets set balance = balance + v_bonus, updated_at=now() where user_id=p_user returning * into w;
      insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
        values (p_user,'credit',v_bonus,'bonus','First recharge bonus',w.balance,p.id);
    end if;
    insert into astro_notifications(user_id,kind,title,body,link)
      values (p_user,'payment','Payment successful','₹'||p.amount||' added to your wallet'||case when v_bonus>0 then ' + ₹'||v_bonus||' first recharge bonus' else '' end||'. Balance ₹'||w.balance||'.','#/wallet');
  else
    update astro_payments set status='paid', provider_payment_id=p_provider_payment, settled_at=now() where id=p.id;
    update astro_wallets set pass_until = greatest(coalesce(pass_until, now()), now()) + interval '30 days',
      pass_minutes = pass_minutes + 30, pass_tarot = pass_tarot + 3, updated_at=now() where user_id=p_user returning * into w;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
      values (p_user,'purchase',p.amount,'pass','Zo Pass · 30 days, 30 chat min, 3 Tarot. One-time, no auto-renew',w.balance,p.id) returning id into tid;
    insert into astro_notifications(user_id,kind,title,body,link)
      values (p_user,'pass','Zo Pass active','Valid till '||to_char(w.pass_until at time zone 'Asia/Kolkata','DD Mon YYYY')||'. '||w.pass_minutes||' chat minutes and '||w.pass_tarot||' Tarot readings available. No auto-renew.','#/pass');
  end if;
  return jsonb_build_object('status','paid','balance',w.balance,'bonus',v_bonus,'txn_id',tid,
    'pass_until',w.pass_until,'pass_minutes',w.pass_minutes,'pass_tarot',w.pass_tarot);
end $$;

-- Existing rows: checkouts the user closed were stored as failed. Re-label them as cancelled.
update public.astro_payments set status='cancelled'
  where status='failed' and failure_reason ilike any (array['%checkout closed%','%cancel%']);
update public.astro_transactions t set label='Payment cancelled. No money taken.',
    meta=jsonb_build_object('status','cancelled','reason',p.failure_reason)
  from public.astro_payments p
  where t.ref_id=p.id and t.user_id=p.user_id and t.direction='failed' and t.kind in ('recharge','pass') and p.status='cancelled';
update public.astro_transactions t set meta=jsonb_build_object('status','failed','reason',p.failure_reason)
  from public.astro_payments p
  where t.ref_id=p.id and t.user_id=p.user_id and t.direction='failed' and t.kind in ('recharge','pass') and p.status='failed' and t.meta is null;

revoke all on function public.astro_tick(uuid,uuid,boolean) from public, anon, authenticated;
revoke all on function public.astro_settle_payment(uuid,uuid,boolean,text,text,boolean) from public, anon, authenticated;
grant execute on function public.astro_tick(uuid,uuid,boolean), public.astro_settle_payment(uuid,uuid,boolean,text,text,boolean) to service_role;

-- Zo Astro full-feature build (docs/FEATURES.md): settings, favourites, predictions, notifications,
-- tarot follow-ups, tickets, busy astrologers, pending payments and first-recharge bonus.
-- Only astro_* objects. Clients keep read-own RLS; all writes go through astro-api (service role) or SECURITY DEFINER functions.

-- ---------- profiles ----------
alter table public.astro_profiles
  add column if not exists language text not null default 'hinglish' check (language in ('hinglish','hindi','english')),
  add column if not exists reply_language text not null default 'hinglish' check (reply_language in ('hinglish','hindi','english')),
  add column if not exists notif jsonb not null default '{"astro":true,"horoscope":true,"offers":true,"whatsapp":false}'::jsonb,
  add column if not exists chart_style text not null default 'north' check (chart_style in ('north','south')),
  add column if not exists favs text[] not null default '{}',
  add column if not exists notif_ask jsonb not null default '{"count":0,"last":null}'::jsonb,
  add column if not exists first_reading jsonb,
  add column if not exists last_horoscope_notif date,
  add column if not exists deleted_at timestamptz;

-- ---------- astrologers ----------
alter table public.astro_astrologers add column if not exists busy boolean not null default false;
update public.astro_astrologers set busy = true where id = 'jyotish';

-- ---------- sessions ----------
alter table public.astro_sessions
  add column if not exists cliffhanger_sent boolean not null default false,
  add column if not exists rating_tags text[] not null default '{}',
  add column if not exists feedback text;

-- ---------- payments: pending state + bonus ----------
alter table public.astro_payments drop constraint if exists astro_payments_status_check;
alter table public.astro_payments add constraint astro_payments_status_check check (status in ('created','pending','paid','failed'));
alter table public.astro_payments
  add column if not exists pending_at timestamptz,
  add column if not exists bonus int not null default 0;

-- ---------- tarot follow-ups ----------
alter table public.astro_tarot
  add column if not exists picks int[] not null default '{}',
  add column if not exists followup_until timestamptz,
  add column if not exists followups jsonb not null default '[]'::jsonb;

-- ---------- horoscopes: today/tomorrow share the daily row, week has its own ----------
alter table public.astro_horoscopes add column if not exists period text not null default 'day' check (period in ('day','week'));
alter table public.astro_horoscopes drop constraint if exists astro_horoscopes_pkey;
alter table public.astro_horoscopes add primary key (sign, day, period);

-- ---------- predictions ----------
create table if not exists public.astro_predictions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  area text not null,
  window_from date not null,
  window_to date not null,
  text text not null,
  astrologer_id text references public.astro_astrologers(id),
  session_id uuid references public.astro_sessions(id) on delete set null,
  said_at timestamptz not null default now(),
  source text not null check (source in ('first_reading','chat')),
  outcome text check (outcome in ('happened','not_happened')),
  created_at timestamptz not null default now()
);
create index if not exists astro_pred_user_idx on public.astro_predictions(user_id, window_from);
create index if not exists astro_pred_session_idx on public.astro_predictions(session_id);
create index if not exists astro_pred_astro_idx on public.astro_predictions(astrologer_id);

-- ---------- notifications ----------
create table if not exists public.astro_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null default '',
  link text,
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists astro_notif_user_idx on public.astro_notifications(user_id, created_at desc);

-- ---------- support tickets ----------
create table if not exists public.astro_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  description text not null,
  tx_id uuid references public.astro_transactions(id) on delete set null,
  message_id bigint references public.astro_messages(id) on delete set null,
  status text not null default 'open' check (status in ('open','resolved','refunded')),
  reply text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists astro_tickets_user_idx on public.astro_tickets(user_id, created_at desc);
create index if not exists astro_tickets_tx_idx on public.astro_tickets(tx_id);
create index if not exists astro_tickets_msg_idx on public.astro_tickets(message_id);

-- ---------- notify-me when a busy astrologer is free ----------
create table if not exists public.astro_notify_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  astrologer_id text not null references public.astro_astrologers(id),
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  primary key (user_id, astrologer_id)
);
create index if not exists astro_notify_astro_idx on public.astro_notify_requests(astrologer_id);

alter table public.astro_predictions enable row level security;
alter table public.astro_notifications enable row level security;
alter table public.astro_tickets enable row level security;
alter table public.astro_notify_requests enable row level security;
create policy astro_pred_own on public.astro_predictions for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_notif_own on public.astro_notifications for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_tickets_own on public.astro_tickets for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_notify_own on public.astro_notify_requests for select to authenticated using ((select auth.uid()) = user_id);

-- ---------- chat state: expose cliffhanger_sent ----------
create or replace function public.astro_state(s public.astro_sessions, w public.astro_wallets)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'session_id', s.id, 'astrologer_id', s.astrologer_id, 'status', s.status, 'mode', s.mode,
    'rate', s.rate, 'minute_seconds', s.minute_seconds,
    'trial_left', case when s.mode='trial' then greatest(0, s.trial_seconds - extract(epoch from now()-s.started_at))::int else 0 end,
    'minute_left', case when s.mode in ('paid','pass') and s.status='active' and s.paid_from is not null
        then greatest(0, s.minutes_billed*s.minute_seconds - extract(epoch from now()-s.paid_from))::int else 0 end,
    'minutes_billed', s.minutes_billed, 'amount_billed', s.amount_billed, 'pass_minutes_used', s.pass_minutes_used,
    'balance', w.balance, 'pass_active', coalesce(w.pass_until > now(), false), 'pass_minutes', w.pass_minutes,
    'end_reason', s.end_reason, 'started_at', s.started_at, 'cliffhanger_sent', s.cliffhanger_sent)
$$;

-- ---------- payments: pending allowed, first-recharge bonus, notifications ----------
create or replace function public.astro_settle_payment(p_payment uuid, p_user uuid, p_ok boolean, p_reason text default null, p_provider_payment text default null)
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
      'pass_until',w.pass_until,'pass_minutes',w.pass_minutes,'pass_tarot',w.pass_tarot);
  end if;
  if not p_ok then
    update astro_payments set status='failed', failure_reason=coalesce(p_reason,'declined'), settled_at=now() where id=p.id;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
      values (p_user,'failed',p.amount,p.purpose,'Payment failed: '||coalesce(p_reason,'declined')||'. No money taken.',w.balance,p.id)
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

-- ---------- tarot follow-up question charge: pass Tarot credit first, then wallet (no free reading) ----------
create or replace function public.astro_tarot_followup_charge(p_user uuid, p_price int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare w astro_wallets;
begin
  select * into w from astro_wallets where user_id=p_user for update;
  if w.pass_until > now() and w.pass_tarot > 0 then
    update astro_wallets set pass_tarot=pass_tarot-1, updated_at=now() where user_id=p_user returning * into w;
    return jsonb_build_object('ok',true,'via','pass','price',0,'balance',w.balance);
  elsif w.balance >= p_price then
    update astro_wallets set balance=balance-p_price, updated_at=now() where user_id=p_user returning * into w;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after)
      values (p_user,'debit',p_price,'tarot','Tarot follow-up question',w.balance);
    return jsonb_build_object('ok',true,'via','wallet','price',p_price,'balance',w.balance);
  end if;
  return jsonb_build_object('ok',false,'error','need_recharge','balance',w.balance,'price',p_price);
end $$;

revoke all on function public.astro_state(public.astro_sessions, public.astro_wallets) from public, anon, authenticated;
revoke all on function public.astro_settle_payment(uuid,uuid,boolean,text,text) from public, anon, authenticated;
revoke all on function public.astro_tarot_followup_charge(uuid,int) from public, anon, authenticated;
grant execute on function public.astro_state(public.astro_sessions, public.astro_wallets),
  public.astro_settle_payment(uuid,uuid,boolean,text,text), public.astro_tarot_followup_charge(uuid,int) to service_role;

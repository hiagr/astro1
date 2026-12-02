-- Zo Astro core schema. All tables prefixed astro_ so they can share a project.
create extension if not exists pgcrypto;

create table if not exists public.astro_astrologers (
  id text primary key,
  name text not null,
  first_name text not null,
  spec text not null,
  short text not null,
  langs text not null,
  areas text[] not null default '{}',
  quote text not null,
  asks text[] not null default '{}',
  voice text not null,
  rate int not null default 20 check (rate > 0),
  rating numeric(2,1) not null default 4.8,
  reviews int not null default 0,
  experience text,
  sort int not null default 100,
  active boolean not null default true
);

create table if not exists public.astro_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  phone text unique not null,
  name text,
  gender text check (gender in ('female','male','other')),
  dob date,
  tob time,
  tob_unknown boolean not null default false,
  place text,
  lat double precision,
  lon double precision,
  interests text[] not null default '{}',
  chart jsonb,
  fast_timers boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.astro_wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance int not null default 0 check (balance >= 0),
  trial_used boolean not null default false,
  free_tarot_used boolean not null default false,
  pass_until timestamptz,
  pass_minutes int not null default 0 check (pass_minutes >= 0),
  pass_tarot int not null default 0 check (pass_tarot >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.astro_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  purpose text not null check (purpose in ('recharge','pass')),
  amount int not null check (amount > 0),
  status text not null default 'created' check (status in ('created','paid','failed')),
  provider text not null default 'test' check (provider in ('test','razorpay')),
  provider_order_id text,
  provider_payment_id text,
  failure_reason text,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists astro_pay_user_idx on public.astro_payments(user_id);

create table if not exists public.astro_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  direction text not null check (direction in ('credit','debit','purchase','failed')),
  amount int not null,
  kind text not null,
  label text not null,
  balance_after int,
  ref_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists astro_txn_user_idx on public.astro_transactions(user_id, created_at desc);

create table if not exists public.astro_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  astrologer_id text not null references public.astro_astrologers(id),
  mode text not null check (mode in ('trial','paid','pass')),
  status text not null default 'active' check (status in ('active','awaiting_consent','locked','ended')),
  rate int not null,
  minute_seconds int not null default 60,
  trial_seconds int not null default 0,
  started_at timestamptz not null default now(),
  paid_from timestamptz,
  minutes_billed int not null default 0,
  amount_billed int not null default 0,
  pass_minutes_used int not null default 0,
  last_seen timestamptz not null default now(),
  ended_at timestamptz,
  end_reason text,
  rating int check (rating between 1 and 5)
);
create index if not exists astro_sess_user_idx on public.astro_sessions(user_id, started_at desc);
create index if not exists astro_sess_astro_idx on public.astro_sessions(astrologer_id);

create table if not exists public.astro_messages (
  id bigserial primary key,
  session_id uuid not null references public.astro_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  astrologer_id text not null references public.astro_astrologers(id),
  role text not null check (role in ('user','assistant','system')),
  content text not null,
  meta jsonb,
  created_at timestamptz not null default now()
);
create index if not exists astro_msg_thread_idx on public.astro_messages(user_id, astrologer_id, id);
create index if not exists astro_msg_session_idx on public.astro_messages(session_id);
create index if not exists astro_msg_astro_idx on public.astro_messages(astrologer_id);

create table if not exists public.astro_otps (
  phone text primary key,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  sent_count int not null default 1,
  window_start timestamptz not null default now()
);

create table if not exists public.astro_tarot (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  topic text,
  question text,
  cards jsonb not null,
  reading text not null,
  paid_via text not null,
  price int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists astro_tarot_user_idx on public.astro_tarot(user_id, created_at desc);

create table if not exists public.astro_horoscopes (
  sign int not null check (sign between 0 and 11),
  day date not null,
  body jsonb not null,
  primary key (sign, day)
);

-- RLS: clients can only read their own rows; every write goes through the astro-api edge function.
alter table public.astro_astrologers enable row level security;
alter table public.astro_profiles enable row level security;
alter table public.astro_wallets enable row level security;
alter table public.astro_payments enable row level security;
alter table public.astro_transactions enable row level security;
alter table public.astro_sessions enable row level security;
alter table public.astro_messages enable row level security;
alter table public.astro_otps enable row level security;
alter table public.astro_tarot enable row level security;
alter table public.astro_horoscopes enable row level security;

create policy astro_astrologers_read on public.astro_astrologers for select to anon, authenticated using (active);
create policy astro_profiles_own on public.astro_profiles for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_wallets_own on public.astro_wallets for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_payments_own on public.astro_payments for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_txn_own on public.astro_transactions for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_sessions_own on public.astro_sessions for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_messages_own on public.astro_messages for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_tarot_own on public.astro_tarot for select to authenticated using ((select auth.uid()) = user_id);
create policy astro_horoscopes_read on public.astro_horoscopes for select to authenticated using (true);
-- astro_otps: no policies (service role only)

-- ---------- Billing engine (server-side clock) ----------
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
    'end_reason', s.end_reason, 'started_at', s.started_at)
$$;

create or replace function public.astro_tick(p_session uuid, p_user uuid, p_end boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s astro_sessions; w astro_wallets; due int; aname text; idle_limit interval := interval '120 seconds';
begin
  select * into s from astro_sessions where id = p_session and user_id = p_user for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  select * into w from astro_wallets where user_id = p_user for update;
  if s.status = 'ended' then return astro_state(s, w); end if;
  select first_name into aname from astro_astrologers where id = s.astrologer_id;

  -- Closed tab / lost connection: end at the last heartbeat. Minutes are prepaid, so nothing more is charged.
  if now() - s.last_seen > idle_limit then
    update astro_sessions set status='ended', ended_at=s.last_seen, end_reason='idle' where id=s.id returning * into s;
    insert into astro_messages(session_id,user_id,astrologer_id,role,content)
      values (s.id,p_user,s.astrologer_id,'system','Chat ended automatically after 2 minutes without activity. You were not charged for the idle time.');
    return astro_state(s, w);
  end if;

  if p_end then
    update astro_sessions set status='ended', ended_at=now(), end_reason='user', last_seen=now() where id=s.id returning * into s;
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

create or replace function public.astro_start(p_user uuid, p_astro text, p_fast boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare w astro_wallets; a astro_astrologers; s astro_sessions; m text; old uuid;
begin
  select * into a from astro_astrologers where id = p_astro and active;
  if not found then return jsonb_build_object('error','unknown_astrologer'); end if;
  -- one live chat per user: end any other open session first
  for old in select id from astro_sessions where user_id=p_user and status<>'ended' loop
    perform astro_tick(old, p_user, true);
    update astro_sessions set end_reason='switched' where id=old and end_reason='user';
  end loop;
  select * into w from astro_wallets where user_id = p_user for update;
  if not w.trial_used then m := 'trial';
  elsif w.pass_until > now() and w.pass_minutes > 0 then m := 'pass';
  elsif w.balance >= a.rate then m := 'paid';
  else return jsonb_build_object('error','need_recharge','balance',w.balance,'rate',a.rate); end if;
  insert into astro_sessions(user_id, astrologer_id, mode, rate, minute_seconds, trial_seconds, paid_from)
    values (p_user, a.id, m, a.rate, case when p_fast then 30 else 60 end,
            case when m='trial' then (case when p_fast then 30 else 120 end) else 0 end,
            case when m='trial' then null else now() end)
    returning * into s;
  if m = 'trial' then update astro_wallets set trial_used = true, updated_at=now() where user_id = p_user; end if;
  return astro_tick(s.id, p_user, false);
end $$;

-- Explicit consent after the trial, or resume after a recharge.
create or replace function public.astro_continue(p_session uuid, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s astro_sessions; w astro_wallets; m text;
begin
  select * into s from astro_sessions where id=p_session and user_id=p_user for update;
  if not found or s.status not in ('awaiting_consent','locked') then return jsonb_build_object('error','not_resumable'); end if;
  select * into w from astro_wallets where user_id=p_user;
  if w.pass_until > now() and w.pass_minutes > 0 then m := 'pass';
  elsif w.balance >= s.rate then m := 'paid';
  else return jsonb_build_object('error','need_recharge','balance',w.balance,'rate',s.rate); end if;
  update astro_sessions set mode=m, status='active', last_seen=now(),
    paid_from = now() - make_interval(secs => s.minutes_billed * s.minute_seconds)  -- next tick bills the next minute now
    where id=s.id;
  insert into astro_messages(session_id,user_id,astrologer_id,role,content)
    values (s.id,p_user,s.astrologer_id,'system',case when m='pass' then 'Continuing on Zo Pass minutes.' else 'Continuing at ₹'||s.rate||'/min from wallet.' end);
  return astro_tick(s.id, p_user, false);
end $$;

create or replace function public.astro_settle_payment(p_payment uuid, p_user uuid, p_ok boolean, p_reason text default null, p_provider_payment text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p astro_payments; w astro_wallets;
begin
  select * into p from astro_payments where id=p_payment and user_id=p_user for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  if p.status <> 'created' then
    select * into w from astro_wallets where user_id=p_user;
    return jsonb_build_object('status',p.status,'balance',w.balance,'already',true);
  end if;
  if not p_ok then
    update astro_payments set status='failed', failure_reason=coalesce(p_reason,'declined'), settled_at=now() where id=p.id;
    select * into w from astro_wallets where user_id=p_user;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
      values (p_user,'failed',p.amount,p.purpose,'Payment failed: '||coalesce(p_reason,'declined')||'. No money taken.',w.balance,p.id);
    return jsonb_build_object('status','failed','reason',coalesce(p_reason,'declined'),'balance',w.balance);
  end if;
  update astro_payments set status='paid', provider_payment_id=p_provider_payment, settled_at=now() where id=p.id;
  if p.purpose = 'recharge' then
    update astro_wallets set balance = balance + p.amount, updated_at=now() where user_id=p_user returning * into w;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
      values (p_user,'credit',p.amount,'recharge','Wallet recharge ('||p.provider||' mode)',w.balance,p.id);
  else
    update astro_wallets set pass_until = greatest(coalesce(pass_until, now()), now()) + interval '30 days',
      pass_minutes = pass_minutes + 30, pass_tarot = pass_tarot + 3, updated_at=now() where user_id=p_user returning * into w;
    insert into astro_transactions(user_id,direction,amount,kind,label,balance_after,ref_id)
      values (p_user,'purchase',p.amount,'pass','Zo Pass · 30 days, 30 chat min, 3 Tarot. One-time, no auto-renew',w.balance,p.id);
  end if;
  return jsonb_build_object('status','paid','balance',w.balance,'pass_until',w.pass_until,'pass_minutes',w.pass_minutes,'pass_tarot',w.pass_tarot);
end $$;

-- Tarot: pass credit, then first free reading, then wallet.
create or replace function public.astro_tarot_charge(p_user uuid, p_price int, p_commit boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare w astro_wallets; via text;
begin
  select * into w from astro_wallets where user_id=p_user for update;
  if w.pass_until > now() and w.pass_tarot > 0 then via := 'pass';
  elsif not w.free_tarot_used then via := 'free';
  elsif w.balance >= p_price then via := 'wallet';
  else return jsonb_build_object('ok',false,'error','need_recharge','balance',w.balance,'price',p_price); end if;
  if p_commit then
    if via='pass' then update astro_wallets set pass_tarot=pass_tarot-1 where user_id=p_user returning * into w;
    elsif via='free' then update astro_wallets set free_tarot_used=true where user_id=p_user returning * into w;
    else
      update astro_wallets set balance=balance-p_price where user_id=p_user returning * into w;
      insert into astro_transactions(user_id,direction,amount,kind,label,balance_after) values (p_user,'debit',p_price,'tarot','Tarot reading',w.balance);
    end if;
  end if;
  return jsonb_build_object('ok',true,'via',via,'price',case when via='wallet' then p_price else 0 end,'balance',w.balance);
end $$;

revoke all on function public.astro_tick(uuid,uuid,boolean) from public, anon, authenticated;
revoke all on function public.astro_start(uuid,text,boolean) from public, anon, authenticated;
revoke all on function public.astro_continue(uuid,uuid) from public, anon, authenticated;
revoke all on function public.astro_settle_payment(uuid,uuid,boolean,text,text) from public, anon, authenticated;
revoke all on function public.astro_tarot_charge(uuid,int,boolean) from public, anon, authenticated;
revoke all on function public.astro_state(public.astro_sessions, public.astro_wallets) from public, anon, authenticated;
grant execute on function public.astro_tick(uuid,uuid,boolean), public.astro_start(uuid,text,boolean), public.astro_continue(uuid,uuid),
  public.astro_settle_payment(uuid,uuid,boolean,text,text), public.astro_tarot_charge(uuid,int,boolean),
  public.astro_state(public.astro_sessions, public.astro_wallets) to service_role;

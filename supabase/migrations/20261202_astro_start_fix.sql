-- astro_start: check the user can afford the new chat BEFORE ending their current one.
create or replace function public.astro_start(p_user uuid, p_astro text, p_fast boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare w astro_wallets; a astro_astrologers; s astro_sessions; m text; old uuid;
begin
  select * into a from astro_astrologers where id = p_astro and active;
  if not found then return jsonb_build_object('error','unknown_astrologer'); end if;
  select * into w from astro_wallets where user_id = p_user for update;
  if not w.trial_used then m := 'trial';
  elsif w.pass_until > now() and w.pass_minutes > 0 then m := 'pass';
  elsif w.balance >= a.rate then m := 'paid';
  else return jsonb_build_object('error','need_recharge','balance',w.balance,'rate',a.rate); end if;
  for old in select id from astro_sessions where user_id=p_user and status<>'ended' loop
    perform astro_tick(old, p_user, true);
    update astro_sessions set end_reason='switched' where id=old and end_reason='user';
  end loop;
  select * into w from astro_wallets where user_id = p_user;
  if m='paid' and w.balance < a.rate then return jsonb_build_object('error','need_recharge','balance',w.balance,'rate',a.rate); end if;
  insert into astro_sessions(user_id, astrologer_id, mode, rate, minute_seconds, trial_seconds, paid_from)
    values (p_user, a.id, m, a.rate, case when p_fast then 30 else 60 end,
            case when m='trial' then (case when p_fast then 30 else 120 end) else 0 end,
            case when m='trial' then null else now() end)
    returning * into s;
  if m = 'trial' then update astro_wallets set trial_used = true, updated_at=now() where user_id = p_user; end if;
  return astro_tick(s.id, p_user, false);
end $$;
revoke all on function public.astro_start(uuid,text,boolean) from public, anon, authenticated;
grant execute on function public.astro_start(uuid,text,boolean) to service_role;

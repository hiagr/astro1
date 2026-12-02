-- Pricing decision (Himanshu, 2026-12-02): astrologer rates tiered by seniority,
-- first-recharge bonus 20% of the pack capped at ₹200 (was 50% capped at ₹100).
-- Applied live via execute_sql on 2026-12-02.
update astro_astrologers set rate = case id
  when 'vishnu' then 30 when 'jyotish' then 25 when 'neha' then 25
  when 'aarohi' then 20 when 'meera' then 20
  when 'komal' then 15 when 'rhea' then 15 end
where id in ('vishnu','jyotish','neha','aarohi','meera','komal','rhea');

do $$ declare d text; begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where proname='astro_settle_payment' and pronargs=6;
  d := replace(d, 'least(100, (p.amount * 50) / 100)', 'least(200, (p.amount * 20) / 100)');
  execute d;
end $$;

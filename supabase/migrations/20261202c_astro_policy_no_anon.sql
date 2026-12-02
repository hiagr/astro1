-- Advisor 0012: new astro_* read-own policies also exclude anonymous-auth JWTs (the project allows anonymous sign-ins for other apps).
-- Strictly narrower than before; Zo Astro users are never anonymous.
alter policy astro_pred_own on public.astro_predictions
  using ((select auth.uid()) = user_id and (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false)) = false);
alter policy astro_notif_own on public.astro_notifications
  using ((select auth.uid()) = user_id and (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false)) = false);
alter policy astro_tickets_own on public.astro_tickets
  using ((select auth.uid()) = user_id and (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false)) = false);
alter policy astro_notify_own on public.astro_notify_requests
  using ((select auth.uid()) = user_id and (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false)) = false);

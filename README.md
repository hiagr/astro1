# Zo Astro (demo build)

Standalone Zo Astro app: AI astrologer chat with per-minute billing, Kundli, daily horoscope, Tarot, wallet and Zo Pass.

- **Android APK**: built by GitHub Actions on every push to `main`. Download from the `latest-apk` release (or the run's `zo-astro-apk` artifact).
- **Backend**: Supabase project `zswprkgcfhhtbkqzlmsi` (Postgres + Auth + one edge function `astro-api`).
- **Web**: `web/` is the same app as a static PWA; it can be hosted anywhere (optional).

## Architecture

| Piece | Where | Notes |
|---|---|---|
| UI | `web/` (vanilla JS, hash router) | Bundled into the APK by Capacitor 7 (`android/`) |
| Login | `astro-api` `otp.*` | Phone + 6-digit OTP, hashed, 5 min expiry, 5 sends/hour, 5 attempts. **Demo mode returns the OTP to the app instead of sending SMS** (`ASTRO_DEMO_OTP=false` + plug an SMS provider in `otp.request` for production). Creates a Supabase Auth user and returns a real session. |
| Data | `supabase/migrations/` | All tables prefixed `astro_`, RLS on, clients can only **read their own rows**. Every write goes through the edge function. |
| Billing | `astro_tick` / `astro_start` / `astro_continue` (Postgres) | Server clock of record. Each minute is prepaid at its start. Trial (2 min, or 30 s with "Fast demo timers") ends in an explicit consent step, never a silent switch to paid. Low balance pauses the chat and logs a visible "not charged" entry. No heartbeat for 2 min ends the chat; idle time is not billed. |
| AI | `astro-api` `chat.send`, `tarot.draw`, `horoscope` | Claude (`ASTRO_MODEL`, default `claude-opus-5-5`, effort low) with persona prompts and the user's chart. Without `ANTHROPIC_API_KEY`, falls back to topic-aware scripted replies labelled "offline reply". |
| Payments | `astro-api` `pay.*` + `astro_settle_payment` | **Test mode only.** Built-in test checkout (success / simulated failure). If `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` (test keys) are set, uses Razorpay Checkout with server-side signature verification. Zo Pass is a one-time 30-day purchase, no auto-renew. |

## Pricing (from the Astro Chat Action Plan)
₹20/min chat · first chat free (2 min) · Tarot ₹49 (first reading free) · Zo Pass ₹199 / 30 days = 30 chat min + 3 Tarot.

## Edge function secrets (Supabase → Edge Functions → Secrets)
- `ANTHROPIC_API_KEY` (optional, enables live AI)
- `ASTRO_MODEL` (optional)
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` (optional, test keys only)
- `ASTRO_DEMO_OTP=false` to stop returning OTPs (needs an SMS provider)

## Known demo shortcuts
- Chart maths is an approximation (sun, moon, nodes, lagna); use Swiss Ephemeris for production.
- APK is signed with a demo key committed in `signing/` so builds install as updates. Not for Play Store.
- supabase-js and fonts load from CDNs, so the app needs internet on first launch.

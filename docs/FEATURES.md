# Zo Astro: full-feature build contract (PRD S01 to S36)

Source of truth for screens: the PRD (screens S01 to S36). This file fixes the API contract and file ownership so four agents can build in parallel without stepping on each other.

## Ground rules (everyone)
- Demo app, payments are TEST mode only. Never real money.
- No native `alert()`, `confirm()` or `prompt()`. Use `Z.ask()` / `Z.openSheet()`.
- Escape every server or user value with `Z.esc()` before it goes into HTML.
- Dark purple ZO Play theme. Reuse classes from `web/styles.css` (`btn`, `btn2`, `btn3`, `card`, `kv`, `chip`, `sheet`, `top`, `small`, `mut`, `gold`, `ok`, `h2`...). Put new CSS in `web/mods.css` under a `/* ---- <module> ---- */` header (append only, never edit another module's section).
- Every API call goes through `Z.api(action, payload)` (POST to the `astro-api` edge function). Errors throw with `e.code`; show `Z.errText(e)`; add new codes to `Z.ERR`.
- Hinglish copy where the PRD uses it, otherwise plain English.
- Fast demo timers must keep working.
- Supabase project id `zswprkgcfhhtbkqzlmsi`. It also hosts unrelated game tables: only touch `astro_*` objects.

## File ownership
| Agent | Owns (may edit) | Must not edit |
|---|---|---|
| backend | `supabase/**` (new migration files + `functions/astro-api/*`), deploys | `web/**` |
| onboard | `web/mod-onboard.js`, its section of `web/mods.css` | everything else |
| discover | `web/app.js` (existing home, astro, chat, chats, horoscope screens), `web/mod-discover.js`, its css section | other mod files |
| money/account | `web/mod-money.js`, `web/mod-account.js`, their css sections | `app.js` |

Modules register screens with `Z.routes.<name> = async (arg) => {...}`. Overriding an existing route (e.g. `Z.routes.wallet`) replaces the old screen. The router calls `routes[name](arg)` for `#/name/arg`. Tabbed routes: home, chats, kundli, tarot, profile.

## New / changed API actions (backend implements exactly this)
All need a signed-in user unless marked public. Response JSON shown.

### Config and account
- `config` (public) → `{ min_version: "1.0.0", latest_version, maintenance: null | { until, message }, trial_seconds, rate: 20, tarot: 49, pass: 199, packs: [50,100,200,500,1000], custom_min: 50, custom_max: 10000, first_recharge_bonus: { pct: 50, cap: 100 } }`
- `me` adds: `profile.language` ('hinglish'|'hindi'|'english'), `profile.reply_language`, `profile.notif` ({astro, horoscope, offers, whatsapp} booleans), `profile.chart_style` ('north'|'south'), `profile.favs` (astrologer ids), `profile.notif_ask` ({count, last}), `unread` (notification count), `first_recharge_eligible` (bool), `busy` (astrologer ids currently busy).
- `settings.save` accepts any of: `fast_timers, language, reply_language, notif, chart_style, notif_ask` → `{ profile }`.
- `fav.toggle {astrologer_id}` → `{ favs }`
- `chat.clear_history` → `{ ok }` (deletes this user's messages for ended sessions)
- `account.delete` → `{ ok, delete_after }` (sets `deleted_at`, wallet forfeited, 7-day grace; signing in again during grace restores)

### Onboarding
- `reading.first` → `{ insight: { area, window_from, window_to, text, reason }, cliffhanger: "text to blur", astrologer_id, trial_seconds, trial_used }`. Saves the insight as a prediction (source 'first_reading'). Idempotent: returns the stored one on repeat calls.

### Chat additions
- `chat.state` shape (from `astro_tick`) unchanged; new fields: `cliffhanger_sent` (bool).
- Server inserts one cliffhanger assistant message (meta `{cliffhanger:true}`) when a trial has <= 15 s left (on tick or send).
- `chat.end` response adds `summary: { duration_s, free_s, amount, predictions: [prediction], next_followup }`. Predictions are extracted from this session's assistant messages (AI if key set, else regex on "D Mon se D Mon YYYY" windows).
- `chat.rate {session_id, rating, tags: [..], feedback}` (tags from: Accurate, Caring, Too generic, Contradicted, Wrong answer).
- `chat.report {message_id, reason}` → creates a support ticket pre-filled → `{ ticket }`.
- `notify.busy {astrologer_id}` → `{ ok }` (records a notify-me request; notification sent when free).

### Predictions (S20)
- `predictions.list` → `{ predictions: [{ id, area, window_from, window_to, text, astrologer_id, said_at, source, outcome: null|'happened'|'not_happened' }] }`
- `predictions.mark {id, outcome}` → `{ prediction }`

### Notifications (S21)
- `notif.list` → `{ items: [{ id, kind, title, body, link, created_at, read }] }` (30 days)
- `notif.read {id?}` → `{ unread }` (no id = mark all read)
- Server creates notifications on: welcome, payment success/failure, pass bought, prediction saved, prediction window opening soon (seeded at save time with `created_at` = now for demo), daily horoscope (one per day on first `me` call).

### Horoscope (S13)
- `horoscope {sign, period: 'today'|'tomorrow'|'week'}` → same shape as now plus `period`.

### Kundli (S22)
- `profile.chart` gains: `planets: [{ key:'Su'|'Mo'|'Ma'|'Me'|'Ju'|'Ve'|'Sa'|'Ra'|'Ke', name, sign, sign_name, house, deg (0-30, 1 decimal), retro }]`, `lagna_deg`, `dosh: { mangal: {present, note}, kaal_sarp: {present, note}, sade_sati: {present, phase, note} }`. Recomputed on `profile.save`; backend backfills existing profiles in the migration or on next `me`.

### Tarot (S23, S24)
- `tarot.draw {topic, question, picks: [3 indexes 0-5]}` unchanged response, plus `followup_until` (10 min from first follow-up message; null until then).
- `tarot.ask {reading_id, text}` → `{ reply, charged: {via, price} | null, followup_until }`. Free while inside the 10-minute window (window starts at the first ask); after that each question costs ₹49 (pass Tarot credit first, then wallet; 402 need_recharge).
- `tarot.list` → `{ readings: [...] }` last 20 with their follow-up messages.

### Money (S25 to S28)
- `pay.create {purpose:'recharge', amount}` accepts packs or a custom amount within `custom_min..custom_max`.
- First successful recharge gets a bonus of 50% capped at ₹100, as a separate credit transaction labelled "First recharge bonus". `pay.confirm` response adds `bonus`, `balance`, `txn_id`.
- Test checkout supports `outcome: 'pending'` → payment stays pending; `pay.status {payment_id}` returns `{ status }` and settles pending payments as success after ~8 s (demo of S27 pending).
- `wallet.tx {id}` → `{ tx, payment }` detail for a ledger row (invoice view built client-side).
- Zo Pass: unchanged price; if active, buying again extends by 30 days from current expiry ("Extend").

### Support (S32)
- `ticket.create {type, description, tx_id?, message_id?}` → `{ ticket }`
- `ticket.list` → `{ tickets: [{ id, type, description, status:'open'|'resolved'|'refunded', created_at, reply }] }`
- Demo: tickets of type "Payment" auto-resolve with a reply after creation.

### Astrologer availability (S34)
- `astro_astrologers.busy` boolean column; seed `jyotish` as busy. `chat.start` on a busy astrologer → 409 `astrologer_busy` with `{ alternatives: [ids] }`.

## Screen map (who builds what)
- onboard: S01 splash (logo, max 1.5 s, calls `config`, routes to S02/S03/S10/S36), S02 language (first launch, stored locally before login and saved to profile after), S03/S04 login polish (terms line, 30 s resend, attempts), S05 birth details (age 13+ block, inline errors, autocomplete), S06 life areas as its own step (11 chips, min 1, max 3, toast on 4th), S07 making Kundli (ticking steps, 10 s timeout), S08 first reading (chart thumb, insight, blurred cliffhanger, matched astrologer CTA), S09 notification soft ask (sheet after first chat summary, "Haan, batana" / "Abhi nahi", max 2 asks; exposes `Z.maybeAskNotif()`), S33 connection lost banner (global, listens to online/offline and `api` network errors), S36 update / maintenance screen.
- discover: S10 home (bell with unread dot → `#/notifications`, quick-question chips by interests, next predicted window card, favourite astrologer), S11 all astrologers (`#/astrologers`, filter chips, sort, busy state), S12 profile (favourite toggle, AI tag, topics), S13 horoscope tabs Today/Tomorrow/Week + share (Web Share API with text, fallback copy), S14 start-chat sheet (state-based CTA, 3 suggested questions + type my own), S15 to S17 chat polish (typing indicator, 500-char limit, "soch rahi hain" after 15 s, cliffhanger message style, low-balance banner with inline Add, paid timer bar), S18 summary (duration, free, charged, predictions card, rating stars + tags + feedback box at <= 3), S19 chats (unread, previews), S34 busy sheet, S35 empty chats, long-press astrologer message → Report (calls `chat.report`). Call `Z.maybeAskNotif?.()` after the summary sheet closes.
- money/account: S20 predictions (`#/predictions`, tabs Upcoming/Active/Past, Did it happen?), S21 notifications (`#/notifications`, mark all read, deep links), S22 Kundli tabs Chart/Planets/Dasha/Dosh with Zo Pass locks and North/South chart style, birth-time-unknown banner, S23 tarot pick (topic chips, 200-char question, 6 face-down cards pick 3), S24 reading (flip animation, follow-up chat with 10-minute window), S25 wallet (balance, minutes it buys, pass card, ledger, row → detail/invoice), S26 add money (6 packs incl. custom, first-recharge bonus banner, GST note), S27 payment result (success/failure/pending polling), S28 Zo Pass (`#/pass`, comparison table, Extend), S29 profile (links: birth profiles, predictions, favourites, transactions, settings, help, version), S30 birth profiles (edit with regenerate warning), S31 settings (`#/settings`: language, reply language, notification toggles, chart style, fast timers, clear chat history, delete account, log out), S32 help (`#/help`: issue chips, transaction picker, description, my tickets).

`payFlow(purpose, amount, after)` and `rechargeSheet()` live in app.js and are exposed on `Z`; the money module may replace them by assigning `Z.payFlow = ...` and `Z.rechargeSheet = ...` (app.js calls them through `Z` after the discover agent switches its call sites; until then both exist).

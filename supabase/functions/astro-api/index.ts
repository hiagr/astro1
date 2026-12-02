// Zo Astro API: one edge function, routed by `action`.
// Auth is checked here (verify_jwt is off so the OTP login actions can run before a session exists).
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk";
import { computeChart, RASHI, RASHI_EN } from "./chart.ts";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const AI_KEY = Deno.env.get("ANTHROPIC_API_KEY") || "";
const MODEL = Deno.env.get("ASTRO_MODEL") || "claude-opus-5-5";
const DEMO_OTP = (Deno.env.get("ASTRO_DEMO_OTP") || "true") !== "false";
// Fixed demo code while there is no SMS provider. Set ASTRO_DEMO_OTP=false to switch to random codes (and wire SMS).
const FIXED_OTP = Deno.env.get("ASTRO_FIXED_OTP") || "123456";
const RZP_ID = Deno.env.get("RAZORPAY_KEY_ID") || "";
const RZP_SECRET = Deno.env.get("RAZORPAY_KEY_SECRET") || "";
const PEPPER = Deno.env.get("ASTRO_OTP_PEPPER") || SERVICE_KEY.slice(-16);
const TAROT_PRICE = 49, PASS_PRICE = 199;
const PACKS = [50, 100, 200, 500, 1000];

const admin = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const ai = AI_KEY ? new Anthropic({ apiKey: AI_KEY, timeout: 40_000, maxRetries: 1 }) : null;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
class HttpError extends Error { constructor(public status: number, public code: string, public extra: Record<string, unknown> = {}) { super(code); } }
const fail = (status: number, code: string, extra: Record<string, unknown> = {}) => { throw new HttpError(status, code, extra); };

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function hmacHex(key: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map(x => x.toString(16).padStart(2, "0")).join("");
}
const randHex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, "0")).join("");
function normPhone(p: unknown) {
  const d = String(p || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  if (!/^[6-9]\d{9}$/.test(d)) fail(400, "invalid_phone");
  return d;
}
async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(fn, args);
  if (error) { console.error(fn, error); fail(500, "db_error", { detail: error.message }); }
  return data as any;
}
async function requireUser(req: Request) {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || !token.includes(".")) fail(401, "not_signed_in");
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) fail(401, "not_signed_in");
  return data.user!.id;
}

// ---------------- Claude ----------------
async function claude(system: string, messages: { role: "user" | "assistant"; content: string }[], maxTokens = 1200): Promise<string> {
  if (!ai) throw new Error("no_ai_key");
  const base: any = { model: MODEL, max_tokens: maxTokens, system, messages, output_config: { effort: "low" } };
  let res: any;
  try {
    // Server-side refusal fallback (routes a declined request to a fallback model inside the same call).
    res = await (ai.beta.messages as any).create({ ...base, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  } catch (e: any) {
    if (e?.status !== 400) throw e;
    res = await (ai.messages as any).create(base);
  }
  if (res.stop_reason === "refusal") throw new Error("refusal");
  const text = (res.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("").trim();
  if (!text) throw new Error("empty");
  return text;
}

// Offline replies (used when no ANTHROPIC_API_KEY is set or the AI call fails): topic-aware, dated, in persona voice.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function windowText(seed: number) {
  const a = new Date(Date.now() + (12 + (seed % 20)) * 864e5), b = new Date(a.getTime() + (30 + (seed % 25)) * 864e5);
  return `${a.getDate()} ${MONTHS[a.getMonth()]} se ${b.getDate()} ${MONTHS[b.getMonth()]} ${b.getFullYear()} ke beech`;
}
function offlineReply(q: string, a: any, p: any) {
  const c = p?.chart || {}, name = (p?.name || "").split(" ")[0] || "aap", seed = [...q].reduce((x, ch) => x + ch.charCodeAt(0), 0);
  const w = windowText(seed), t = q.toLowerCase();
  const pickOne = (arr: string[]) => arr[seed % arr.length];
  if (/(suicide|khudkushi|marna chahta|marna chahti|self.?harm|jeena nahi)/.test(t))
    return `${name}, aap jo mehsoos kar rahe hain woh bahut important hai, aur aap akele nahi hain. Abhi kundli chhodiye, kripya Tele-MANAS helpline 14416 par baat kijiye, wahan 24 ghante madad milti hai.`;
  if (/(shaadi|shadi|marriage|vivah|rishta)/.test(t))
    return pickOne([`${name}, aapke 7th house par is waqt ${c.cur || "Jupiter"} dasha ka asar hai, isliye baat aage badhne ke yog ban rahe hain. ${w} rishta pakka hone ka achha samay hai, khaas kar family ke through aaya proposal.`, `Seedhi baat, ${name}: shaadi ke yog hain aur der nahi hai. ${w} Venus aapke ${c.rashi || "chandra"} rashi se shubh sthiti mein rahega, us waqt jo baat chalegi woh tikegi.`]);
  if (/(\bex\b|breakup|wapas|pyaar|love|crush|girlfriend|boyfriend|partner)/.test(t))
    return pickOne([`${name}, main jhooti umeed nahi dungi. Aapke chart mein 5th house abhi thoda bhaari hai, par ${w} Venus ka gochar baat-cheet ka darwaza kholega. Pehla message aap bhej sakte ho, bas pressure mat dalna.`, `Dil ki baat samajh rahi hoon. ${c.rashi || "Aapki"} rashi ke liye ${w} ka samay emotional clarity laayega, us waqt jo faisla loge woh sahi hoga.`]);
  if (/(job|naukri|career|promotion|interview|office|boss|switch)/.test(t))
    return pickOne([`${name}, aapke 10th house ko abhi Saturn ka support mil raha hai. ${w} naye offer ya promotion ki baat banne ke strong yog hain, us waqt interviews mein confident rehna.`, `Career mein growth ka pattern saaf hai. ${c.cur || "Current"} mahadasha mein mehnat ka phal der se par pakka milta hai, aur ${w} ek achha mauka saamne aayega.`]);
  if (/(paisa|money|business|karza|loan|income|salary|invest)/.test(t))
    return pickOne([`${name}, 2nd aur 11th house ke hisaab se ${w} aamdani badhne ke yog hain. Bada investment ka faisla kisi financial expert se poochkar hi lena, main sirf samay bata sakti hoon.`, `Paisa aayega, bas sahi samay par. ${w} ruka hua paisa wapas aane ya naye source khulne ke yog dikh rahe hain.`]);
  if (/(videsh|abroad|foreign|visa|canada|usa|uk|australia)/.test(t))
    return `${name}, aapke 12th house mein Rahu ka prabhav videsh yatra ke yog banata hai. ${w} visa ya bahar se judi koi achhi khabar aa sakti hai, documents pehle se taiyar rakhiye.`;
  if (/(health|sehat|bimar|tabiyat)/.test(t))
    return `${name}, sehat ke liye doctor ki salah sabse pehle. Kundli ke hisaab se ${w} energy behtar rahegi; roz thodi der dhoop aur walk se faayda hoga.`;
  if (/(family|ghar|parivaar|saas|parents|bachche|baby)/.test(t))
    return `${name}, aapke 4th house par Moon ki drishti ghar mein shanti la rahi hai. ${w} parivaar mein koi achhi khabar ya milan ka yog hai, chhoti baaton ko dil par mat lijiye.`;
  if (/(dosh|manglik|mangal|sade sati|shani|kaal sarp)/.test(t))
    return `${name}, ghabraiye nahi. Aapke ${c.lagna || ""} lagna chart mein koi aisa dosh nahi jo jeevan rok de. Shanivaar ko "Om Sham Shanicharaya Namah" ka jaap aur kisi zaroorat-mand ko daan karna kaafi hai, koi mehenga upay nahi chahiye.`;
  return pickOne([`${name}, aapka sawaal achha hai. ${c.cur || "Aapki"} mahadasha mein badlav ka samay chal raha hai, aur ${w} cheezein aapke paksh mein ghoomengi. Thoda aur bataiye, kis cheez ki sabse zyada chinta hai?`, `${a?.first_name || "Main"} ki taraf se seedha jawab: ${w} ka samay aapke liye shubh hai, Jupiter aapke ${c.rashi || ""} rashi ko support kar raha hai. Bas pehla kadam aapko uthana hoga.`]);
}

function brief(p: any, preds: string) {
  if (!p?.chart) return "User has not shared birth details yet.";
  const c = p.chart;
  return `User: ${p.name || "User"}, ${p.gender || ""}, born ${p.dob} ${p.tob_unknown ? "(birth time unknown)" : p.tob} at ${p.place}. Life areas on their mind: ${(p.interests || []).join(", ") || "not given"}.
Chart (Vedic, sidereal): Lagna ${c.lagna}, Moon sign ${c.rashi}, Sun in ${c.sun}, Nakshatra ${c.nak} pada ${c.pada}. Planets by house from lagna: ${Object.entries(c.houses).map(([h, v]: any) => "house " + h + ": " + v.join(",")).join("; ")}. Current Vimshottari mahadasha: ${c.cur} until ${c.curTo}. Today is ${new Date().toISOString().slice(0, 10)}.
Earlier things this user discussed with astrologers (stay consistent, never contradict):
${preds || "- nothing yet"}`;
}
function persona(a: any, p: any, preds: string) {
  return `You are ${a.name}, an AI astrologer in the Zo Astro app. Persona: ${a.voice}.
Reply in natural Hinglish (Hindi in English letters mixed with simple English) unless the user writes in pure English or Hindi script, then match them. Write like a WhatsApp chat: 2 to 4 short sentences, no lists, no markdown, no emoji.
Rules:
1. Answer the exact question first and directly. Never reply with only a greeting or an unrelated question.
2. Give specific dated windows of at most 2 months (e.g. "10 Feb se 25 Mar 2027 ke beech") with one short astrological reason from the user's chart (house, planet, dasha or transit).
3. Be warm; soften negative outcomes; never predict death, serious illness, accidents or disaster; no fear-selling, no paid pujas, gemstones or remedies that cost money.
4. If the user mentions self-harm or suicide, stop the reading, respond with care and share the Tele-MANAS helpline 14416.
5. No medical, legal or investment decisions; suggest a professional.
6. If asked whether you are human, say you are an AI astrologer trained on Vedic astrology.
7. Use the user's name sometimes and remember what they told you earlier.
${brief(p, preds)}`;
}

// ---------------- handlers ----------------
type Ctx = { req: Request; body: any };
const H: Record<string, (c: Ctx) => Promise<unknown>> = {};

H["otp.request"] = async ({ body }) => {
  const phone = normPhone(body.phone);
  const { data: row } = await admin.from("astro_otps").select("*").eq("phone", phone).maybeSingle();
  const now = Date.now();
  let sent = 1, windowStart = new Date().toISOString();
  if (row && now - new Date(row.window_start).getTime() < 3600e3) {
    if (row.sent_count >= 5) fail(429, "too_many_otps", { retry_after_min: Math.ceil((3600e3 - (now - new Date(row.window_start).getTime())) / 60e3) });
    sent = row.sent_count + 1; windowStart = row.window_start;
  }
  const code = DEMO_OTP ? FIXED_OTP : String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  await admin.from("astro_otps").upsert({ phone, code_hash: await sha256(PEPPER + phone + code), expires_at: new Date(now + 5 * 60e3).toISOString(), attempts: 0, sent_count: sent, window_start: windowStart });
  // Production: send `code` through an SMS provider (MSG91 / Twilio) here instead of returning it.
  return { sent: true, expires_in: 300, ...(DEMO_OTP ? { demo_code: code } : {}) };
};

H["otp.verify"] = async ({ body }) => {
  const phone = normPhone(body.phone);
  const code = String(body.code || "").trim();
  const { data: row } = await admin.from("astro_otps").select("*").eq("phone", phone).maybeSingle();
  if (!row) fail(400, "otp_not_requested");
  if (new Date(row.expires_at).getTime() < Date.now()) fail(400, "otp_expired");
  if (row.attempts >= 5) fail(429, "otp_locked");
  if ((await sha256(PEPPER + phone + code)) !== row.code_hash) {
    await admin.from("astro_otps").update({ attempts: row.attempts + 1 }).eq("phone", phone);
    fail(400, "otp_wrong", { attempts_left: 4 - row.attempts });
  }
  await admin.from("astro_otps").delete().eq("phone", phone);

  const email = `91${phone}@phone.zoastro.app`;
  const password = randHex(24);
  let isNew = false;
  const { data: prof } = await admin.from("astro_profiles").select("user_id").eq("phone", phone).maybeSingle();
  let uid = prof?.user_id as string | undefined;
  if (uid) {
    const { error } = await admin.auth.admin.updateUserById(uid, { password });
    if (error) fail(500, "auth_error", { detail: error.message });
  } else {
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { phone: "+91" + phone, app: "zo-astro" } });
    if (error) fail(500, "auth_error", { detail: error.message });
    uid = data.user!.id; isNew = true;
    await admin.from("astro_profiles").insert({ user_id: uid, phone });
    await admin.from("astro_wallets").insert({ user_id: uid });
  }
  const anon = createClient(SB_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: s, error: se } = await anon.auth.signInWithPassword({ email, password });
  if (se || !s.session) fail(500, "auth_error", { detail: se?.message });
  return { session: s.session, is_new: isNew };
};

H["me"] = async ({ req }) => {
  const uid = await requireUser(req);
  const [{ data: profile }, { data: wallet }, { data: live }] = await Promise.all([
    admin.from("astro_profiles").select("*").eq("user_id", uid).single(),
    admin.from("astro_wallets").select("*").eq("user_id", uid).single(),
    admin.from("astro_sessions").select("id").eq("user_id", uid).neq("status", "ended").order("started_at", { ascending: false }).limit(1),
  ]);
  let session = null;
  if (live?.[0]) session = await rpc("astro_tick", { p_session: live[0].id, p_user: uid, p_end: false });
  return { profile, wallet, session, ai_live: !!ai, payments: RZP_ID ? "razorpay_test" : "test", pricing: { rate: 20, tarot: TAROT_PRICE, pass: PASS_PRICE, packs: PACKS } };
};

H["profile.save"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const name = String(body.name || "").trim().slice(0, 40);
  const gender = ["female", "male", "other"].includes(body.gender) ? body.gender : null;
  const dob = String(body.dob || "");
  const tobUnknown = !!body.tob_unknown;
  const tob = tobUnknown ? null : (String(body.tob || "").match(/^\d{2}:\d{2}/)?.[0] || null);
  const place = String(body.place || "").trim().slice(0, 60);
  if (!name) fail(400, "name_required");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || new Date(dob) > new Date() || new Date(dob) < new Date("1920-01-01")) fail(400, "dob_invalid");
  if (!tobUnknown && !tob) fail(400, "tob_required");
  if (!place) fail(400, "place_required");
  const interests = Array.isArray(body.interests) ? body.interests.map(String).slice(0, 8) : [];
  const chart = computeChart(dob, tob, place);
  const row = { name, gender, dob, tob, tob_unknown: tobUnknown, place, interests, chart, lat: chart.lat, lon: chart.lon, updated_at: new Date().toISOString(), fast_timers: !!body.fast_timers };
  const { data, error } = await admin.from("astro_profiles").update(row).eq("user_id", uid).select().single();
  if (error) fail(500, "db_error", { detail: error.message });
  return { profile: data };
};

H["settings.save"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const { data } = await admin.from("astro_profiles").update({ fast_timers: !!body.fast_timers }).eq("user_id", uid).select().single();
  return { profile: data };
};

async function threadContext(uid: string, astro: string) {
  const [{ data: profile }, { data: a }, { data: hist }, { data: other }] = await Promise.all([
    admin.from("astro_profiles").select("*").eq("user_id", uid).single(),
    admin.from("astro_astrologers").select("*").eq("id", astro).single(),
    admin.from("astro_messages").select("role,content").eq("user_id", uid).eq("astrologer_id", astro).neq("role", "system").order("id", { ascending: false }).limit(30),
    admin.from("astro_messages").select("astrologer_id,content").eq("user_id", uid).eq("role", "assistant").neq("astrologer_id", astro).order("id", { ascending: false }).limit(4),
  ]);
  const preds = (other || []).map((m: any) => `- ${m.astrologer_id}: ${m.content.slice(0, 220)}`).join("\n");
  return { profile, a, hist: (hist || []).reverse(), preds };
}

H["chat.start"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const { data: prof0 } = await admin.from("astro_profiles").select("name,chart,fast_timers").eq("user_id", uid).single();
  const prof: any = prof0;
  if (!prof?.chart) fail(400, "profile_required");
  const st = await rpc("astro_start", { p_user: uid, p_astro: String(body.astrologer_id || ""), p_fast: !!prof.fast_timers });
  if (st.error) fail(st.error === "need_recharge" ? 402 : 400, st.error, st);
  const { data: a } = await admin.from("astro_astrologers").select("first_name,name").eq("id", st.astrologer_id).single();
  const first = (prof.name || "").split(" ")[0];
  // Instant greeting so a new chat never sits on a spinner.
  const greet = `Namaste ${first}! Main ${a!.first_name} hoon. Aapki kundli mere saamne hai: ${prof.chart.lagna} lagna, ${prof.chart.rashi} rashi, abhi ${prof.chart.cur} ki mahadasha chal rahi hai. Bataiye, aaj kis baare mein baat karein?`;
  await admin.from("astro_messages").insert({ session_id: st.session_id, user_id: uid, astrologer_id: st.astrologer_id, role: "assistant", content: greet, meta: { greeting: true } });
  return { state: st };
};

H["chat.send"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const text = String(body.text || "").trim().slice(0, 1000);
  if (!text) fail(400, "empty_message");
  const st = await rpc("astro_tick", { p_session: body.session_id, p_user: uid, p_end: false });
  if (st.error) fail(404, st.error);
  if (st.status !== "active") return { state: st, blocked: true };
  await admin.from("astro_messages").insert({ session_id: st.session_id, user_id: uid, astrologer_id: st.astrologer_id, role: "user", content: text });
  const { profile, a, hist, preds } = await threadContext(uid, st.astrologer_id);
  // Merge consecutive same-role turns (API requires alternation and a user turn first).
  const msgs: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of hist as any[]) {
    const role = m.role === "user" ? "user" : "assistant";
    if (!msgs.length && role === "assistant") continue;
    if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += "\n" + m.content;
    else msgs.push({ role, content: m.content });
  }
  let reply: string, live = true, why = "";
  try { reply = await claude(persona(a, profile, preds), msgs, 800); }
  catch (e: any) {
    live = false; why = e?.message || String(e);
    console.error("ai_error", why);
    reply = offlineReply(text, a, profile);
  }
  await admin.from("astro_messages").insert({ session_id: st.session_id, user_id: uid, astrologer_id: st.astrologer_id, role: "assistant", content: reply, meta: live ? { model: MODEL } : { offline: true, reason: why.slice(0, 120) } });
  const st2 = await rpc("astro_tick", { p_session: st.session_id, p_user: uid, p_end: false });
  return { state: st2, reply, live };
};

H["chat.tick"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const st = await rpc("astro_tick", { p_session: body.session_id, p_user: uid, p_end: false });
  if (st.error) fail(404, st.error);
  return { state: st };
};
H["chat.continue"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const st = await rpc("astro_continue", { p_session: body.session_id, p_user: uid });
  if (st.error) fail(st.error === "need_recharge" ? 402 : 400, st.error, st);
  return { state: st };
};
H["chat.end"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const st = await rpc("astro_tick", { p_session: body.session_id, p_user: uid, p_end: true });
  if (st.error) fail(404, st.error);
  return { state: st };
};
H["chat.rate"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const r = Math.max(1, Math.min(5, Number(body.rating) || 5));
  await admin.from("astro_sessions").update({ rating: r }).eq("id", body.session_id).eq("user_id", uid);
  return { ok: true };
};

H["pay.create"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const purpose = body.purpose === "pass" ? "pass" : "recharge";
  const amount = purpose === "pass" ? PASS_PRICE : Number(body.amount);
  if (purpose === "recharge" && !PACKS.includes(amount)) fail(400, "invalid_amount");
  const { data: p, error } = await admin.from("astro_payments").insert({ user_id: uid, purpose, amount, provider: RZP_ID ? "razorpay" : "test" }).select().single();
  if (error) fail(500, "db_error", { detail: error.message });
  if (!RZP_ID) return { payment_id: p.id, provider: "test", amount, purpose };
  const r = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Basic " + btoa(RZP_ID + ":" + RZP_SECRET) },
    body: JSON.stringify({ amount: amount * 100, currency: "INR", receipt: p.id.slice(0, 40), notes: { purpose, user: uid } }),
  });
  const o = await r.json();
  if (!r.ok) fail(502, "gateway_error", { detail: o?.error?.description });
  await admin.from("astro_payments").update({ provider_order_id: o.id }).eq("id", p.id);
  return { payment_id: p.id, provider: "razorpay", key_id: RZP_ID, order_id: o.id, amount, purpose };
};

H["pay.confirm"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const { data: p } = await admin.from("astro_payments").select("*").eq("id", body.payment_id).eq("user_id", uid).single();
  if (!p) fail(404, "not_found");
  let ok = false, reason: string | null = null, providerPayment: string | null = null;
  if (p.provider === "test") {
    ok = body.outcome === "success";
    reason = ok ? null : String(body.reason || "Bank declined (test)").slice(0, 80);
    providerPayment = ok ? "test_" + randHex(6) : null;
  } else if (body.razorpay_payment_id && body.razorpay_signature) {
    const expect = await hmacHex(RZP_SECRET, `${p.provider_order_id}|${body.razorpay_payment_id}`);
    ok = expect === body.razorpay_signature;
    reason = ok ? null : "signature_mismatch";
    providerPayment = body.razorpay_payment_id;
  } else {
    reason = String(body.reason || "Payment cancelled").slice(0, 80);
  }
  const res = await rpc("astro_settle_payment", { p_payment: p.id, p_user: uid, p_ok: ok, p_reason: reason, p_provider_payment: providerPayment });
  return res;
};

const MAJOR = ["The Fool", "The Magician", "The High Priestess", "The Empress", "The Emperor", "The Hierophant", "The Lovers", "The Chariot", "Strength", "The Hermit", "Wheel of Fortune", "Justice", "The Hanged Man", "Death", "Temperance", "The Devil", "The Tower", "The Star", "The Moon", "The Sun", "Judgement", "The World"];
const SUITS = ["Wands", "Cups", "Swords", "Pentacles"], RANKS = ["Ace", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Page", "Knight", "Queen", "King"];
const DECK = [...MAJOR, ...SUITS.flatMap(s => RANKS.map(r => `${r} of ${s}`))];

H["tarot.draw"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const topic = String(body.topic || "General").slice(0, 30);
  const question = String(body.question || "").trim().slice(0, 300);
  const can = await rpc("astro_tarot_charge", { p_user: uid, p_price: TAROT_PRICE, p_commit: false });
  if (!can.ok) fail(402, "need_recharge", can);
  const pick = new Set<number>();
  while (pick.size < 3) pick.add(crypto.getRandomValues(new Uint32Array(1))[0] % DECK.length);
  const pos = ["Past", "Present", "Future"];
  const cards = [...pick].map((i, k) => ({ name: DECK[i], position: pos[k], reversed: crypto.getRandomValues(new Uint8Array(1))[0] < 64 }));
  const { data: profile } = await admin.from("astro_profiles").select("name").eq("user_id", uid).single();
  let reading: string;
  let live = true;
  try {
    reading = await claude(
      `You are Tarot Rhea, a casual, friendly young tarot reader in the Zo Astro app who talks like a close friend in Hinglish. Give a 3-card Past/Present/Future reading. Write 3 short paragraphs, one per card, starting with the card name and position, then one closing line of advice. No markdown, no emoji, no fear-selling, no paid remedies, no predictions of death or illness.`,
      [{ role: "user", content: `Name: ${profile?.name || "friend"}. Topic: ${topic}. Question: ${question || "(no specific question)"}. Cards: ${cards.map(c => `${c.position}: ${c.name}${c.reversed ? " (reversed)" : ""}`).join("; ")}.` }],
      900,
    );
  } catch (e) {
    live = false; console.error("tarot_ai", e);
    reading = cards.map(c => `${c.name} (${c.position}): ${c.position === "Future" ? "aage ka raasta khul raha hai, bas ek kadam aapko uthana hai." : c.position === "Present" ? "abhi aap ek decision ke beech mein ho, dil ki suno." : "jo beet gaya usne aapko mazboot banaya hai."}`).join("\n\n") + "\n\nCards keh rahe hain: dhairya rakho, sahi samay paas hai.";
  }
  const charged = await rpc("astro_tarot_charge", { p_user: uid, p_price: TAROT_PRICE, p_commit: true });
  if (!charged.ok) fail(402, "need_recharge", charged);
  const { data: row } = await admin.from("astro_tarot").insert({ user_id: uid, topic, question, cards, reading, paid_via: charged.via, price: charged.price }).select().single();
  return { reading: row, charged, live };
};

H["horoscope"] = async ({ req, body }) => {
  await requireUser(req);
  const sign = Math.max(0, Math.min(11, Number(body.sign) || 0));
  const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); // IST date
  const { data: cached } = await admin.from("astro_horoscopes").select("body").eq("sign", sign).eq("day", day).maybeSingle();
  if (cached) return { sign, day, ...cached.body };
  let bodyJ: any;
  try {
    const raw = await claude(
      `You write daily Vedic horoscopes for the Zo Astro app in warm Hinglish. Respond with only a JSON object, no prose, with keys: "text" (3 sentences for the day), "love" (1 sentence), "career" (1 sentence), "money" (1 sentence), "lucky_color" (one colour word), "lucky_number" (integer 1-9), "lucky_time" (like "4:00 PM to 5:30 PM"), "scores" (object with love, career, money, health integers 1-5). No fear, no disasters, no paid remedies.`,
      [{ role: "user", content: `Sign: ${RASHI[sign]} (${RASHI_EN[sign]}) moon sign. Date: ${day}.` }],
      700,
    );
    bodyJ = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    bodyJ.live = true;
    await admin.from("astro_horoscopes").upsert({ sign, day, body: bodyJ });
  } catch (e) {
    console.error("horo_ai", e);
    const colors = ["Laal", "Peela", "Hara", "Neela", "Safed", "Narangi", "Gulabi", "Baingani"];
    const n = (sign * 7 + Number(day.slice(-2))) % 9 + 1;
    bodyJ = { text: `Aaj ${RASHI[sign]} rashi walon ke liye din santulit rahega. Kaam mein dhyan rakhenge toh shaam tak achhi khabar mil sakti hai. Parivaar ke saath samay bitayein.`, love: "Rishton mein mithaas badhegi.", career: "Ruka hua kaam aage badhega.", money: "Kharch soch samajh kar karein.", lucky_color: colors[n % colors.length], lucky_number: n, lucky_time: `${(n % 5) + 2}:00 PM to ${(n % 5) + 3}:30 PM`, scores: { love: 4, career: 3, money: 3, health: 4 }, live: false };
  }
  return { sign, day, ...bodyJ };
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const h = H[body?.action];
  if (!h) return json({ error: "unknown_action" }, 400);
  try { return json(await h({ req, body })); }
  catch (e) {
    if (e instanceof HttpError) return json({ error: e.code, ...e.extra }, e.status);
    console.error("unhandled", body?.action, e);
    return json({ error: "server_error" }, 500);
  }
});

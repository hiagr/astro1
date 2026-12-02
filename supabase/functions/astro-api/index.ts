// Astro API: one edge function, routed by `action`.
// Auth is checked here (verify_jwt is off so the OTP login actions can run before a session exists).
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk";
import { computeChart, siderealAt, RASHI, RASHI_EN } from "./chart.ts";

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
const TAROT_PRICE = 49, PASS_PRICE = 199, RATE = 20;
const PACKS = [50, 100, 200, 500, 1000];
const CUSTOM_MIN = 50, CUSTOM_MAX = 10000;
const FIRST_BONUS = { pct: 20, cap: 200 };
const MIN_VERSION = Deno.env.get("ASTRO_MIN_VERSION") || "1.0.0";
const LATEST_VERSION = Deno.env.get("ASTRO_LATEST_VERSION") || "1.0.0";
// Optional maintenance window, e.g. ASTRO_MAINTENANCE='{"until":"2026-12-03T10:00:00Z","message":"..."}'
const MAINTENANCE = (() => { try { const m = JSON.parse(Deno.env.get("ASTRO_MAINTENANCE") || "null"); return m && m.until && new Date(m.until).getTime() > Date.now() ? m : null; } catch { return null; } })();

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

// ---------------- Offline replies ----------------
// Used when no ANTHROPIC_API_KEY is set or the AI call fails. Topic-aware (area from the question, or inherited from the
// conversation for follow-ups like "kab tak?"), context-aware (never reuses a template already used in this session: each
// reply stores the template ids it used in meta.tpl), persona-aware (each astrologer has their own voice) and chart-aware
// (rashi, lagna, the planet in the area's house, current dasha, Jupiter's transit). Windows come from fixedWindows, so the
// dates match Home, predictions and earlier chats. Safe: no medical, legal or financial guarantees, no paid remedies.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
type Win = { from: string; to: string };
// "29 Dec 2026 se 2 Feb 2027" (or "10 Jan se 25 Feb 2027" within one year). parseWindows() reads both forms back.
function winText(w: Win) {
  const d = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
  return w.from.slice(0, 4) === w.to.slice(0, 4) ? `${d(w.from)} se ${d(w.to)} ${w.to.slice(0, 4)}` : `${d(w.from)} ${w.from.slice(0, 4)} se ${d(w.to)} ${w.to.slice(0, 4)}`;
}
// A new window for an area that has no prediction yet: deterministic per user + area, so asking twice gives the same dates.
function freshWindow(uid: string, area: string): Win {
  const seed = seedOf(`${uid}|${area}`), from = addDays(istDate(), 12 + (seed % 20));
  return { from, to: addDays(from, 30 + (seed % 25)) };
}

type Turn = { role: string; content: string; meta?: any };
type RX = {
  n: string; g: (f: string, m: string) => string; u: (f: string, m: string) => string; W: string; win: string; hn: string;
  occ: string; pnote: string; pk: string; dasha: string; dashaTo: string; rashi: string; lagna: string; ju: string; meaning: string;
  endMonth: string; first: string;
};
type TF = (x: RX) => string;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const PL_HI: Record<string, string> = { Su: "Surya", Mo: "Chandra", Ma: "Mangal", Me: "Budh", Ju: "Guru", Ve: "Shukra", Sa: "Shani", Ra: "Rahu", Ke: "Ketu" };
const DASHA_HI: Record<string, string> = { Sun: "Surya", Moon: "Chandra", Mars: "Mangal", Mercury: "Budh", Jupiter: "Guru", Venus: "Shukra", Saturn: "Shani", Rahu: "Rahu", Ketu: "Ketu" };
const SIGN_LORD = ["Ma", "Ve", "Me", "Mo", "Su", "Me", "Ve", "Ma", "Ju", "Sa", "Sa", "Ju"];
// Free remedies only: the weekday and mantra of a planet.
const PL_MANTRA: Record<string, [string, string]> = {
  Su: ["Ravivaar", "Om Suryaya Namah"], Mo: ["Somvaar", "Om Somaya Namah"], Ma: ["Mangalvaar", "Om Angarakaya Namah"], Me: ["Budhvaar", "Om Budhaya Namah"],
  Ju: ["Guruvaar", "Om Brihaspataye Namah"], Ve: ["Shukravaar", "Om Shukraya Namah"], Sa: ["Shanivaar", "Om Sham Shanicharaya Namah"], Ra: ["Shanivaar", "Om Rahave Namah"], Ke: ["Mangalvaar", "Om Ketave Namah"],
};
const PL_NOTE: Record<string, string> = {
  Ju: "Guru jahan baithte hain us ghar ko badhate hain", Ve: "Shukra is ghar mein mithaas aur aakarshan laate hain", Me: "Budh samajhdari aur sahi baat-cheet se kaam banwata hai",
  Mo: "Chandra yahan mann aur bhavnaon ko seedha jodta hai", Su: "Surya yahan pehchaan aur aatmavishwas deta hai", Ma: "Mangal josh deta hai, bas jaldbaazi se bachna hai",
  Sa: "Shani phal der se deta hai, par pakka deta hai", Ra: "Rahu achanak mauke laata hai, par har faisla soch kar lena hota hai", Ke: "Ketu andar ki seekh deta hai aur bekaar ki cheezon se door karta hai",
};

// Persona voices: leads (one per reply, never repeated in a session) and whether remedies are given as Vedic mantras.
type Voice = { leads: TF[]; vedic: boolean };
const VOICES: Record<string, Voice> = {
  aarohi: { vedic: false, leads: [
    x => `${x.n}, pehle ek gehri saans lijiye, main hoon na.`,
    x => `Dekhiye ${x.n}, main badi behen ki tarah seedha bolungi, jhooti tasalli nahi dungi.`,
    x => `Samajh sakti hoon ${x.n}, yeh sawaal dil se aaya hai.`,
    x => `Sach bataun toh ${x.n}, aapka chart utna mushkil nahi jitna aap soch ${x.u("rahi", "rahe")} hain.`,
    x => `Achha kiya jo poocha, ${x.n}.`,
    x => `${x.n}, aapki baat sun kar mujhe apni chhoti behen yaad aa gayi, isliye ekdum honest rahungi.`,
  ] },
  neha: { vedic: false, leads: [
    x => `Aaram se ${x.n}, har sawaal ka jawab dheere dheere khulta hai.`,
    x => `${x.n}, aapki baat maine dhyan se padhi.`,
    x => `Ghabraiye mat ${x.n}, ghar ki tarah kundli bhi thoda dheeraj maangti hai.`,
    x => `Bahut pyaara sawaal hai, ${x.n}.`,
    x => `${x.n}, main aapko poori baat aaram se samjhati hoon.`,
    x => `Parivaar ki tarah sochiye ${x.n}, sab ek doosre se jude hain.`,
  ] },
  meera: { vedic: false, leads: [
    x => `Seedha hisaab rakhte hain, ${x.n}.`,
    x => `Chaliye ${x.n}, timing aur planning dono dekhte hain.`,
    x => `Practical baat karti hoon, ${x.n}.`,
    x => `Achha ${x.n}, isko ek plan ki tarah dekhte hain.`,
    x => `${x.n}, emotions ek taraf, chart ka hisaab doosri taraf.`,
    x => `Numbers ki tarah saaf bataungi, ${x.n}.`,
  ] },
  komal: { vedic: false, leads: [
    x => `Chalo ${x.n}, seedha point par aate hain!`,
    x => `Bahut sahi sawaal, ${x.n}!`,
    x => `${x.n}, energy high rakhiye, chart kaafi kuch keh raha hai.`,
    x => `Dekhiye ${x.n}, main motivate bhi karungi aur sach bhi bataungi.`,
    x => `Okay ${x.n}, isko clear karte hain.`,
    x => `${x.n}, aapke chart mein dum hai, bas sahi timing chahiye.`,
  ] },
  vishnu: { vedic: true, leads: [
    x => `Kalyan ho, ${x.n} beta.`,
    x => `Hari Om, ${x.n}. Aapki kundli dhyan se dekhi hai.`,
    x => `${x.n} beta, shanti se suniye.`,
    x => `Ishwar ki kripa se raasta saaf dikh raha hai, ${x.n}.`,
    x => `Dekhiye ${x.n}, grah disha dikhate hain, chalna humein khud padta hai.`,
    x => `Shubh ho ${x.n}, aapka prashn uchit hai.`,
  ] },
  jyotish: { vedic: true, leads: [
    x => `${x.n}, dheeraj se suniye.`,
    x => `Shastra kehte hain samay hi sabse bada guru hai, ${x.n}.`,
    x => `Aapka prashn uchit hai, ${x.n}.`,
    x => `${x.n}, kundli ka santulan dekh kar hi bolunga.`,
    x => `Vichaar karke batata hoon, ${x.n}.`,
    x => `${x.n}, jaldi ka jawab nahi, sahi jawab dunga.`,
  ] },
  rhea: { vedic: false, leads: [
    x => `Okay ${x.n}, honestly batati hoon.`,
    x => `Yaar ${x.n}, yeh wala sawaal mujhe bhi interesting laga.`,
    x => `Arre ${x.n}, tension mat lo.`,
    x => `Suno ${x.n}, vibe kaafi positive hai.`,
    x => `${x.n}, seedhi baat bolun toh scene achha hai.`,
    x => `Haan ${x.n}, main samajh gayi tum kya poochna chahte ho.`,
  ] },
};
const DEFAULT_VOICE: Voice = { vedic: false, leads: [
  x => `${x.n}, aapka sawaal achha hai.`, x => `Dekhiye ${x.n}, chart saaf bol raha hai.`, x => `${x.n}, dhyan se suniye.`,
  x => `Seedha jawab, ${x.n}.`, x => `Achha ${x.n}, dekhte hain.`, x => `${x.n}, aapki kundli mere saamne hai.`,
] };

// Bank per area: openers, bodies (always carry the dated window), free tips, closing questions.
type Bank = { o: TF[]; b: TF[]; t: TF[]; c: TF[] };
const BANK: Record<string, Bank> = {
  Love: {
    o: [x => `Dil ke maamle mein chart kaafi kuch saaf bata raha hai.`, x => `Pyaar ka sawaal hai, toh 5th house aur Shukra dono dekhne padenge.`, x => `Rishte ki baat hai, isliye main ise halke mein nahi ${x.g("lungi", "lunga")}.`, x => `Aapki love life ka pattern samajh aa raha hai.`, x => `Is rishte ko lekar aapki bechaini samajh aati hai.`],
    b: [
      x => `${cap(x.occ)}. ${x.pnote}, isliye ${x.W} baat-cheet ka darwaza khulega.`,
      x => `${x.rashi} rashi ka mann gehra hota hai, aur abhi ${x.dasha} ki dasha mein bhavnaayein tez hain. ${cap(x.W)} jo faisla dil aur dimaag dono se loge, woh tikega.`,
      x => `Guru abhi gochar mein aapke ${x.ju} house se guzar rahe hain, jo rishton mein clarity laata hai. ${cap(x.W)} saamne wale ka asli mann saaf dikhega.`,
      x => `${x.lagna} lagna walon ke liye pyaar mein dheeraj hi sabse badi taakat hai. ${cap(x.W)} ek seedhi, honest baat-cheet rishte ko nayi disha de sakti hai.`,
      x => `Timing ki baat karun toh ${x.W} ka samay sabse anukool hai, khaas kar ${x.endMonth} se pehle. Us waqt pehla kadam aap utha sakte hain, bas pressure mat daaliyega.`,
    ],
    t: [x => `Ek chhoti si baat: kisi ka message aane ka intezaar karne ke bajaye apne din ko apne hisaab se jiyiye.`, x => `Jo baat dil mein hai, use likh kar ek din rakhiye, phir bhejiye.`, x => `Shukravaar ko apne aap ke liye kuch achha kijiye, mann halka rahega.`, x => `Purani baaton ko baar baar dohraane se bachiye, nayi shuruaat ke liye jagah banaiye.`],
    c: [x => `Aap abhi kisi rishte mein hain ya kisi ka intezaar kar ${x.u("rahi", "rahe")} hain?`, x => `Saamne wale ka naam ka pehla akshar bataiye, toh main milaan aur gehraai se dekh ${x.g("sakti", "sakta")} hoon.`, x => `Aapko sabse zyada kis baat ka darr hai, doori ka ya bharose ka?`, x => `Kya aap is rishte ko shaadi tak le jaana chahte hain?`, x => `Aakhri baar aapki khul kar baat kab hui thi?`],
  },
  Marriage: {
    o: [x => `Shaadi ka sawaal hai, toh 7th house sabse pehle dekhna padega.`, x => `Vivah ke yog ki baat karein toh tasveer achhi hai.`, x => `Seedhi baat, shaadi ke yog hain aur bahut der nahi hai.`, x => `Rishte ki timing aapke chart mein kaafi saaf dikh rahi hai.`, x => `Shaadi zindagi ka bada faisla hai, isliye dhyan se ${x.g("bataungi", "bataunga")}.`],
    b: [
      x => `${cap(x.occ)}. ${x.pnote}, aur ${x.W} rishta pakka hone ya baat aage badhne ka achha samay hai.`,
      x => `Abhi ${x.dasha} ki mahadasha chal rahi hai (${x.dashaTo} tak), jo 7th house ko sahara deti hai. ${cap(x.W)} family ke through aaya proposal khaas dhyan dene layak hoga.`,
      x => `Guru ka gochar abhi aapke ${x.ju} house mein hai aur ${x.rashi} rashi ke liye yeh shubh sanket hai. ${cap(x.W)} jo baat chalegi, woh tikegi.`,
      x => `${x.lagna} lagna mein shaadi thodi soch-samajh kar hoti hai, aur yeh achhi baat hai. ${cap(x.W)} dono pariwaron ki baat-cheet aage badhne ke yog hain.`,
      x => `Mere hisaab se ${x.W} ka samay sabse strong hai, khaas kar ${x.endMonth} ke aas paas. Us waqt koi milne-julne ka plan bane toh mana mat kijiye.`,
    ],
    t: [x => `Ghar walon se apni pasand-napasand pehle hi saaf baat kar lijiye, baad mein aasaani hogi.`, x => `Guruvaar ko kisi bade ka aashirwad lijiye, mann ko bharosa milta hai.`, x => `Kundli milaan se zyada zaroori hai ki aap dono ki soch milti ho, us par dhyan dijiye.`, x => `Jaldbaazi mein haan mat kahiye, do-teen mulaqat ke baad faisla lijiye.`],
    c: [x => `Aap arranged soch ${x.u("rahi", "rahe")} hain ya love marriage?`, x => `Abhi kahin baat chal rahi hai ya shuruaat karni hai?`, x => `Ghar walon ki taraf se koi pressure hai kya?`, x => `Aapko partner mein sabse zaroori kya lagta hai?`, x => `Kya kisi khaas rishte ke baare mein poochna chahte hain?`],
  },
  Career: {
    o: [x => `Career ki baat karein toh tasveer kaafi saaf hai.`, x => `Naukri ka sawaal hai, toh 10th house aur Shani dono dekhte hain.`, x => `Kaam ke maamle mein aapka chart dheema nahi, bas sahi timing maangta hai.`, x => `Job ka pattern main aapke chart mein dekh ${x.g("rahi", "raha")} hoon.`, x => `Career mein growth ka sanket saaf hai.`],
    b: [
      x => `${cap(x.occ)}. ${x.pnote}, isliye ${x.W} naye offer ya promotion ki baat banne ke strong yog hain.`,
      x => `Abhi ${x.dasha} ki mahadasha chal rahi hai (${x.dashaTo} tak), jo mehnat ka seedha hisaab rakhti hai. ${cap(x.W)} interview ya nayi zimmedari ka mauka saamne aayega.`,
      x => `Guru abhi gochar mein aapke ${x.ju} house se guzar rahe hain aur 10th house ko sahara de rahe hain. ${cap(x.W)} jo offer aaye, use halke mein mat lijiye.`,
      x => `${x.lagna} lagna walon ka career dheere chalta hai par tikta hai, aur ${x.occ}. ${cap(x.W)} senior se apni baat rakhne ka sahi samay hai.`,
      x => `Timing seedhi bataun toh ${x.W} ka samay sabse strong hai, khaas kar uske pehle do hafte. Us waqt resume update karke do-teen jagah apply karna faydemand rahega.`,
    ],
    t: [x => `Roz subah 15 minute apne skill par lagaiye, yeh window aane tak bada farq dikhega.`, x => `LinkedIn ya resume aaj hi update kar lijiye, mauka achanak aata hai.`, x => `Office mein kisi se behas mein mat padiye, abhi chupchaap kaam bolne dijiye.`, x => `Apne kaam ki ek list banaiye jo aapne is saal achieve kiya, appraisal ya interview mein kaam aayegi.`],
    c: [x => `Abhi aap job mein hain ya switch dhoondh ${x.u("rahi", "rahe")} hain?`, x => `Aapki field kaunsi hai, private, sarkari ya apna kuch?`, x => `Kya koi interview ya offer abhi pending hai?`, x => `Aapko promotion chahiye ya poori nayi company?`, x => `Is window mein aap kis role ya shehar ko target kar ${x.u("rahi", "rahe")} hain?`],
  },
  Money: {
    o: [x => `Paise ki baat hai, toh 2nd aur 11th house dekhte hain.`, x => `Aamdani ke maamle mein chart kaafi kuch bata raha hai.`, x => `Dhan ka sawaal hai, isliye hisaab se ${x.g("bataungi", "bataunga")}.`, x => `Paisa aayega, bas sahi samay par.`, x => `Aapke dhan bhaav ki sthiti saaf dikh rahi hai.`],
    b: [
      x => `${cap(x.occ)}. ${x.pnote}, isliye ${x.W} aamdani badhne ya ruka hua paisa aane ke yog hain.`,
      x => `Abhi ${x.dasha} ki mahadasha hai (${x.dashaTo} tak), jo dheere par sthir laabh deti hai. ${cap(x.W)} naya source khulne ke yog dikh rahe hain.`,
      x => `Guru ka gochar aapke ${x.ju} house se ho raha hai, jo ${x.rashi} rashi ke liye laabh ka sanket hai. ${cap(x.W)} purani mehnat ka paisa haath aa sakta hai.`,
      x => `${x.lagna} lagna walon ke liye bachat hi asli taakat hai. ${cap(x.W)} kamai badhegi, par kharch bhi saath badh sakta hai, isliye budget pehle bana lijiye.`,
      x => `Seedha bataun toh ${x.W} paise ke liye sabse achha samay hai, khaas kar ${x.endMonth} ke aas paas. Us waqt koi deal ya negotiation ho toh aatmavishwas se kijiye.`,
    ],
    t: [x => `Har mahine aamdani ka ek chhota hissa pehle hi alag rakh dijiye, chahe kitna bhi kam ho.`, x => `Udhaar dene se pehle likhit mein baat kar lijiye.`, x => `Guruvaar ko kisi zaroorat-mand ko khana khilaiye, mann ko shanti milti hai.`, x => `Ek hafte ka kharch likhiye, khud dikh jayega paisa kahan ja raha hai.`],
    c: [x => `Aapki kamai naukri se hai ya karobaar se?`, x => `Koi khaas kharch ya karz hai jiski chinta hai?`, x => `Kya kisi ruke hue paise ka intezaar hai?`, x => `Aap bachat badhana chahte hain ya aamdani ka naya zariya?`, x => `Kya koi bada kharch, jaise ghar ya gaadi, plan mein hai?`],
  },
  "Foreign settlement": {
    o: [x => `Videsh ka sawaal hai, toh 12th house aur Rahu dekhne padenge.`, x => `Bahar jaane ke yog aapke chart mein dikh rahe hain.`, x => `Visa aur videsh ki baat karein toh disha saaf hai.`, x => `Door ki yatra ka sanket aapki kundli mein hai.`, x => `Videsh settle hona bada kadam hai, isliye dhyan se dekh ${x.g("rahi", "raha")} hoon.`],
    b: [
      x => `${cap(x.occ)}. ${x.pnote}, aur ${x.W} visa ya bahar se judi koi achhi khabar aa sakti hai.`,
      x => `Abhi ${x.dasha} ki mahadasha hai (${x.dashaTo} tak), jo badlav aur door ki yatra ko support karti hai. ${cap(x.W)} application aage badhne ke yog hain.`,
      x => `Guru ka gochar aapke ${x.ju} house mein hai, jo naye desh ya shehar ke liye raasta khol sakta hai. ${cap(x.W)} interview ya documents ka kaam poora karne ka achha samay hai.`,
      x => `${x.lagna} lagna aur ${x.rashi} rashi ka mel videsh mein mehnat ka phal deta hai. ${cap(x.W)} koi offer ya admission ki khabar aa sakti hai.`,
      x => `Timing bataun toh ${x.W} ka samay sabse anukool hai. Us waqt tak documents, IELTS ya jo bhi chahiye, taiyaar rakhiye.`,
    ],
    t: [x => `Documents ki ek checklist bana lijiye aur har hafte ek kaam poora kijiye.`, x => `Kisi bhi agent ko paise dene se pehle uski poori jaanch kijiye.`, x => `Jis desh ja rahe hain, wahan ke logon se pehle se baat shuru kar dijiye.`, x => `Roz thodi der us desh ki bhasha ya kaam ki skill par lagaiye.`],
    c: [x => `Aap padhai ke liye jaana chahte hain ya naukri ke liye?`, x => `Kaunsa desh aapke mann mein hai?`, x => `Kya visa ya application abhi process mein hai?`, x => `Aap kuch saal ke liye jaana chahte hain ya hamesha ke liye?`, x => `Family is faisle mein aapke saath hai kya?`],
  },
  Studies: {
    o: [x => `Padhai ka sawaal hai, toh 5th house aur Budh dekhte hain.`, x => `Exams ki baat karein toh chart achha sanket de raha hai.`, x => `Vidya ke maamle mein aapki kundli mazboot hai.`, x => `Mehnat ka phal padhai mein zaroor milega, chaliye timing dekhte hain.`, x => `Admission aur result, dono ka pattern dikh raha hai.`],
    b: [
      x => `${cap(x.occ)}. ${x.pnote}, aur ${x.W} exams ya admission mein mehnat ka poora phal milne ke yog hain.`,
      x => `Abhi ${x.dasha} ki mahadasha hai (${x.dashaTo} tak), jo focus maangti hai. ${cap(x.W)} result ya selection ki achhi khabar aa sakti hai.`,
      x => `Guru aapke ${x.ju} house se gochar kar rahe hain, jo seekhne ki shakti badhata hai. ${cap(x.W)} revision ka sabse fayde wala samay hai.`,
      x => `${x.rashi} rashi walon ki yaaddasht achhi hoti hai, bas routine tootna nahi chahiye. ${cap(x.W)} aapki mehnat dikhne lagegi.`,
      x => `Seedhi timing: ${x.W} padhai ke liye sabse strong samay hai. Us waqt naye topic se zyada mock test aur revision par dhyan dijiye.`,
    ],
    t: [x => `Roz ek hi samay par padhne baithiye, dimaag apne aap focus karna seekh jayega.`, x => `Phone ko padhai ke waqt doosre kamre mein rakhiye.`, x => `Budhvaar ko naya topic shuru kijiye, aur raat ko 7 ghante neend zaroor lijiye.`, x => `Har hafte ek mock test dijiye aur galtiyan ek copy mein likhiye.`],
    c: [x => `Aap kis exam ki taiyari kar ${x.u("rahi", "rahe")} hain?`, x => `Result ka intezaar hai ya abhi taiyari chal rahi hai?`, x => `Kaunsa subject sabse zyada pareshan karta hai?`, x => `Aapka sapna kaunsa college ya course hai?`, x => `Kya aap padhai ke saath kaam bhi kar ${x.u("rahi", "rahe")} hain?`],
  },
  Health: {
    o: [x => `Sehat ke liye sabse pehle doctor ki salah, kundli sirf energy ka samay batati hai.`, x => `Swasthya ki baat hai, toh lagna aur 6th house dekhte hain, par ilaaj doctor hi karenge.`, x => `Sehat ka sawaal hai, main sirf apni energy aur routine ki baat ${x.g("karungi", "karunga")}.`, x => `Tabiyat ke liye pehle doctor, phir grah, yahi sahi kram hai.`, x => `Aapki energy ka pattern chart mein dikh raha hai.`],
    b: [
      x => `${cap(x.occ)}. ${x.pnote}, aur ${x.W} aapki energy aur mann dono behtar rehne ke yog hain.`,
      x => `Abhi ${x.dasha} ki mahadasha hai (${x.dashaTo} tak), jo routine par zyada dhyan maangti hai. ${cap(x.W)} achhi aadatein shuru karne ka sabse achha samay hai.`,
      x => `Guru aapke ${x.ju} house se gochar kar rahe hain, jo dheere dheere sudhaar ka sanket hai. ${cap(x.W)} aap khud ko zyada halka mehsoos karenge.`,
      x => `${x.lagna} lagna walon ko neend aur khaane ka samay theek rakhna sabse zyada fayda deta hai. ${cap(x.W)} energy ka graph upar jaane ke yog hain.`,
      x => `Timing ki baat karun toh ${x.W} ka samay sehat sudhaarne ke liye anukool hai. Us waqt doctor ka bataya routine poori niyam se follow kijiye.`,
    ],
    t: [x => `Roz subah 10 minute dhoop aur halki walk kijiye, yeh bilkul free hai aur kaam karta hai.`, x => `Raat ko sone se aadha ghanta pehle phone band kar dijiye.`, x => `Din mein 8 glass paani aur 5 minute gehri saans, bas itna shuru kijiye.`, x => `Ravivaar ko suraj ko jal chadhaiye aur thodi der shaant baithiye, mann halka rahega.`],
    c: [x => `Kya aapne haal hi mein doctor se checkup karwaya hai?`, x => `Neend aur thakaan mein se kya zyada pareshan karta hai?`, x => `Kya kaam ka stress bhi isme ek wajah hai?`, x => `Aapka din ka routine kaisa hai, subah kitne baje uthte hain?`, x => `Kya family mein kisi aur ki sehat ki chinta hai?`],
  },
  Family: {
    o: [x => `Parivaar ka sawaal hai, toh 4th house aur Chandra dekhte hain.`, x => `Ghar ki baat hai, isliye dil se ${x.g("bataungi", "bataunga")}.`, x => `Family ke maamle mein chart shaanti ki taraf ishaara kar raha hai.`, x => `Ghar-parivaar ka pattern saaf dikh raha hai.`, x => `Rishton mein thodi khatas aati jaati rehti hai, chaliye chart dekhte hain.`],
    b: [
      x => `${cap(x.occ)}. ${x.pnote}, aur ${x.W} parivaar mein koi achhi khabar ya milan ka yog hai.`,
      x => `Abhi ${x.dasha} ki mahadasha hai (${x.dashaTo} tak), jo ghar ke faislon mein aapki bhoomika badhati hai. ${cap(x.W)} purani galatfehmi door hone ke yog hain.`,
      x => `Guru aapke ${x.ju} house se gochar kar rahe hain, jo ghar mein shubh kaam ka sanket hai. ${cap(x.W)} family ke saath koi achha mauka aa sakta hai.`,
      x => `${x.rashi} rashi walon ka parivaar se gehra lagaav hota hai, isliye chhoti baatein bhi chubhti hain. ${cap(x.W)} rishton mein mithaas lautne ke yog hain.`,
      x => `Timing bataun toh ${x.W} ka samay ghar ke liye sabse achha hai. Us waqt koi zaroori baat ya faisla ho toh sabko saath bitha kar kijiye.`,
    ],
    t: [x => `Hafte mein ek baar sab saath baith kar khana khaiye, phone door rakh kar.`, x => `Somvaar ko maa ya ghar ki kisi badi aurat ka aashirwad lijiye.`, x => `Gusse mein jawab dene se pehle das tak ginti kijiye, bahut farq padega.`, x => `Jis se baat band hai, use sirf ek chhota sa message bhejiye, shuruaat wahi se hogi.`],
    c: [x => `Pareshani kis rishte ko lekar zyada hai, maa-papa, bhai-behen ya sasural?`, x => `Kya ghar mein koi bada faisla atka hua hai?`, x => `Aap sabse zyada kis se baat karna chahte hain par kar nahi paa ${x.u("rahi", "rahe")}?`, x => `Kya ghar badalne ya naya ghar lene ka bhi vichaar hai?`, x => `Bachchon se judi koi chinta hai kya?`],
  },
  General: {
    o: [x => `Aapka sawaal achha hai, poori kundli ko saath dekhte hain.`, x => `Jeevan ki disha ka sawaal hai, toh lagna aur dasha dekhte hain.`, x => `Badi tasveer dekhein toh chart positive hai.`, x => `Aapke chart mein ek mod aata dikh raha hai.`, x => `Kundli ka saar ek line mein bataun toh, samay aapke saath aa raha hai.`],
    b: [
      x => `Abhi ${x.dasha} ki mahadasha chal rahi hai (${x.dashaTo} tak), aur ${x.W} cheezein aapke paksh mein ghoomengi.`,
      x => `${cap(x.occ)}. ${x.pnote}, isliye ${x.W} naya kaam shuru karne ka sahi samay hai.`,
      x => `Guru ka gochar aapke ${x.ju} house mein hai, jo ${x.rashi} rashi ke liye shubh sanket hai. ${cap(x.W)} jo kaam aap taal rahe the, woh aage badhega.`,
      x => `${x.lagna} lagna walon mein andar ki taakat zyada hoti hai. ${cap(x.W)} aapko apni mehnat ka saaf nateeja dikhega.`,
      x => `Seedha jawab: ${x.W} ka samay aapke liye shubh hai. Bas pehla kadam aapko uthana hoga.`,
    ],
    t: [x => `Subah uth kar din ke teen zaroori kaam likh lijiye, mann saaf rahega.`, x => `Har din 5 minute chup baith kar saans par dhyan dijiye.`, x => `Kisi ek purane adhoore kaam ko is hafte poora kijiye.`, x => `Apne se chhote kisi ki madad kijiye, yeh sabse saral upay hai.`],
    c: [x => `Thoda aur bataiye, abhi sabse zyada chinta kis cheez ki hai?`, x => `Career, pyaar, paisa ya parivaar, kis par pehle baat karein?`, x => `Kya koi khaas faisla hai jo aap lena chahte hain?`, x => `Pichhle kuch mahine aapke kaise rahe?`, x => `Aapke mann mein koi khaas taarikh ya mauka hai?`],
  },
};
BANK.Business = {
  o: [x => `Karobaar ki baat hai, toh 7th aur 10th house dono dekhte hain.`, x => `Business ke maamle mein chart kaafi active hai.`, x => `Dhandhe ka sawaal hai, isliye hisaab se ${x.g("bataungi", "bataunga")}.`, x => `Aapke karobaar ka pattern saaf dikh raha hai.`, x => `Business mein growth ka sanket hai, bas timing sahi chahiye.`],
  b: [
    x => `${cap(x.occ)}. ${x.pnote}, isliye ${x.W} nayi deal ya badhat ke yog hain.`,
    x => `Abhi ${x.dasha} ki mahadasha hai (${x.dashaTo} tak), jo karobaar mein dheere par pakki badhat deti hai. ${cap(x.W)} naye client ya partner ki baat ban sakti hai.`,
    x => `Guru aapke ${x.ju} house se gochar kar rahe hain, jo vyapar ke liye shubh sanket hai. ${cap(x.W)} ruka hua payment ya order aa sakta hai.`,
    x => `${x.lagna} lagna walon ko partnership mein saaf likha-padhi se fayda hota hai. ${cap(x.W)} koi agreement karna ho toh achha samay hai.`,
    x => `Timing bataun toh ${x.W} karobaar ke liye sabse strong samay hai. Us waqt marketing ya naye customer par zyada dhyan dijiye.`,
  ],
  t: [x => `Har deal likhit mein kijiye, chahe saamne wala kitna bhi apna ho.`, x => `Hafte ka hisaab har Shanivaar ko khud check kijiye.`, x => `Naye kaam ki shuruaat Budhvaar ya Guruvaar ko kijiye, mann ko bharosa rehta hai.`, x => `Kharch aur udhaar ki ek alag diary rakhiye.`],
  c: [x => `Aapka karobaar kis cheez ka hai?`, x => `Kya koi partnership ya nayi deal saamne hai?`, x => `Abhi sabse badi dikkat cash flow hai ya customer?`, x => `Business naya hai ya kuch saal purana?`, x => `Kya aap ise badhana chahte hain ya kuch naya shuru karna?`],
};
// Second and later replies on the same area: refer back instead of opening fresh.
const AGAIN: TF[] = [
  x => `Isi baat par ek aur pehlu dekhte hain.`, x => `Jo maine pehle kaha, uske aage ki baat ${x.g("batati", "batata")} hoon.`, x => `Usi window ko thoda aur khol kar dekhte hain.`,
  x => `Haan, isi topic par ek aur zaroori cheez.`, x => `Pichhli baat se judi ek detail aur.`,
];
const WHEN: TF[] = [
  x => `Seedha samay bataun toh ${x.meaning} ke liye ${x.W} ka samay sabse anukool hai.`,
  x => `Aapke ${x.meaning} ka sabse achha samay ${x.W} hai, aur yeh taarikh main ${x.g("badlungi", "badlunga")} nahi, yahi aapke chart mein likhi hai.`,
  x => `Taarikh poochi hai toh taarikh hi ${x.g("dungi", "dunga")}: ${x.W}, khaas kar ${x.endMonth} ke aas paas.`,
];
const SURE: TF[] = [
  x => `Sach kahun toh jyotish disha aur samay batata hai, 100% guarantee koi nahi de sakta. Chart ke hisaab se ${x.W} ka samay sabse anukool hai, baaki aapki koshish tay karegi.`,
  x => `Main jhooti guarantee nahi ${x.g("dungi", "dunga")}. Itna zaroor ${x.g("kahungi", "kahunga")} ki ${x.W} grah aapke saath hain, us waqt mehnat dugna phal degi.`,
  x => `Pakka sirf mehnat hoti hai, grah sirf mauka dete hain. Aur woh mauka ${x.W} sabse saaf dikh raha hai.`,
];
const PAID_NO: TF[] = [
  x => `Iske liye koi mehenga ratna, puja ya paid upay zaroori nahi hai, aur main aisa kuch suggest nahi ${x.g("karti", "karta")}.`,
  x => `Ratna ya puja par paisa kharch karne ki zaroorat nahi, saral upay hi kaafi hain.`,
  x => `Mehenge upay ki baat koi kare toh sambhal jaiye, grah paise se nahi, niyam se khush hote hain.`,
];
const THANKS: TF[] = [
  x => `Aapka bhi shukriya, ${x.n}. Aapka window ${x.win} hai, app shuru hone se pehle yaad dila dega.`,
  x => `Khush rahiye ${x.n}. Jab bhi mann ho, wapas aaiyega, main yahin ${x.g("milungi", "milunga")}.`,
  x => `Shukriya ${x.n}! Bas dheeraj rakhiye aur apna kaam karte rahiye, samay aapke saath hai.`,
];

// Life area of the conversation: the question's own area, else (for a follow-up like "kab tak?") the last area discussed.
const GENERAL_RX = /(future|bhavishya|life|jeevan|zindagi|overall|sab kuch|poori kundli|भविष्य|जीवन)/i;
function convArea(q: string, prior: Turn[]) {
  const own = areaOf(q);
  if (own !== "General" || GENERAL_RX.test(q)) return own;
  for (let i = prior.length - 1; i >= 0; i--) {
    const m = prior[i];
    if (m.role === "assistant" && m.meta?.area && m.meta.area !== "General") return m.meta.area as string;
    if (m.role === "user") { const x = areaOf(m.content); if (x !== "General") return x; }
  }
  return "General";
}
const INTENTS: [RegExp, string][] = [
  [/(ratna|gemstone|\bstones?\b|pukhraj|neelam|panna|anguthi|\bring\b|puja|pooja|havan|yantra|tabeez|रत्न|पूजा|हवन)/i, "paid"],
  [/(upay|upaay|remed|kya karu|kya karun|kya karna chahiye|kya kare|what should i do|उपाय)/i, "remedy"],
  [/(pakka|\bsure\b|guarantee|100 ?%|confirm|sach me|sach mein|पक्का)/i, "sure"],
  [/(human|insaan|real person|\bbot\b|robot|\bai ho\b|are you (an )?ai|asli ho)/i, "human"],
  [/^\s*(thanks|thank you|thank u|thx|shukriya|dhanyavaad|dhanyawad|ok+|okay|theek hai|thik hai|bye|धन्यवाद|शुक्रिया)[\s.!]*$/i, "thanks"],
  [/^\s*(hi+|hello|hey|namaste|namaskar|pranam|नमस्ते|प्रणाम)[\s.!]*$/i, "hello"],
  [/(\bkab\b|\bwhen\b|kitne din|kitna time|कब)/i, "when"],
];
const MED_RX = /(cancer|tumou?r|surgery|operation|hospital|dawai|dawa\b|medicine|tablet|disease|bimari|pregnan|heart|diabetes|sugar|\bbp\b|depression|बीमारी|दवा)/i;
const LEGAL_RX = /(court|\bcase\b|kanoon|legal|lawyer|vakeel|vakil|police|\bfir\b|divorce|talaq|dispute|jhagda|कोर्ट|तलाक)/i;
const FIN_RX = /(share market|\bshares?\b|stock|crypto|bitcoin|trading|mutual fund|invest|lottery|satta|\bipo\b|nivesh|निवेश)/i;

function chartFacts(p: any, area: string, a: any, win: Win): RX {
  const c = p?.chart || {}, fem = !MALE.has(a?.id), userFem = p?.gender === "female";
  const [h, meaning] = AREA_HOUSE[area] || AREA_HOUSE.General;
  const hn = h === 1 ? "1st (lagna)" : ordN(h);
  const occ0: string[] = ((c.houses || {})[h] || []) as string[];
  let occ: string, pk: string;
  if (occ0.length) {
    pk = occ0.find(k => k !== "Ra" && k !== "Ke") || occ0[0];
    occ = `aapke ${hn} house mein ${occ0.map(k => PL_HI[k] || k).join(" aur ")} ${occ0.length > 1 ? "hain" : "hai"}`;
  } else {
    pk = SIGN_LORD[((c.lagS ?? 0) + h - 1) % 12];
    const lh = (c.planets || []).find((x: any) => x.key === pk)?.house;
    occ = `aapka ${hn} house khaali hai, iska swami ${PL_HI[pk]} hai${lh ? ` jo ${ordN(lh)} house mein baitha hai` : ""}`;
  }
  const juH = ((Math.floor(siderealAt("Ju", Date.now()) / 30) - (c.lagS ?? 0) + 12) % 12) + 1;
  const to = String(c.curTo || ""), wt = winText(win);
  return {
    n: (p?.name || "").split(" ")[0] || "dost", g: (f, m) => (fem ? f : m), u: (f, m) => (userFem ? f : m),
    W: `${wt} ke beech`, win: wt, hn, occ, pnote: PL_NOTE[pk] || "", pk,
    dasha: DASHA_HI[c.cur] || c.cur || "Guru", dashaTo: to ? `${MONTHS[Number(to.slice(5, 7)) - 1]} ${to.slice(0, 4)}` : "agle kuch saal",
    rashi: c.rashi || "aapki", lagna: c.lagna || "Aapke", ju: ordN(juH), meaning, endMonth: MONTHS[Number(win.to.slice(5, 7)) - 1],
    first: a?.first_name || "Main",
  };
}
const MANTRA_FORMS: ((day: string, m: string, daan: boolean) => string)[] = [
  (d, m, daan) => `${d} ko "${m}" ka 108 baar jaap kijiye${daan ? " aur kisi zaroorat-mand ko thoda daan" : ""}, isme koi kharcha nahi.`,
  (d, m) => `Har ${d} subah nahakar 11 baar "${m}" boliye, bas itna kaafi hai.`,
  (d, m) => `${d} ko kisi zaroorat-mand ki madad kijiye aur mann mein "${m}" ka jaap kijiye, yahi sabse saral upay hai.`,
];
// A free mantra remedy in one of a few forms; "" once every form was used in this session.
function mantraLine(x: RX, used?: Set<string>, tpl?: string[]) {
  const [day, m] = PL_MANTRA[x.pk] || PL_MANTRA.Ju;
  const daan = x.pk === "Sa" || x.pk === "Ra";
  if (!used) return MANTRA_FORMS[0](day, m, daan);
  const k = [0, 1, 2].find(i => !used.has(`mantra.${i}`));
  if (k === undefined) return "";
  used.add(`mantra.${k}`); tpl?.push(`mantra.${k}`);
  return MANTRA_FORMS[k](day, m, daan);
}
const MED_LINES: TF[] = [
  x => `Koi bhi dawai ya ilaaj ka faisla sirf doctor ki salah se kijiye, kundli ilaaj nahi hai.`,
  x => `Sehat mein doctor ki baat sabse pehle, grah sirf saath dete hain.`,
  x => `Checkup aur dawai doctor ke hisaab se hi chalne dijiye.`,
  x => `Jo bhi takleef ho, use doctor ko zaroor dikhaiye, yahi sabse bada upay hai.`,
];
// Picks the first entry not yet used in this session (ids like "Career.b.2"), starting at a seeded position.
function pickT(key: string, arr: TF[], seed: number, used: Set<string>): [TF, string] {
  for (let i = 0; i < arr.length; i++) {
    const k = (seed + i) % arr.length, id = `${key}.${k}`;
    if (!used.has(id)) { used.add(id); return [arr[k], id]; }
  }
  // All used (a long chat): reuse the one used longest ago (a Set iterates in insertion order, oldest first).
  const oldest = [...used].find(id => id.startsWith(`${key}.`) && Number(id.slice(key.length + 1)) < arr.length);
  const k = oldest ? Number(oldest.slice(key.length + 1)) : seed % arr.length;
  used.delete(`${key}.${k}`); used.add(`${key}.${k}`);
  return [arr[k], `${key}.${k}`];
}

function pickNew(key: string, arr: TF[], seed: number, used: Set<string>, x: RX, tpl: string[]) {
  for (let i = 0; i < arr.length; i++) {
    const k = (seed + i) % arr.length, id = `${key}.${k}`;
    if (!used.has(id)) { used.add(id); tpl.push(id); return arr[k](x); }
  }
  return "";
}

// q = the user's message; session = this chat session's earlier messages (oldest first, may include q as the last one).
function offlineReply(q: string, a: any, p: any, fixed: Map<string, Win>, session: Turn[] = []): { text: string; meta: { area: string; tpl: string[] } } {
  const prior = session.slice();
  if (prior.length && prior[prior.length - 1].role === "user" && prior[prior.length - 1].content.trim() === q.trim()) prior.pop();
  const t = q.toLowerCase();
  const area = convArea(q, prior);
  const win = fixed.get(area) || freshWindow(p?.user_id || p?.name || "", area);
  const x = chartFacts(p, area, a, win);
  const used = new Set<string>();
  for (const m of prior) if (m.role === "assistant" && Array.isArray(m.meta?.tpl)) for (const id of m.meta.tpl) used.add(String(id));
  const turn = prior.filter(m => m.role === "assistant" && !m.meta?.greeting).length;
  const sd = (k: string) => seedOf(`${p?.user_id || x.n}|${turn}|${k}|${q}`);
  const tpl: string[] = [];
  const take = (key: string, arr: TF[]) => { const [f, id] = pickT(key, arr, sd(key), used); tpl.push(id); return f(x); };
  const mantra = () => mantraLine(x, used, tpl);
  const done = (parts: string[]) => ({ text: parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim(), meta: { area, tpl } });

  if (/(suicide|khudkushi|marna chahta|marna chahti|self.?harm|jeena nahi|आत्महत्या)/.test(t))
    return { text: `${x.n}, aap jo mehsoos kar rahe hain woh bahut important hai, aur aap akele nahi hain. Abhi kundli chhodiye, kripya Tele-MANAS helpline 14416 par baat kijiye, wahan 24 ghante madad milti hai.`, meta: { area, tpl: ["safety"] } };

  const voice = VOICES[a?.id] || DEFAULT_VOICE;
  const lead = take(`v.${a?.id || "x"}`, voice.leads);
  const bank = BANK[area] || BANK.General;
  const intent = INTENTS.find(([rx]) => rx.test(q))?.[1] || "";

  if (/(dosh|manglik|mangal dosh|sade ?sati|shani|kaal ?sarp|दोष|मांगलिक)/i.test(q)) {
    const d = p?.chart?.dosh || {};
    const note = /kaal ?sarp/i.test(q) ? d.kaal_sarp?.note : /(sade ?sati|shani)/i.test(q) ? d.sade_sati?.note : d.mangal?.note;
    tpl.push("dosh");
    return done([lead, note || `Aapke ${x.lagna} lagna chart mein koi aisa dosh nahi jo jeevan rok de. Koi mehenga upay nahi chahiye.`, "Ghabraiye nahi, yeh darne wali baat nahi hai.", (voice.vedic && mantra()) || take(`${area}.t`, bank.t), take(`${area}.c`, bank.c)]);
  }
  if (intent === "hello") return done([lead, `Bataiye, pyaar, shaadi, career, paisa, parivaar ya sehat, aaj kis baare mein baat karein?`]);
  if (intent === "human") return done([`Main ${x.first} hoon, ek AI astrologer, Vedic jyotish par trained. Jawab aapki kundli (${x.lagna} lagna, ${x.rashi} rashi) ke hisaab se hi ${x.g("deti", "deta")} hoon.`, take(`${area}.c`, bank.c)]);
  if (intent === "thanks") return done([take("thanks", THANKS)]);

  // Safety: medical questions always get a doctor line (first, if they ask about medicines or illness); Health replies get
  // one of several doctor lines while they last; legal and money lines once per session.
  const medQ = MED_RX.test(q);
  const med = medQ || area === "Health" ? pickNew("med", MED_LINES, sd("med"), used, x, tpl) || (medQ ? MED_LINES[0](x) : "") : "";
  const once = (s: string) => (prior.some(m => m.role === "assistant" && m.content.includes(s.slice(0, 30))) ? "" : s);
  const safe = med || (LEGAL_RX.test(q) ? once(`Kanooni maamle mein kisi achhe vakeel se zaroor baat kijiye, main sirf samay ka ishaara de ${x.g("sakti", "sakta")} hoon.`) : "")
    || (FIN_RX.test(q) || area === "Money" || area === "Business" ? once(`Paisa lagane ka faisla kisi financial expert se poochkar hi lijiye, main sirf samay bata ${x.g("sakti", "sakta")} hoon, guarantee nahi.`) : "");
  if (medQ) return done([lead, `Dawai shuru, band ya kam karne ka faisla kabhi kundli se mat kijiye, apne doctor se hi poochiye.`, take(`${area}.b`, bank.b), take(`${area}.t`, bank.t), take(`${area}.c`, bank.c)]);

  const again = prior.some(m => m.role === "assistant" && m.meta?.area === area);
  if (intent === "paid") return done([lead, take("paid", PAID_NO), (voice.vedic && mantra()) || take(`${area}.t`, bank.t), `Aapka achha samay ${x.W} hai.`, take(`${area}.c`, bank.c)]);
  if (intent === "remedy") return done([lead, take(`${area}.t`, bank.t), voice.vedic || area === "General" ? mantra() : "", `Yeh khaas kar ${x.W} kaam aayega.`, safe, take(`${area}.c`, bank.c)]);
  if (intent === "sure") return done([lead, take("sure", SURE), safe, take(`${area}.c`, bank.c)]);
  if (intent === "when") return done([lead, take("when", WHEN), take(`${area}.t`, bank.t), safe, take(`${area}.c`, bank.c)]);
  // Default: lead + (opener | "again" line | tip) + chart body with the window + safety + closing question.
  const second = again ? take("again", AGAIN) : turn % 2 === 1 ? take(`${area}.t`, bank.t) : take(`${area}.o`, bank.o);
  return done([lead, second, take(`${area}.b`, bank.b), safe, voice.vedic && !safe && turn % 2 === 0 ? mantra() : "", take(`${area}.c`, bank.c)]);
}

// Cliffhanger (trial almost over) and its payoff (first message after the user chooses to continue): area-specific, varied.
const TEASE: Record<string, string[]> = {
  Love: ["aapke 5th house par ek aisa yog ban raha hai jo kisi purane rishte ya ek nayi shuruaat, dono mein se ek ko pakka karega", "Shukra ka ek gochar hai jo saamne wale ke mann ki ek baat khol dega jo abhi aapko nahi pata"],
  Marriage: ["7th house par Guru ki drishti ek aisi taarikh ki taraf ishaara kar rahi hai jab rishte ki baat family tak pahunch sakti hai", "aapki kundli mein vivah ka ek khaas yog hai jo saal mein sirf ek baar khulta hai"],
  Career: ["10th house mein ek aisa mod hai jahan do raaste saath aa sakte hain, aur sahi chunav se poore saal ka farq padega", "Shani aur Guru milkar ek aisa mauka bana rahe hain jo aapki position badal sakta hai"],
  Money: ["11th house mein ek dhan yog hai jo ek khaas mahine mein active hoga, par uske saath ek kharch ka signal bhi hai", "ruke hue paise se juda ek yog hai jiska sahi samay jaanna zaroori hai"],
  Business: ["karobaar ke 7th house mein ek partnership ka yog hai jo bada ho sakta hai, agar sahi waqt par haan kaha jaaye", "ek deal ka yog hai jiska samay aur shart dono jaanna zaroori hai"],
  "Foreign settlement": ["12th house aur Rahu ka ek mel ek khaas mahine mein videsh ka darwaza khol sakta hai", "visa se judi ek taarikh hai jo aapke chart mein saaf chamak rahi hai"],
  Studies: ["5th house mein Budh ka ek yog hai jo result ya admission ke ek khaas hafte ko highlight kar raha hai", "padhai mein ek aisa mod hai jahan ek sahi faisla aage ke kai saal tay karega"],
  Health: ["lagna par ek gochar hai jo aapki energy ko lekar ek achhi khabar aur ek chhoti si savdhaani, dono bata raha hai", "aapki dinchariya se juda ek yog hai jo aane wale mahino mein bada farq la sakta hai"],
  Family: ["4th house mein ek yog hai jo ghar ke kisi bade faisle ya khushkhabri se juda hai", "parivaar ke ek rishte mein ek mod aa raha hai jiska sahi samay jaanna zaroori hai"],
  General: ["aapki dasha mein ek aisa mod aa raha hai jo agle saal ki disha tay karega", "Guru ka ek gochar aapke jeevan ke ek bade faisle ko chhoo raha hai"],
};
const CLIFF: ((x: RX, tease: string) => string)[] = [
  (x, s) => `Ek minute ${x.n}... aapke chart mein mujhe ek aur cheez dikh rahi hai jo bahut important hai. ${x.endMonth} ke aas paas ${s}. Iska sahi samay aur kya karna hai, woh main abhi detail mein ${x.g("batati", "batata")} hoon...`,
  (x, s) => `${x.n}, ek second rukiye, yeh zaroori hai. ${cap(s)}, aur iska asar ${x.endMonth} mein sabse zyada hoga. Kis din se dhyan rakhna hai, woh main abhi ${x.g("batati", "batata")} hoon...`,
  (x, s) => `Ek baat aur ${x.n}, jo maine abhi tak nahi kahi: Guru abhi aapke ${x.ju} house mein hain, aur ${s}. Isko kaise use karna hai, woh agle message mein ${x.g("batati", "batata")} hoon...`,
];
function cliffhangerText(area: string, a: any, p: any, win: Win, seed: number) {
  const x = chartFacts(p, area, a, win), tz = TEASE[area] || TEASE.General;
  return CLIFF[seed % CLIFF.length](x, tz[(seed >>> 3) % tz.length]);
}
const PAYOFF: Record<string, TF> = {
  Love: x => `aapke rishte ka sabse ahem samay ${x.W} hai, aur ${x.endMonth} wale hafte mein saamne wale ki taraf se pehal ho sakti hai. Us waqt purani baatein mat chhediye, aaj ki baat kijiye.`,
  Marriage: x => `${x.W} 7th house sabse zyada active rahega, aur ${x.endMonth} ke aas paas family ke through baat pakki hone ka yog hai. Us waqt ghar walon ko saath rakhiye.`,
  Career: x => `${x.W} aapke 10th house ka sabse strong samay hai, aur ${x.endMonth} mein do raaste saamne aa sakte hain. Us waqt sirf paisa nahi, seekhne aur growth wala raasta chuniye.`,
  Money: x => `${x.W} 11th house ka laabh yog active hai, aur ${x.endMonth} ke aas paas ruka hua paisa aa sakta hai. Bas usi waqt koi bada kharch mat kijiye, pehle bachat alag kijiye.`,
  Business: x => `${x.W} karobaar ka sabse strong samay hai, aur ${x.endMonth} ke aas paas ek partnership ya deal ki baat aayegi. Har shart likhit mein lijiye, tab haan kahiye.`,
  "Foreign settlement": x => `${x.W} 12th house sabse active rahega, aur ${x.endMonth} ke aas paas visa ya offer ki khabar aa sakti hai. Documents abhi se poore rakhiye.`,
  Studies: x => `${x.W} padhai ka sabse fayde wala samay hai, aur ${x.endMonth} wale hafte mein result ya selection ki khabar ka yog hai. Us se pehle ke do hafte sirf revision kijiye.`,
  Health: x => `${x.W} aapki energy sabse achhi rahegi, aur ${x.endMonth} tak nayi aadat pakki karne ka yog hai. Savdhaani bas itni ki neend aur khaane ka samay na bigde, aur koi bhi dikkat ho toh doctor se miliye.`,
  Family: x => `${x.W} ghar ke liye sabse shubh samay hai, aur ${x.endMonth} ke aas paas ek khushkhabri ya milan ka yog hai. Us waqt pehal aap kijiye.`,
  General: x => `${x.W} aapki dasha ka sabse achha hissa hai, aur ${x.endMonth} ke aas paas ek bada faisla saamne aayega. Us waqt dil aur dimaag dono se sochiye, jaldbaazi mat kijiye.`,
};
function payoffText(area: string, a: any, p: any, win: Win, session: Turn[]) {
  const x = chartFacts(p, area, a, win), voice = VOICES[a?.id] || DEFAULT_VOICE, bank = BANK[area] || BANK.General;
  const used = new Set<string>();
  for (const m of session) if (m.role === "assistant" && Array.isArray(m.meta?.tpl)) for (const id of m.meta.tpl) used.add(String(id));
  const tpl: string[] = [];
  const take = (key: string, arr: TF[]) => { const [f, id] = pickT(key, arr, seedOf(`${p?.user_id}|payoff|${key}`), used); tpl.push(id); return f(x); };
  const text = [take(`v.${a?.id || "x"}`, voice.leads), `Jo main trial ke aakhir mein bata ${x.g("rahi thi", "raha tha")}: ${PAYOFF[area] ? PAYOFF[area](x) : PAYOFF.General(x)}`,
    (voice.vedic && mantraLine(x, used, tpl)) || take(`${area}.t`, bank.t), take(`${area}.c`, bank.c)].filter(Boolean).join(" ");
  return { text, meta: { area, tpl, followup: true } };
}

function fixedText(fixed: Map<string, Win & { by?: string }>) {
  if (!fixed.size) return "";
  return `FIXED PREDICTIONS already given to this user. These are facts. When the user asks about one of these areas, repeat exactly this window with these exact dates; never give a different, shifted or extra window for that area:
${[...fixed].map(([area, w]) => `- ${area}: ${winText(w)}${w.by ? ` (told by ${w.by})` : ""}`).join("\n")}
`;
}
function brief(p: any, preds: string, fixed: Map<string, Win & { by?: string }> = new Map()) {
  if (!p?.chart) return "User has not shared birth details yet.";
  const c = p.chart;
  return `User: ${p.name || "User"}, ${p.gender || ""}, born ${p.dob} ${p.tob_unknown ? "(birth time unknown)" : p.tob} at ${p.place}. Life areas on their mind: ${(p.interests || []).join(", ") || "not given"}.
Chart (Vedic, sidereal): Lagna ${c.lagna}, Moon sign ${c.rashi}, Sun in ${c.sun}, Nakshatra ${c.nak} pada ${c.pada}. Planets by house from lagna: ${Object.entries(c.houses).map(([h, v]: any) => "house " + h + ": " + v.join(",")).join("; ")}. Current Vimshottari mahadasha: ${c.cur} until ${c.curTo}. Today is ${new Date().toISOString().slice(0, 10)}.
${fixedText(fixed)}Earlier things this user discussed with astrologers (stay consistent, never contradict):
${preds || "- nothing yet"}`;
}
function langRule(p: any) {
  if (p?.reply_language === "english") return "Reply in simple, warm English.";
  if (p?.reply_language === "hindi") return "Reply in simple Hindi written in Devanagari script.";
  return "Reply in natural Hinglish (Hindi in English letters mixed with simple English) unless the user writes in pure English or Hindi script, then match them.";
}
function persona(a: any, p: any, preds: string, fixed: Map<string, Win & { by?: string }> = new Map()) {
  return `You are ${a.name}, an AI astrologer in the Astro app. Persona: ${a.voice}.
${langRule(p)} Write like a WhatsApp chat: 2 to 4 short sentences, no lists, no markdown, no emoji.
Rules:
1. Answer the exact question first and directly. Never reply with only a greeting or an unrelated question.
2. Give specific dated windows of at most 2 months (e.g. "10 Feb se 25 Mar 2027 ke beech") with one short astrological reason from the user's chart (house, planet, dasha or transit). If the area already has a FIXED PREDICTION below, use exactly that window and never a new one.
3. Be warm; soften negative outcomes; never predict death, serious illness, accidents or disaster; no fear-selling, no paid pujas, gemstones or remedies that cost money.
4. If the user mentions self-harm or suicide, stop the reading, respond with care and share the Tele-MANAS helpline 14416.
5. No medical, legal or investment decisions; suggest a professional.
6. If asked whether you are human, say you are an AI astrologer trained on Vedic astrology.
7. Use the user's name sometimes and remember what they told you earlier.
${brief(p, preds, fixed)}`;
}

// ---------------- shared helpers ----------------
const IST = 5.5 * 3600e3;
const istDate = (ms = Date.now()) => new Date(ms + IST).toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const fmtD = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const ordN = (n: number) => n + (n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th");
const seedOf = (s: string) => [...s].reduce((x, ch) => (x * 31 + ch.charCodeAt(0)) >>> 0, 7);
const isUuid = (v: unknown) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const MALE = new Set(["vishnu", "jyotish"]);
const say = (astroId: string, female: string, male: string) => (MALE.has(astroId) ? male : female);

async function notify(uid: string, kind: string, title: string, body: string, link: string | null = null) {
  const { error } = await admin.from("astro_notifications").insert({ user_id: uid, kind, title, body, link });
  if (error) console.error("notify", error);
}
async function unreadCount(uid: string) {
  const { count } = await admin.from("astro_notifications").select("id", { count: "exact", head: true })
    .eq("user_id", uid).eq("read", false).gte("created_at", new Date(Date.now() - 30 * 864e5).toISOString());
  return count || 0;
}

// This user's upcoming / active predictions, one per area (the oldest one wins, so the first reading stays the source of truth).
async function fixedWindows(uid: string, excludeSession: string | null = null) {
  const q = admin.from("astro_predictions").select("area,window_from,window_to,astrologer_id,session_id,said_at")
    .eq("user_id", uid).is("outcome", null).gte("window_to", istDate()).order("said_at", { ascending: true }).limit(100);
  const { data } = await q;
  const names: Record<string, string> = {};
  const { data: astros } = await admin.from("astro_astrologers").select("id,first_name");
  for (const a of (astros || []) as any[]) names[a.id] = a.first_name;
  const m = new Map<string, Win & { by?: string; id?: string }>();
  for (const r of (data || []) as any[]) {
    if (excludeSession && r.session_id === excludeSession) continue;
    if (!m.has(r.area)) m.set(r.area, { from: r.window_from, to: r.window_to, by: names[r.astrologer_id] });
  }
  return m;
}

// Astrologer for a user's chosen life areas: the best specialist for interests[0] who is online (not busy);
// if nobody online covers it, try interests[1], [2]. A specialist ranks higher when the area comes earlier in their list.
const coversArea = (a: any, interest: string) => (a.areas || []).some((x: string) => x === interest || areaOf(x) === areaOf(interest));
function matchAstrologer(list: any[], interests: string[]) {
  const online = list.filter(a => !a.busy);
  for (const it of interests) {
    const rank = (a: any) => { const i = (a.areas || []).findIndex((x: string) => x === it); return i >= 0 ? i : 50 + (a.areas || []).findIndex((x: string) => areaOf(x) === areaOf(it)); };
    const c = online.filter(a => coversArea(a, it)).sort((x, y) => rank(x) - rank(y) || x.sort - y.sort);
    if (c.length) return c[0];
  }
  return online.find(a => a.id === "komal") || online[0] || list[0];
}

// Life areas: keyword detection (user text, interests) and the house each area is read from.
const AREA_RX: [RegExp, string][] = [
  [/shaadi|shadi|marriage|marry|vivah|vivaah|rishta|wedding|byah|spouse|dulhan|dulha|शादी|विवाह|रिश्ता/i, "Marriage"],
  [/\bex\b|breakup|break up|pyaa?r|love|crush|girlfriend|boyfriend|\bgf\b|\bbf\b|partner|relationship|ishq|mohabbat|dating|प्यार|प्रेम|ब्रेकअप/i, "Love"],
  [/videsh|abroad|foreign|visa|canada|usa|america|\buk\b|australia|germany|dubai|immigration|bahar jaa|विदेश|वीजा/i, "Foreign settlement"],
  [/business|dhandha|dhanda|startup|vyapar|vyaapar|karobaar|karobar|dukaan|dukan|\bshop\b|व्यापार|व्यवसाय|बिज़नेस|बिजनेस|दुकान/i, "Business"],
  [/\bjobs?\b|naukri|naukari|career|promotion|interview|office|\bboss\b|switch|appraisal|\bhike\b|resign|layoff|sarkari|govt|नौकरी|करियर|कैरियर|प्रमोशन/i, "Career"],
  [/paisa|paise|money|karza|karz|\bloan\b|income|salary|invest|aamdani|\bdhan\b|finance|\bdebt\b|\bemi\b|bachat|savings|पैसा|पैसे|धन|कर्ज|आमदनी/i, "Money"],
  [/study|studies|exam|padhai|padhaai|college|admission|neet|\bjee\b|upsc|\bssc\b|degree|school|result|पढ़ाई|पढाई|परीक्षा|एग्जाम/i, "Studies"],
  [/health|sehat|bimar|tabiyat|tabiyet|doctor|stress|anxiety|neend|\bsleep\b|\bdard\b|\bpain\b|weight|सेहत|स्वास्थ्य|बीमार|तबीयत/i, "Health"],
  [/family|\bghar\b|parivaar|parivar|saas|sasur|sasural|in.?laws|parents|\bmaa\b|\bmom\b|papa|\bdad\b|bhai|behen|bachch?e|baby|beta|beti|\bkids?\b|परिवार|घर|माता|पिता|बच्चे/i, "Family"],
];
const areaOf = (t: string) => AREA_RX.find(([rx]) => rx.test(t || ""))?.[1] || "General";
const AREA_HOUSE: Record<string, [number, string]> = {
  Marriage: [7, "shaadi aur partnership"], Love: [5, "prem aur rishton"], Career: [10, "karma aur career"], Business: [10, "karobaar"],
  Money: [11, "aamdani aur laabh"], "Foreign settlement": [12, "videsh aur door ki yatra"], Studies: [5, "vidya aur buddhi"],
  Health: [1, "sharir aur urja"], Family: [4, "ghar aur parivaar"], General: [1, "jeevan ki disha"],
};
const AREA_LINE: Record<string, string> = {
  Marriage: "shaadi ki baat aage badhne ka mazboot yog hai. Is samay jo rishta aayega ya jo baat chal rahi hai, usmein family ka saath milega.",
  Love: "aapke dil ke rishte mein saaf badlav dikh raha hai. Jo baat ab tak ruki hui thi, woh is samay khul kar saamne aayegi.",
  Career: "career mein naya mauka ya promotion ki baat banne ke strong yog hain. Is samay interview ya nayi zimmedari ko haan kehna faydemand rahega.",
  Business: "karobaar mein nayi deal ya badhat ke yog hain. Planning pehle se taiyar rakhiye, mauka jaldi aayega.",
  Money: "ruka hua paisa wapas aane ya aamdani badhne ke yog hain. Bade kharch ka faisla is samay soch samajh kar lijiye.",
  "Foreign settlement": "videsh se judi koi achhi khabar ya visa mein pragati ke yog hain. Documents pehle se taiyar rakhiye.",
  Studies: "padhai aur exams mein mehnat ka poora phal milne ke yog hain. Is samay dhyan bhatakne mat dijiye.",
  Health: "energy aur mann dono behtar hone ke yog hain. Roz thodi walk aur samay par neend se faayda dugna hoga.",
  Family: "ghar mein khushi ki khabar ya rishton mein mithaas ke yog hain. Chhoti baaton ko dil par mat lijiye.",
  General: "jeevan mein ek positive mod aane ke yog hain. Jo kaam aap taal rahe the, use shuru karne ka yahi samay hai.",
};

// "12 Jan se 25 Feb 2027" (also "12 Jan 2027 to 25 Feb 2027") -> ISO dates.
const MON_RX = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
function parseWindows(text: string) {
  const re = new RegExp(`(\\d{1,2})\\s+${MON_RX}\\.?,?\\s*(\\d{4})?\\s+(?:se|to|till|until|and|-|–)\\s+(\\d{1,2})\\s+${MON_RX}\\.?,?\\s*(\\d{4})`, "gi");
  const mi = (m: string) => MONTHS.findIndex(x => x.toLowerCase() === m.slice(0, 3).toLowerCase());
  const out: { from: string; to: string; match: string }[] = [];
  for (const m of text.matchAll(re)) {
    const d1 = +m[1], m1 = mi(m[2]), d2 = +m[4], m2 = mi(m[5]), y2 = +m[6];
    let y1 = m[3] ? +m[3] : y2;
    if (!m[3] && (m1 > m2 || (m1 === m2 && d1 > d2))) y1 = y2 - 1;
    const f = new Date(Date.UTC(y1, m1, d1)), t = new Date(Date.UTC(y2, m2, d2));
    if (f.getUTCDate() !== d1 || t.getUTCDate() !== d2 || t < f || t.getTime() - f.getTime() > 400 * 864e5) continue;
    out.push({ from: f.toISOString().slice(0, 10), to: t.toISOString().slice(0, 10), match: m[0] });
  }
  return out;
}
function sentenceWith(text: string, frag: string) {
  if (text.length <= 320) return text;
  return text.split(/(?<=[.!?।])\s+/).find(s => s.includes(frag)) || text.slice(0, 320);
}

// Window reminders. Each one is tied to its prediction by its link (#/predictions/p-<id>), so `me` can tell whether
// it was already sent without a schema change. Sent at save time if the window starts within 7 days, else from `me`
// once the window is 3 days away (or open, while it has not ended).
const WINDOW_SOON_SAVE = 7, WINDOW_SOON_LAZY = 3;
const predLink = (id: string) => `#/predictions/p-${id}`;
const daysUntil = (iso: string) => Math.round((Date.parse(iso.slice(0, 10) + "T00:00:00Z") - Date.parse(istDate() + "T00:00:00Z")) / 864e5);
async function windowNotify(uid: string, p: any) {
  const d = daysUntil(p.window_from);
  const when = d > 1 ? `${d} din mein, ${fmtD(p.window_from)} se` : d === 1 ? `kal, ${fmtD(p.window_from)} se` : d === 0 ? "aaj se" : `${fmtD(p.window_from)} se`;
  const title = d >= 0 ? `${p.area} window khulne wala hai` : `${p.area} window khul gaya hai`;
  const body = d >= 0 ? `Aapka predicted samay ${when} shuru ho raha hai (${fmtD(p.window_to)} tak). Taiyaar rahiye!` : `Aapka predicted samay ${when} chal raha hai, ${fmtD(p.window_to)} tak.`;
  await notify(uid, "window", title, body, predLink(p.id));
}
async function windowReminders(uid: string) {
  const today = istDate(), soon = new Date(Date.parse(today + "T00:00:00Z") + WINDOW_SOON_LAZY * 864e5).toISOString().slice(0, 10);
  const { data: preds } = await admin.from("astro_predictions").select("id,area,window_from,window_to")
    .eq("user_id", uid).is("outcome", null).lte("window_from", soon).gte("window_to", today).limit(20);
  if (!preds?.length) return;
  const { data: sent } = await admin.from("astro_notifications").select("link").eq("user_id", uid).eq("kind", "window")
    .in("link", preds.map((p: any) => predLink(p.id)));
  const have = new Set((sent || []).map((n: any) => n.link));
  for (const p of preds as any[]) if (!have.has(predLink(p.id))) await windowNotify(uid, p);
}

type PredIn = { area: string; window_from: string; window_to: string; text: string; astrologer_id: string | null; session_id?: string | null; source: "first_reading" | "chat" };
const PRED_COLS = "id,area,window_from,window_to,text,astrologer_id,said_at,source,outcome,session_id";
async function savePredictions(uid: string, list: PredIn[]) {
  if (!list.length) return [];
  const { data, error } = await admin.from("astro_predictions").insert(list.map(p => ({ ...p, user_id: uid }))).select(PRED_COLS);
  if (error) { console.error("pred_insert", error); return []; }
  for (const p of data as any[]) {
    await notify(uid, "prediction", "Prediction saved", `${p.area}: ${fmtD(p.window_from)} to ${fmtD(p.window_to)}. We'll remind you before it starts.`, predLink(p.id));
    // "Window opening soon" only when the window really is close; later windows get it lazily from `me` (windowReminders).
    if (daysUntil(p.window_from) <= WINDOW_SOON_SAVE) await windowNotify(uid, p);
  }
  return data as any[];
}

async function getProfile(uid: string) {
  const { data } = await admin.from("astro_profiles").select("*").eq("user_id", uid).single();
  return data as any;
}
function chartFor(p: any) {
  return computeChart(p.dob, p.tob ? String(p.tob).slice(0, 5) : null, p.place || "");
}

// This session's messages (oldest first) with meta: the offline generator reads which templates and areas were used.
async function sessionTurns(uid: string, sessionId: string): Promise<Turn[]> {
  const { data } = await admin.from("astro_messages").select("role,content,meta").eq("session_id", sessionId).eq("user_id", uid).neq("role", "system").order("id").limit(60);
  return (data || []) as Turn[];
}

// One cliffhanger message per trial when <= 15 s are left (inserted on tick or send). Area-specific and varied; it points at
// the month the area's (fixed) window ends, so the payoff after the trial and the saved prediction tell the same story.
async function maybeCliffhanger(uid: string, st: any) {
  if (!st || st.error || st.mode !== "trial" || st.status !== "active" || st.cliffhanger_sent || st.trial_left > 15) return st;
  const { data: claimed } = await admin.from("astro_sessions").update({ cliffhanger_sent: true })
    .eq("id", st.session_id).eq("user_id", uid).eq("cliffhanger_sent", false).select("id");
  if (!claimed?.length) return { ...st, cliffhanger_sent: true };
  const [p, turns, fixed, { data: a }] = await Promise.all([
    getProfile(uid), sessionTurns(uid, st.session_id), fixedWindows(uid),
    admin.from("astro_astrologers").select("id,first_name").eq("id", st.astrologer_id).maybeSingle(),
  ]);
  const lastQ = [...turns].reverse().find(m => m.role === "user");
  let area = lastQ ? convArea(lastQ.content, turns) : "General";
  if (area === "General") area = areaOf((p?.interests || [])[0] || "");
  const win = fixed.get(area) || freshWindow(p?.user_id || uid, area);
  const text = cliffhangerText(area, a || { id: st.astrologer_id }, p, win, seedOf(String(st.session_id)));
  await admin.from("astro_messages").insert({ session_id: st.session_id, user_id: uid, astrologer_id: st.astrologer_id, role: "assistant", content: text, meta: { cliffhanger: true, area } });
  return { ...st, cliffhanger_sent: true };
}

// After the trial: the first time the user chooses to continue, the astrologer delivers what the cliffhanger promised.
async function maybeCliffhangerPayoff(uid: string, st: any) {
  if (!st || st.error || st.status !== "active" || st.mode === "trial") return;
  const turns = await sessionTurns(uid, st.session_id);
  const cliff = turns.find(m => m.meta?.cliffhanger);
  if (!cliff || turns.some(m => m.meta?.followup)) return;
  const [p, fixed, { data: a }] = await Promise.all([
    getProfile(uid), fixedWindows(uid), admin.from("astro_astrologers").select("*").eq("id", st.astrologer_id).maybeSingle(),
  ]);
  const area = (cliff.meta?.area as string) || "General";
  const win = fixed.get(area) || freshWindow(p?.user_id || uid, area);
  let { text, meta } = payoffText(area, a || { id: st.astrologer_id }, p, win, turns) as { text: string; meta: any };
  if (ai && a) {
    try {
      const msgs = turns.filter(m => !m.meta?.greeting).map(m => ({ role: (m.role === "user" ? "user" : "assistant") as "user" | "assistant", content: m.content }));
      while (msgs.length && msgs[0].role !== "user") msgs.shift();
      msgs.push({ role: "user", content: "(Maine chat continue kiya hai. Jo aap trial ke aakhir mein bata rahe the, woh ab poora bataiye.)" });
      const merged: typeof msgs = [];
      for (const m of msgs) { if (merged.length && merged[merged.length - 1].role === m.role) merged[merged.length - 1].content += "\n" + m.content; else merged.push({ ...m }); }
      text = await claude(persona(a, p, "", fixed), merged, 600);
      meta = { area, followup: true, model: MODEL };
    } catch (e) { console.error("payoff_ai", e); }
  }
  await admin.from("astro_messages").insert({ session_id: st.session_id, user_id: uid, astrologer_id: st.astrologer_id, role: "assistant", content: text, meta: { ...meta, offline: !meta.model } });
}

// Specialty families: astrologers in the same family are the closest substitutes (Vedic for Vedic, tarot for tarot...).
const ASTRO_FAMILY: Record<string, string> = { jyotish: "vedic", vishnu: "vedic", aarohi: "heart", neha: "heart", komal: "work", meera: "work", rhea: "tarot" };
async function busyAlternatives(target: string) {
  const { data: all } = await admin.from("astro_astrologers").select("id,areas,busy,sort,spec,short").eq("active", true).order("sort");
  const t = (all || []).find((a: any) => a.id === target) as any;
  const tAreas = new Set<string>(t?.areas || []);
  const fam = (a: any) => ASTRO_FAMILY[a.id] || (/tarot/i.test(`${a.spec} ${a.short}`) ? "tarot" : /vedic|kundli|dosh/i.test(`${a.spec} ${a.short}`) ? "vedic" : a.id);
  const tf = t ? fam(t) : "";
  return (all || []).filter((a: any) => a.id !== target && !a.busy)
    .map((a: any) => {
      const f = fam(a);
      let score = (a.areas || []).filter((x: string) => tAreas.has(x)).length * 2 + (f === tf ? 5 : 0);
      if ((f === "tarot") !== (tf === "tarot")) score -= 3; // tarot is a different practice from chart reading
      return { id: a.id, score, sort: a.sort };
    })
    .sort((a, b) => b.score - a.score || a.sort - b.sort).slice(0, 3).map(a => a.id);
}

// Demo support desk: Payment tickets get an automatic reply a few seconds after creation.
async function autoResolveTickets(uid: string) {
  const { data: open } = await admin.from("astro_tickets").select("*").eq("user_id", uid).eq("status", "open")
    .ilike("type", "payment%").lt("created_at", new Date(Date.now() - 5000).toISOString());
  for (const t of (open || []) as any[]) {
    let reply = "Humne aapka payment check kiya. Aapke wallet aur transactions sahi hain. Agar bank se paisa kata hai aur wallet mein nahi aaya, toh woh 5 se 7 working days mein apne aap wapas aa jayega.";
    if (t.tx_id) {
      const { data: tx } = await admin.from("astro_transactions").select("*").eq("id", t.tx_id).eq("user_id", uid).maybeSingle();
      if (tx?.direction === "failed") reply = `Humne check kiya: ₹${tx.amount} wala yeh payment fail hua tha aur Astro ne koi paisa nahi liya. Agar bank ne paisa kaata dikh raha hai, toh woh 5 se 7 working days mein apne aap wapas aa jayega.`;
      else if (tx?.direction === "credit") reply = `Humne check kiya: ₹${tx.amount} aapke wallet mein credit ho chuka hai (us waqt balance ₹${tx.balance_after}). Koi paisa atka hua nahi hai.`;
      else if (tx) reply = `Humne check kiya: "${tx.label}" ke liye ₹${tx.amount} sahi tarah se record hua hai. Agar aapko lagta hai yeh galat hai, toh reply mein detail bhejiye.`;
    }
    const { data: upd } = await admin.from("astro_tickets").update({ status: "resolved", reply, resolved_at: new Date().toISOString() })
      .eq("id", t.id).eq("status", "open").select("id");
    if (upd?.length) await notify(uid, "ticket", "Support ticket resolved", reply.slice(0, 140), "#/help");
  }
}

// Fields accepted by settings.save (and profile.save). Returns only keys that were sent and valid.
const LANGS = ["hinglish", "hindi", "english"];
function parseSettings(body: any, current: any) {
  const row: Record<string, unknown> = {};
  if ("fast_timers" in body) row.fast_timers = !!body.fast_timers;
  if ("language" in body) { if (!LANGS.includes(body.language)) fail(400, "invalid_language"); row.language = body.language; }
  if ("reply_language" in body) { if (!LANGS.includes(body.reply_language)) fail(400, "invalid_language"); row.reply_language = body.reply_language; }
  if ("chart_style" in body) { if (!["north", "south"].includes(body.chart_style)) fail(400, "invalid_chart_style"); row.chart_style = body.chart_style; }
  if ("notif" in body) {
    if (!body.notif || typeof body.notif !== "object") fail(400, "invalid_notif");
    const cur = current?.notif || {}, n: Record<string, boolean> = {};
    for (const k of ["astro", "horoscope", "offers", "whatsapp"]) n[k] = k in body.notif ? !!body.notif[k] : (k in cur ? !!cur[k] : k !== "whatsapp");
    row.notif = n;
  }
  if ("notif_ask" in body) {
    const a = body.notif_ask || {};
    const last = a.last == null ? null : String(a.last).slice(0, 40);
    row.notif_ask = { count: Math.max(0, Math.min(10, Math.floor(Number(a.count) || 0))), last };
  }
  return row;
}

// ---------------- handlers ----------------
type Ctx = { req: Request; body: any };
const H: Record<string, (c: Ctx) => Promise<unknown>> = {};

H["config"] = async () => ({
  min_version: MIN_VERSION, latest_version: LATEST_VERSION, maintenance: MAINTENANCE,
  trial_seconds: 120, rate: RATE, tarot: TAROT_PRICE, pass: PASS_PRICE, packs: PACKS,
  custom_min: CUSTOM_MIN, custom_max: CUSTOM_MAX, first_recharge_bonus: FIRST_BONUS,
});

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

// Account deleted more than 7 days ago and signing in again: wipe personal data, forfeit wallet, start fresh.
async function purgeAccount(uid: string) {
  const { data: w } = await admin.from("astro_wallets").select("balance").eq("user_id", uid).single();
  await admin.from("astro_sessions").delete().eq("user_id", uid); // cascades messages
  await Promise.all([
    admin.from("astro_predictions").delete().eq("user_id", uid),
    admin.from("astro_notifications").delete().eq("user_id", uid),
    admin.from("astro_tarot").delete().eq("user_id", uid),
    admin.from("astro_notify_requests").delete().eq("user_id", uid),
  ]);
  // trial_used / free_tarot_used stay as they are so the free trial cannot be farmed by deleting.
  await admin.from("astro_wallets").update({ balance: 0, pass_until: null, pass_minutes: 0, pass_tarot: 0, updated_at: new Date().toISOString() }).eq("user_id", uid);
  if (w && w.balance > 0) await admin.from("astro_transactions").insert({ user_id: uid, direction: "debit", amount: w.balance, kind: "forfeit", label: "Wallet balance forfeited (account deleted)", balance_after: 0 });
  await admin.from("astro_profiles").update({ name: null, gender: null, dob: null, tob: null, tob_unknown: false, place: null, lat: null, lon: null, interests: [], chart: null, first_reading: null, favs: [], last_horoscope_notif: null, deleted_at: null, updated_at: new Date().toISOString() }).eq("user_id", uid);
}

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
  let isNew = false, restored = false;
  const { data: prof } = await admin.from("astro_profiles").select("user_id,deleted_at").eq("phone", phone).maybeSingle();
  let uid = prof?.user_id as string | undefined;
  if (uid) {
    const { error } = await admin.auth.admin.updateUserById(uid, { password });
    if (error) fail(500, "auth_error", { detail: error.message });
    if (prof!.deleted_at) {
      if (Date.now() - new Date(prof!.deleted_at).getTime() < 7 * 864e5) {
        await admin.from("astro_profiles").update({ deleted_at: null }).eq("user_id", uid);
        restored = true;
        await notify(uid, "welcome", "Welcome back!", "Aapka account restore ho gaya hai. Wallet, chats aur predictions sab wahi hain.", "#/home");
      } else {
        await purgeAccount(uid);
        isNew = true;
        await notify(uid, "welcome", "Astro mein swagat hai!", "Pehli chat ka free trial aapka intezaar kar raha hai.", "#/home");
      }
    }
  } else {
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { phone: "+91" + phone, app: "zo-astro" } });
    if (error) fail(500, "auth_error", { detail: error.message });
    uid = data.user!.id; isNew = true;
    await admin.from("astro_profiles").insert({ user_id: uid, phone });
    await admin.from("astro_wallets").insert({ user_id: uid });
    await notify(uid, "welcome", "Astro mein swagat hai!", "Apni kundli banaiye aur pehli chat ka free trial lijiye.", "#/home");
  }
  const anon = createClient(SB_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: s, error: se } = await anon.auth.signInWithPassword({ email, password });
  if (se || !s.session) fail(500, "auth_error", { detail: se?.message });
  return { session: s.session, is_new: isNew, restored };
};

H["me"] = async ({ req }) => {
  const uid = await requireUser(req);
  const [{ data: profile0 }, { data: wallet }, { data: live }, { data: busyRows }, { count: paidRecharges }] = await Promise.all([
    admin.from("astro_profiles").select("*").eq("user_id", uid).single(),
    admin.from("astro_wallets").select("*").eq("user_id", uid).single(),
    admin.from("astro_sessions").select("id").eq("user_id", uid).neq("status", "ended").order("started_at", { ascending: false }).limit(1),
    admin.from("astro_astrologers").select("id,areas,busy,sort").eq("active", true).order("sort"),
    admin.from("astro_payments").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("purpose", "recharge").eq("status", "paid"),
  ]);
  let profile: any = profile0;
  // Backfill charts made before planets/dosh existed.
  if (profile?.dob && profile.place && (!profile.chart || !profile.chart.planets)) {
    const chart = chartFor(profile);
    const { data } = await admin.from("astro_profiles").update({ chart }).eq("user_id", uid).select().single();
    if (data) profile = data;
  }
  // Daily horoscope notification: one per IST day, on the first `me` call.
  const today = istDate();
  if (profile?.chart && profile.last_horoscope_notif !== today && profile.notif?.horoscope !== false) {
    const { data: claimed } = await admin.from("astro_profiles").update({ last_horoscope_notif: today })
      .eq("user_id", uid).or(`last_horoscope_notif.is.null,last_horoscope_notif.neq.${today}`).select("last_horoscope_notif");
    if (claimed?.length) {
      profile.last_horoscope_notif = today;
      await notify(uid, "horoscope", `Aaj ka rashifal: ${profile.chart.rashi}`, `${fmtD(today)} ke liye aapka ${profile.chart.rashi} rashifal taiyaar hai. Love, career aur paise ka haal dekhiye.`, "#/horoscope");
    }
  }
  // Notify-me requests whose astrologer is free again.
  const astroRows = (busyRows || []) as any[];
  const busy = astroRows.filter(r => r.busy).map(r => r.id);
  const suggested = matchAstrologer(astroRows, profile?.interests || []);
  const { data: waits } = await admin.from("astro_notify_requests").select("astrologer_id").eq("user_id", uid).is("notified_at", null);
  const notifyWaiting: string[] = [];
  for (const w of (waits || []) as any[]) {
    if (busy.includes(w.astrologer_id)) { notifyWaiting.push(w.astrologer_id); continue; }
    const { data: upd } = await admin.from("astro_notify_requests").update({ notified_at: new Date().toISOString() })
      .eq("user_id", uid).eq("astrologer_id", w.astrologer_id).is("notified_at", null).select("astrologer_id");
    if (upd?.length) {
      const { data: a } = await admin.from("astro_astrologers").select("first_name").eq("id", w.astrologer_id).single();
      await notify(uid, "astro_free", `${a?.first_name || "Astrologer"} ab free hain`, "Aap jinka intezaar kar rahe the, woh ab chat ke liye available hain.", `#/astro/${w.astrologer_id}`);
    }
  }
  await autoResolveTickets(uid);
  await windowReminders(uid).catch(e => console.error("window_reminders", e));
  let session = null;
  if (live?.[0]) {
    const st = await maybeCliffhanger(uid, await rpc("astro_tick", { p_session: live[0].id, p_user: uid, p_end: false }));
    session = st && !st.error && st.status !== "ended" ? st : null; // an ended (e.g. idle) session is never reported as live
  }
  return {
    profile, wallet, session, ai_live: !!ai, payments: RZP_ID ? "razorpay_test" : "test",
    pricing: { rate: RATE, tarot: TAROT_PRICE, pass: PASS_PRICE, packs: PACKS, custom_min: CUSTOM_MIN, custom_max: CUSTOM_MAX, first_recharge_bonus: FIRST_BONUS },
    unread: await unreadCount(uid), first_recharge_eligible: (paidRecharges || 0) === 0, busy,
    suggested_astrologer_id: suggested?.id || null, notify_waiting: notifyWaiting,
  };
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
  if (new Date(dob) > new Date(Date.now() - 13 * 365.25 * 864e5)) fail(400, "too_young");
  if (!tobUnknown && !tob) fail(400, "tob_required");
  if (!place) fail(400, "place_required");
  const interests = Array.isArray(body.interests) ? body.interests.map((x: unknown) => String(x).slice(0, 40)).slice(0, 8) : [];
  const current = await getProfile(uid);
  const chart = computeChart(dob, tob, place);
  const row = { ...parseSettings(body, current), name, gender, dob, tob, tob_unknown: tobUnknown, place, interests, chart, lat: chart.lat, lon: chart.lon, updated_at: new Date().toISOString() };
  const { data, error } = await admin.from("astro_profiles").update(row).eq("user_id", uid).select().single();
  if (error) fail(500, "db_error", { detail: error.message });
  return { profile: data };
};

H["settings.save"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const current = await getProfile(uid);
  const row = parseSettings(body, current);
  if (!Object.keys(row).length) return { profile: current };
  const { data, error } = await admin.from("astro_profiles").update({ ...row, updated_at: new Date().toISOString() }).eq("user_id", uid).select().single();
  if (error) fail(500, "db_error", { detail: error.message });
  return { profile: data };
};

H["fav.toggle"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const id = String(body.astrologer_id || "");
  const { data: a } = await admin.from("astro_astrologers").select("id").eq("id", id).eq("active", true).maybeSingle();
  if (!a) fail(400, "unknown_astrologer");
  const cur = await getProfile(uid);
  const favs: string[] = cur?.favs || [];
  const next = favs.includes(id) ? favs.filter(x => x !== id) : [...favs, id];
  await admin.from("astro_profiles").update({ favs: next }).eq("user_id", uid);
  return { favs: next };
};

H["chat.clear_history"] = async ({ req }) => {
  const uid = await requireUser(req);
  const { data: ended } = await admin.from("astro_sessions").select("id").eq("user_id", uid).eq("status", "ended");
  const ids = (ended || []).map((s: any) => s.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await admin.from("astro_messages").delete().eq("user_id", uid).in("session_id", ids.slice(i, i + 200));
    if (error) fail(500, "db_error", { detail: error.message });
  }
  return { ok: true };
};

H["account.delete"] = async ({ req }) => {
  const uid = await requireUser(req);
  const { data: live } = await admin.from("astro_sessions").select("id").eq("user_id", uid).neq("status", "ended");
  for (const s of (live || []) as any[]) await rpc("astro_tick", { p_session: s.id, p_user: uid, p_end: true });
  const cur = await getProfile(uid);
  const deletedAt = cur?.deleted_at || new Date().toISOString();
  await admin.from("astro_profiles").update({ deleted_at: deletedAt }).eq("user_id", uid);
  return { ok: true, delete_after: new Date(new Date(deletedAt).getTime() + 7 * 864e5).toISOString() };
};

// ---------- onboarding: first reading ----------
// The first reading is shown as coming from one astrologer: its saved prediction row (source 'first_reading') must carry
// the same astrologer. Chat-sourced rows keep the astrologer who said them.
async function syncFirstReadingAstro(uid: string, area: string | undefined, astroId: string | undefined) {
  if (!area || !astroId) return;
  const { error } = await admin.from("astro_predictions").update({ astrologer_id: astroId }).eq("user_id", uid).eq("source", "first_reading")
    .eq("area", area).or(`astrologer_id.is.null,astrologer_id.neq.${astroId}`);
  if (error) console.error("sync_first_reading", error);
}
H["reading.first"] = async ({ req }) => {
  const uid = await requireUser(req);
  const [p, { data: w }] = await Promise.all([getProfile(uid), admin.from("astro_wallets").select("trial_used").eq("user_id", uid).single()]);
  if (!p?.chart || !p.dob) fail(400, "profile_required");
  const interests: string[] = p.interests || [];
  const trial = { trial_seconds: p.fast_timers ? 30 : 120, trial_used: !!w?.trial_used, matched_for: interests.slice(0, 3), match_area: interests[0] || null };
  const { data: astros } = await admin.from("astro_astrologers").select("id,first_name,areas,busy,sort").eq("active", true).order("sort");
  const list = (astros || []) as any[];
  const match = matchAstrologer(list, interests);
  if (p.first_reading) {
    // Readings stored before the matching fix: re-point them when the stored astrologer is not a specialist for the user's first area.
    const fr = p.first_reading, cur = list.find(a => a.id === fr.astrologer_id);
    if (interests[0] && match && match.id !== fr.astrologer_id && !(cur && coversArea(cur, interests[0]))) {
      const fixedFr = { ...fr, astrologer_id: match.id, cliffhanger: cur ? String(fr.cliffhanger || "").split(cur.first_name).join(match.first_name) : fr.cliffhanger };
      await admin.from("astro_profiles").update({ first_reading: fixedFr }).eq("user_id", uid);
      await admin.from("astro_predictions").update({ astrologer_id: match.id }).eq("user_id", uid).eq("source", "first_reading");
      return { ...fixedFr, ...trial };
    }
    await syncFirstReadingAstro(uid, fr.insight?.area, fr.astrologer_id);
    return { ...fr, ...trial };
  }

  const chart = p.chart.planets ? p.chart : chartFor(p);
  const area = interests.length ? areaOf(interests[0]) : "Career";
  const seed = seedOf(p.dob + (p.name || ""));
  const today = istDate();
  // Same area already predicted (e.g. the user chatted before opening the first reading): reuse that window.
  const prior = (await fixedWindows(uid)).get(area);
  const from = prior?.from || addDays(today, 20 + (seed % 25)), to = prior?.to || addDays(from, 35 + (seed % 21));
  const [house, meaning] = AREA_HOUSE[area] || AREA_HOUSE.General;
  const juS = Math.floor(siderealAt("Ju", Date.now()) / 30), juH = ((juS - chart.lagS + 12) % 12) + 1;
  const reason = `Abhi ${chart.cur} ki mahadasha chal rahi hai, aur Guru (Jupiter) ${RASHI[juS]} mein gochar karte hue aapke ${ordN(juH)} house se ${ordN(house)} house (${meaning}) ko support kar raha hai.`;
  const name = (p.name || "").split(" ")[0] || "Aap";
  let text = `${name}, ${fmtD(from)} se ${fmtD(to)} ke beech ${AREA_LINE[area] || AREA_LINE.General}`;
  const lateMs = Date.parse(to) + (60 + (seed % 60)) * 864e5;
  const satH = ((Math.floor(siderealAt("Sa", lateMs) / 30) - chart.lagS + 12) % 12) + 1;
  let cliffhanger = `Lekin aapki kundli mein ek aur yog bhi hai jo isse bhi bada hai: ${MONTHS[new Date(lateMs).getMonth()]} ${new Date(lateMs).getFullYear()} ke aas paas Shani aapke ${ordN(satH)} house ko activate karega, aur us waqt ek aisa faisla saamne aayega jo agle kai saalon ki disha tay karega. Kya karna hai aur kab, yeh ${match?.first_name || "astrologer"} se chat mein poochiye.`;
  try {
    const raw = await claude(
      `You write the very first personalised astrology insight in the Astro app, in warm Hinglish. Respond with only a JSON object with keys "text" (2 sentences, must mention the exact dates given) and "cliffhanger" (2 sentences teasing a bigger upcoming yog without revealing it, ending by inviting the user to ask ${match?.first_name || "the astrologer"} in chat). No fear, no paid remedies, no markdown.`,
      [{ role: "user", content: `${brief(p, "")}\nArea: ${area}. Window: ${fmtD(from)} to ${fmtD(to)}. Reason: ${reason}` }], 500);
    const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    if (typeof j.text === "string" && j.text.length > 20) text = j.text.slice(0, 600);
    if (typeof j.cliffhanger === "string" && j.cliffhanger.length > 20) cliffhanger = j.cliffhanger.slice(0, 600);
  } catch (e) { if (ai) console.error("first_reading_ai", e); }

  const insight = { area, window_from: from, window_to: to, text, reason };
  const stored = { insight, cliffhanger, astrologer_id: match?.id || "komal" };
  const { data: claimed } = await admin.from("astro_profiles").update({ first_reading: stored }).eq("user_id", uid).is("first_reading", null).select("first_reading");
  if (!claimed?.length) { const again = await getProfile(uid); return { ...(again?.first_reading || stored), ...trial }; }
  // Same area already predicted: no second row. If that row is an earlier first-reading row, it now belongs to the matched
  // astrologer shown on this screen; a chat-sourced row stays with the astrologer who said it in chat.
  if (!prior) await savePredictions(uid, [{ area, window_from: from, window_to: to, text, astrologer_id: stored.astrologer_id, session_id: null, source: "first_reading" }]);
  else await syncFirstReadingAstro(uid, area, stored.astrologer_id);
  return { ...stored, ...trial };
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
  const astroId = String(body.astrologer_id || "");
  const { data: target } = await admin.from("astro_astrologers").select("id,busy").eq("id", astroId).eq("active", true).maybeSingle();
  if (target?.busy) fail(409, "astrologer_busy", { alternatives: await busyAlternatives(astroId) });
  const st = await rpc("astro_start", { p_user: uid, p_astro: astroId, p_fast: !!prof.fast_timers });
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
  const text = String(body.text || "").trim().slice(0, 500);
  if (!text) fail(400, "empty_message");
  const st = await rpc("astro_tick", { p_session: body.session_id, p_user: uid, p_end: false });
  if (st.error) fail(404, st.error);
  if (st.status !== "active") return { state: st, blocked: true };
  await admin.from("astro_messages").insert({ session_id: st.session_id, user_id: uid, astrologer_id: st.astrologer_id, role: "user", content: text });
  const [{ profile, a, hist, preds }, fixed, turns] = await Promise.all([threadContext(uid, st.astrologer_id), fixedWindows(uid), sessionTurns(uid, st.session_id)]);
  // Merge consecutive same-role turns (API requires alternation and a user turn first).
  const msgs: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of hist as any[]) {
    const role = m.role === "user" ? "user" : "assistant";
    if (!msgs.length && role === "assistant") continue;
    if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += "\n" + m.content;
    else msgs.push({ role, content: m.content });
  }
  let reply: string, live = true, why = "", meta: Record<string, unknown> = { model: MODEL, area: convArea(text, turns) };
  try { reply = await claude(persona(a, profile, preds, fixed), msgs, 800); }
  catch (e: any) {
    live = false; why = e?.message || String(e);
    if (ai) console.error("ai_error", why);
    const off = offlineReply(text, a, profile, fixed, turns);
    reply = off.text;
    meta = { offline: true, reason: why.slice(0, 120), area: off.meta.area, tpl: off.meta.tpl };
  }
  await admin.from("astro_messages").insert({ session_id: st.session_id, user_id: uid, astrologer_id: st.astrologer_id, role: "assistant", content: reply, meta });
  const st2 = await maybeCliffhanger(uid, await rpc("astro_tick", { p_session: st.session_id, p_user: uid, p_end: false }));
  return { state: st2, reply, live };
};

H["chat.tick"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const st = await rpc("astro_tick", { p_session: body.session_id, p_user: uid, p_end: false });
  if (st.error) fail(404, st.error);
  return { state: await maybeCliffhanger(uid, st) };
};
H["chat.continue"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const st = await rpc("astro_continue", { p_session: body.session_id, p_user: uid });
  if (st.error) fail(st.error === "need_recharge" ? 402 : 400, st.error, st);
  await maybeCliffhangerPayoff(uid, st).catch(e => console.error("payoff", e));
  return { state: st };
};

// Pull dated predictions out of a session's assistant messages (AI when available, regex otherwise).
async function extractPredictions(uid: string, sessionId: string, astroId: string) {
  const { data: msgs } = await admin.from("astro_messages").select("role,content,meta").eq("session_id", sessionId).eq("user_id", uid).neq("role", "system").order("id");
  const found: PredIn[] = [];
  const seen = new Set<string>();
  const add = (p: PredIn) => { const k = p.area; if (seen.has(k) || found.length >= 3) return; seen.add(k); found.push(p); };
  const assistant = (msgs || []).filter((m: any) => m.role === "assistant" && !m.meta?.greeting && !m.meta?.cliffhanger);
  if (!assistant.length) return found;
  if (ai) {
    try {
      const raw = await claude(
        `Extract concrete dated predictions made by the astrologer in this chat. Respond with only a JSON array (max 3) of objects {"area": one of Marriage, Love, Career, Business, Money, Foreign settlement, Studies, Health, Family, General; "window_from": "YYYY-MM-DD"; "window_to": "YYYY-MM-DD"; "text": the prediction in one short sentence in the astrologer's words}. Return [] if none.`,
        [{ role: "user", content: (msgs || []).map((m: any) => `${m.role === "user" ? "User" : "Astrologer"}: ${m.content}`).join("\n").slice(-8000) }], 600);
      const arr = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
      for (const x of Array.isArray(arr) ? arr : []) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(x?.window_from) || !/^\d{4}-\d{2}-\d{2}$/.test(x?.window_to) || x.window_to < x.window_from) continue;
        add({ area: AREA_HOUSE[x.area] ? x.area : "General", window_from: x.window_from, window_to: x.window_to, text: String(x.text || "").slice(0, 400), astrologer_id: astroId, session_id: sessionId, source: "chat" });
      }
      if (found.length) return found;
    } catch (e) { console.error("pred_ai", e); }
  }
  // Area of each reply: the one the reply was written for (meta.area), else the conversation's area at that point
  // (so a follow-up like "kab tak?" stays on Career instead of becoming General), else keywords in the reply itself.
  const seenTurns: Turn[] = [];
  for (const m of (msgs || []) as any[]) {
    if (m.role === "user") { seenTurns.push(m); continue; }
    if (m.meta?.greeting || m.meta?.cliffhanger) { seenTurns.push(m); continue; }
    const lastUser = [...seenTurns].reverse().find(x => x.role === "user")?.content || "";
    const ctxArea = lastUser ? convArea(lastUser, seenTurns) : "General";
    seenTurns.push(m);
    for (const w of parseWindows(m.content)) {
      const area = AREA_HOUSE[m.meta?.area] && m.meta.area !== "General" ? m.meta.area : ctxArea !== "General" ? ctxArea : areaOf(m.content);
      add({ area, window_from: w.from, window_to: w.to, text: sentenceWith(m.content, w.match).slice(0, 400), astrologer_id: astroId, session_id: sessionId, source: "chat" });
    }
  }
  return found;
}

H["chat.end"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  // End always works: any live state (active, awaiting_consent, locked). A stale or missing session id ends the user's live chat instead.
  let st: any = isUuid(body.session_id) ? await rpc("astro_tick", { p_session: body.session_id, p_user: uid, p_end: true }) : { error: "not_found" };
  if (st.error) {
    const { data: live } = await admin.from("astro_sessions").select("id").eq("user_id", uid).neq("status", "ended").order("started_at", { ascending: false });
    for (const r of (live || []) as any[]) { const e = await rpc("astro_tick", { p_session: r.id, p_user: uid, p_end: true }); if (st.error) st = e; }
  }
  if (st.error) fail(404, st.error);
  let summary: any = { duration_s: 0, free_s: 0, amount: st.amount_billed || 0, predictions: [], next_followup: null };
  try {
    const { data: s } = await admin.from("astro_sessions").select("*").eq("id", st.session_id).eq("user_id", uid).single();
    const ended = s?.ended_at ? new Date(s.ended_at).getTime() : Date.now();
    const duration_s = Math.max(0, Math.round((ended - new Date(s?.started_at || ended).getTime()) / 1000));
    const free_s = Math.min(s?.trial_seconds || 0, duration_s);
    let { data: preds } = await admin.from("astro_predictions").select(PRED_COLS).eq("user_id", uid).eq("session_id", st.session_id).order("window_from");
    if (!preds?.length) {
      // One window per area: an area that already has an upcoming prediction keeps it (shown in the summary), no second window.
      const fixed = await fixedWindows(uid, st.session_id);
      const extracted = await extractPredictions(uid, st.session_id, st.astrologer_id);
      const fresh = extracted.filter(p => !fixed.has(p.area));
      const repeated = extracted.filter(p => fixed.has(p.area)).map(p => p.area);
      const saved = await savePredictions(uid, fresh);
      let old: any[] = [];
      if (repeated.length) {
        const { data } = await admin.from("astro_predictions").select(PRED_COLS).eq("user_id", uid).in("area", repeated).is("outcome", null)
          .gte("window_to", istDate()).order("said_at");
        const seenA = new Set<string>();
        old = ((data || []) as any[]).filter(p => !seenA.has(p.area) && !!seenA.add(p.area));
      }
      preds = [...old, ...saved].sort((x, y) => String(x.window_from).localeCompare(String(y.window_from)));
    }
    const { data: next } = await admin.from("astro_predictions").select("window_from").eq("user_id", uid).is("outcome", null)
      .gte("window_from", istDate()).order("window_from").limit(1);
    summary = { duration_s, free_s, amount: s?.amount_billed ?? st.amount_billed ?? 0, predictions: preds || [], next_followup: next?.[0]?.window_from || null };
  } catch (e) { console.error("chat_end_summary", e); }
  return { state: st, summary };
};

const RATE_TAGS = ["Accurate", "Caring", "Too generic", "Contradicted", "Wrong answer"];
H["chat.rate"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  if (!isUuid(body.session_id)) fail(400, "invalid_id");
  const r = Math.max(1, Math.min(5, Math.round(Number(body.rating)) || 5));
  const tags = Array.isArray(body.tags) ? [...new Set(body.tags.map(String).filter((t: string) => RATE_TAGS.includes(t)))] : [];
  const feedback = body.feedback ? String(body.feedback).trim().slice(0, 500) || null : null;
  const { data, error } = await admin.from("astro_sessions").update({ rating: r, rating_tags: tags, feedback }).eq("id", body.session_id).eq("user_id", uid).select("id");
  if (error) fail(500, "db_error", { detail: error.message });
  if (!data?.length) fail(404, "not_found");
  return { ok: true };
};

const TICKET_COLS = "id,type,description,status,created_at,reply,tx_id,message_id,resolved_at";
H["chat.report"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const mid = Number(body.message_id);
  if (!Number.isInteger(mid)) fail(400, "invalid_message");
  const { data: m } = await admin.from("astro_messages").select("id,content,astrologer_id,role").eq("id", mid).eq("user_id", uid).maybeSingle();
  if (!m || m.role !== "assistant") fail(404, "not_found");
  const reason = String(body.reason || "").trim().slice(0, 300) || "Not specified";
  const description = `Reported message from ${m!.astrologer_id}: "${String(m!.content).slice(0, 400)}"\nReason: ${reason}`;
  const { data: ticket, error } = await admin.from("astro_tickets").insert({ user_id: uid, type: "Report message", description, message_id: mid }).select(TICKET_COLS).single();
  if (error) fail(500, "db_error", { detail: error.message });
  return { ticket };
};

H["notify.busy"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const id = String(body.astrologer_id || "");
  const { data: a } = await admin.from("astro_astrologers").select("id").eq("id", id).eq("active", true).maybeSingle();
  if (!a) fail(400, "unknown_astrologer");
  const { error } = await admin.from("astro_notify_requests").upsert({ user_id: uid, astrologer_id: id, created_at: new Date().toISOString(), notified_at: null });
  if (error) fail(500, "db_error", { detail: error.message });
  return { ok: true };
};

// ---------- predictions ----------
H["predictions.list"] = async ({ req }) => {
  const uid = await requireUser(req);
  const { data } = await admin.from("astro_predictions").select(PRED_COLS).eq("user_id", uid).order("window_from").limit(200);
  return { predictions: data || [] };
};
H["predictions.mark"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  if (!isUuid(body.id)) fail(400, "invalid_id");
  const outcome = body.outcome == null ? null : String(body.outcome);
  if (outcome !== null && !["happened", "not_happened"].includes(outcome)) fail(400, "invalid_outcome");
  const { data } = await admin.from("astro_predictions").update({ outcome }).eq("id", body.id).eq("user_id", uid).select(PRED_COLS);
  if (!data?.length) fail(404, "not_found");
  return { prediction: data![0] };
};

// ---------- notifications ----------
H["notif.list"] = async ({ req }) => {
  const uid = await requireUser(req);
  await autoResolveTickets(uid);
  const { data } = await admin.from("astro_notifications").select("id,kind,title,body,link,created_at,read").eq("user_id", uid)
    .gte("created_at", new Date(Date.now() - 30 * 864e5).toISOString()).order("created_at", { ascending: false }).limit(100);
  return { items: data || [] };
};
H["notif.read"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  let q = admin.from("astro_notifications").update({ read: true }).eq("user_id", uid).eq("read", false);
  if (body.id != null) { if (!isUuid(body.id)) fail(400, "invalid_id"); q = q.eq("id", body.id); }
  const { error } = await q;
  if (error) fail(500, "db_error", { detail: error.message });
  return { unread: await unreadCount(uid) };
};

// ---------- payments ----------
H["pay.create"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const purpose = body.purpose === "pass" ? "pass" : "recharge";
  const amount = purpose === "pass" ? PASS_PRICE : Number(body.amount);
  if (purpose === "recharge" && !(Number.isInteger(amount) && (PACKS.includes(amount) || (amount >= CUSTOM_MIN && amount <= CUSTOM_MAX))))
    fail(400, "invalid_amount", { min: CUSTOM_MIN, max: CUSTOM_MAX });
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
  let ok = false, reason: string | null = null, providerPayment: string | null = null, cancelled = false;
  if (p.provider === "test") {
    if (body.outcome === "pending") {
      // Demo of S27: bank has not confirmed yet. pay.status settles it as success after ~8 s.
      await admin.from("astro_payments").update({ status: "pending", pending_at: new Date().toISOString() }).eq("id", p.id).eq("status", "created");
      const { data: w } = await admin.from("astro_wallets").select("balance").eq("user_id", uid).single();
      const { data: cur } = await admin.from("astro_payments").select("status").eq("id", p.id).single();
      return { status: cur?.status || "pending", payment_id: p.id, balance: w?.balance ?? 0, bonus: 0, txn_id: null };
    }
    ok = body.outcome === "success";
    reason = ok ? null : String(body.reason || (body.outcome === "cancelled" ? "Checkout closed" : "Bank declined (test)")).slice(0, 80);
    providerPayment = ok ? "test_" + randHex(6) : null;
  } else if (body.razorpay_payment_id && body.razorpay_signature) {
    const expect = await hmacHex(RZP_SECRET, `${p.provider_order_id}|${body.razorpay_payment_id}`);
    ok = expect === body.razorpay_signature;
    reason = ok ? null : "signature_mismatch";
    providerPayment = body.razorpay_payment_id;
  } else {
    reason = String(body.reason || "Payment cancelled").slice(0, 80);
    cancelled = true; // checkout dismissed before any payment was made
  }
  // The user closing the checkout is a cancellation, not a failed payment.
  if (!ok && (body.outcome === "cancelled" || /checkout closed|cancel|dismiss/i.test(reason || ""))) cancelled = true;
  return await settlePayment({ p_payment: p.id, p_user: uid, p_ok: ok, p_reason: reason, p_provider_payment: providerPayment }, cancelled);
};

// astro_settle_payment with the p_cancelled flag (migration 20261202d). Falls back to the old 5-argument call if that migration is not applied yet.
async function settlePayment(args: Record<string, unknown>, cancelled: boolean) {
  if (!cancelled) return await rpc("astro_settle_payment", args);
  const { data, error } = await admin.rpc("astro_settle_payment", { ...args, p_cancelled: true });
  if (!error) return data as any;
  console.error("settle_cancelled", error.message);
  return await rpc("astro_settle_payment", args);
}

H["pay.status"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  if (!isUuid(body.payment_id)) fail(400, "invalid_id");
  const { data: p } = await admin.from("astro_payments").select("*").eq("id", body.payment_id).eq("user_id", uid).maybeSingle();
  if (!p) fail(404, "not_found");
  if (p.status === "pending" && p.provider === "test" && Date.now() - new Date(p.pending_at || p.created_at).getTime() >= 8000) {
    return { payment_id: p.id, ...(await rpc("astro_settle_payment", { p_payment: p.id, p_user: uid, p_ok: true, p_reason: null, p_provider_payment: "test_" + randHex(6) })) };
  }
  if (p.status === "paid" || p.status === "failed" || p.status === "cancelled") {
    return { payment_id: p.id, ...(await rpc("astro_settle_payment", { p_payment: p.id, p_user: uid, p_ok: false, p_reason: null, p_provider_payment: null })) };
  }
  return { payment_id: p.id, status: p.status };
};

H["wallet.tx"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  if (!isUuid(body.id)) fail(400, "invalid_id");
  const { data: tx } = await admin.from("astro_transactions").select("*").eq("id", body.id).eq("user_id", uid).maybeSingle();
  if (!tx) fail(404, "not_found");
  let payment = null;
  if (tx.ref_id && ["recharge", "pass", "bonus"].includes(tx.kind)) {
    const { data } = await admin.from("astro_payments").select("id,purpose,amount,status,provider,provider_order_id,provider_payment_id,failure_reason,bonus,created_at,settled_at").eq("id", tx.ref_id).eq("user_id", uid).maybeSingle();
    payment = data;
  }
  return { tx, payment };
};

// ---------- support ----------
H["ticket.create"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const type = String(body.type || "Other").trim().slice(0, 40) || "Other";
  const description = String(body.description || "").trim().slice(0, 1000);
  if (!description) fail(400, "description_required");
  let tx_id: string | null = null, message_id: number | null = null;
  if (body.tx_id) {
    if (!isUuid(body.tx_id)) fail(400, "invalid_tx");
    const { data } = await admin.from("astro_transactions").select("id").eq("id", body.tx_id).eq("user_id", uid).maybeSingle();
    if (!data) fail(400, "invalid_tx");
    tx_id = body.tx_id;
  }
  if (body.message_id != null && body.message_id !== "") {
    const mid = Number(body.message_id);
    const { data } = Number.isInteger(mid) ? await admin.from("astro_messages").select("id").eq("id", mid).eq("user_id", uid).maybeSingle() : { data: null };
    if (!data) fail(400, "invalid_message");
    message_id = mid;
  }
  const { data: ticket, error } = await admin.from("astro_tickets").insert({ user_id: uid, type, description, tx_id, message_id }).select(TICKET_COLS).single();
  if (error) fail(500, "db_error", { detail: error.message });
  return { ticket };
};
H["ticket.list"] = async ({ req }) => {
  const uid = await requireUser(req);
  await autoResolveTickets(uid);
  const { data } = await admin.from("astro_tickets").select(TICKET_COLS).eq("user_id", uid).order("created_at", { ascending: false }).limit(50);
  return { tickets: data || [] };
};

// ---------- tarot ----------
const MAJOR = ["The Fool", "The Magician", "The High Priestess", "The Empress", "The Emperor", "The Hierophant", "The Lovers", "The Chariot", "Strength", "The Hermit", "Wheel of Fortune", "Justice", "The Hanged Man", "Death", "Temperance", "The Devil", "The Tower", "The Star", "The Moon", "The Sun", "Judgement", "The World"];
const SUITS = ["Wands", "Cups", "Swords", "Pentacles"], RANKS = ["Ace", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Page", "Knight", "Queen", "King"];
const DECK = [...MAJOR, ...SUITS.flatMap(s => RANKS.map(r => `${r} of ${s}`))];
// Offline tarot: card meaning (major arcana table, or suit theme + rank) combined with the topic and the card's position.
const MAJOR_MEAN: Record<string, [string, string]> = { // [upright, reversed]
  "The Fool": ["ek nayi shuruaat aur bina dar ke pehla kadam", "jaldbaazi; bina soche chhalaang mat lagao"],
  "The Magician": ["aapke haath mein saare tools hain, ab action ka samay", "talent hai par focus bikhar raha hai"],
  "The High Priestess": ["andar ki awaaz aur intuition, jo dikh raha hai usse zyada chhupa hai", "apni intuition ko ignore kar rahe ho"],
  "The Empress": ["growth, care aur cheezon ka phalna-phoolna", "khud ko neglect kar rahe ho, pehle apna khayal"],
  "The Emperor": ["structure, discipline aur mazboot faisle", "zidd ya control ki ladai"],
  "The Hierophant": ["parampara, mentor ki salah aur sahi raasta", "purane niyam todne ka mann"],
  "The Lovers": ["dil se juda ek important choice aur gehra rishta", "dil aur dimaag mein takraav"],
  "The Chariot": ["determination se jeet, aage badhne ki speed", "disha ka confusion, pehle ek target chuno"],
  "Strength": ["andar ki himmat aur pyaar se sambhaalna", "self-doubt, apni taakat bhool rahe ho"],
  "The Hermit": ["thoda ruk kar khud se jawab dhoondhna", "zaroorat se zyada akelapan"],
  "Wheel of Fortune": ["kismat ka pahiya ghoom raha hai, badlav aapke paksh mein", "abhi ka ulta daur temporary hai"],
  "Justice": ["sach, balance aur sahi faisla", "kisi baat mein imbalance ya adhoori sachai"],
  "The Hanged Man": ["ruk kar nazariya badalna, intezaar mein bhi seekh", "atke hue ho, chhodna seekho"],
  "Death": ["ek chapter ka khatam hona taaki naya shuru ho", "badlav se ladna band karo"],
  "Temperance": ["dheeraj aur santulan, cheezein dheere dheere judengi", "extremes se bacho"],
  "The Devil": ["kisi aadat, dar ya rishte ki pakad", "us bandhan se nikalne ki shuruaat"],
  "The Tower": ["achanak badlav jo jhooti neev hata deta hai", "badlav ko taalne se dabaav badhega"],
  "The Star": ["umeed, healing aur naya bharosa", "umeed kam ho rahi hai, par roshni bujhi nahi"],
  "The Moon": ["confusion aur dar, sab kuch saaf nahi dikh raha", "dhund chhat rahi hai, sach saamne aayega"],
  "The Sun": ["khushi, safalta aur saaf jawab: haan", "khushi thodi der se, par aayegi"],
  "Judgement": ["ek wake-up call, purani baat ka hisaab aur naya mauka", "khud ko maaf karna seekho"],
  "The World": ["ek cycle poori hona, manzil paas", "aakhri kadam baaki hai, adhoora mat chhodo"],
};
const SUIT_THEME: Record<string, [string, string]> = { // [theme, what it tells about life areas]
  Wands: ["josh, career aur energy", "kaam, naye projects aur aage badhne ki aag"],
  Cups: ["pyaar aur emotions", "rishte, dil ki baatein aur feelings"],
  Swords: ["conflict, soch aur faisle", "mushkil baatcheet, tension aur clear sochna"],
  Pentacles: ["paisa, kaam aur stability", "income, job security aur practical cheezein"],
};
const RANK_MEAN: Record<string, [string, string]> = { // [upright, reversed]
  Ace: ["ek bilkul nayi shuruaat", "shuruaat mein deri"], Two: ["do raaston ke beech chunaav ya partnership", "faisla taal rahe ho"],
  Three: ["growth aur logon ka saath", "team ya teesre insaan se uljhan"], Four: ["thehraav aur stability", "jagah par atak jaana"],
  Five: ["takraav ya nuksaan ka chhota daur", "jhagda khatam hone ki taraf"], Six: ["sudhaar, madad aur aage badhna", "purani baat mein atke ho"],
  Seven: ["chunauti, apni jagah par tike rehna", "thakaan, strategy badlo"], Eight: ["tezi se movement aur mehnat", "speed ruki hui hai"],
  Nine: ["manzil ke bilkul paas", "aakhri hurdle ki chinta"], Ten: ["ek cycle ka climax, bojh ya poornata", "bojh halka karne ka samay"],
  Page: ["naya message, seekhne ka mauka", "adhoori ya galat khabar"], Knight: ["tez action aur pehal", "jaldbaazi ya bechaini"],
  Queen: ["samajhdaari aur care se sambhaalna", "emotions par control kam"], King: ["maturity, control aur leadership", "zid ya control ka galat istemaal"],
};
const TOPIC_FOCUS: Record<string, string> = {
  Love: "aapke rishte", Marriage: "shaadi ki baat", Career: "aapke career", Money: "paise ke maamle", Business: "aapke business",
  Family: "ghar-parivaar", Health: "aapki energy aur mann", Studies: "padhai", "Foreign settlement": "videsh ke plan", General: "aapki life",
};
// Which suit speaks most to a life area (used to pick the card a follow-up question is about).
const AREA_SUIT: Record<string, string> = { Love: "Cups", Marriage: "Cups", Family: "Cups", Career: "Wands", Studies: "Wands", "Foreign settlement": "Wands", Money: "Pentacles", Business: "Pentacles", Health: "Wands" };
const topicArea = (topic: string, question = "") => { const q = areaOf(question); if (q !== "General") return q; return AREA_HOUSE[topic] ? topic : areaOf(topic); };
function cardMeaning(c: any) {
  const m = MAJOR_MEAN[c.name];
  if (m) return c.reversed ? m[1] : m[0];
  const [rank, , suit] = String(c.name).split(" ");
  const r = RANK_MEAN[rank] || ["badlav", "rukawat"], th = SUIT_THEME[suit] || ["badlav", "life"];
  return `${c.reversed ? r[1] : r[0]}, ${th[0]} ke maamle mein`;
}
const cardSuit = (name: string) => SUITS.find(x => name.endsWith(x)) || "";
function offlineTarotReading(cards: any[], topic: string, question: string, name: string) {
  const area = topicArea(topic, question), focus = TOPIC_FOCUS[area] || TOPIC_FOCUS.General;
  const lead: Record<string, string> = { Past: `Past mein ${focus} par`, Present: `Abhi ${focus} mein`, Future: `Aage chal kar ${focus} mein` };
  const tail = (c: any) => {
    const suit = cardSuit(c.name);
    if (!suit) return c.position === "Future" ? "Yeh major card hai, matlab yeh badlav bada aur tikne wala hoga." : "Yeh major card hai, isliye is baat ko halke mein mat lo.";
    if (AREA_SUIT[area] === suit) return `${suit} seedha ${focus} se juda suit hai, isliye yeh card aapke sawaal ka sabse direct jawab hai.`;
    return `${suit} yahan ${SUIT_THEME[suit][1]} ki taraf ishaara kar raha hai, jo ${focus} ko bhi chhoo raha hai.`;
  };
  const paras = cards.map(c => `${c.name}${c.reversed ? " (ulta)" : ""}, ${c.position}: ${lead[c.position] || "Is position par"} yeh card kehta hai: ${cardMeaning(c)}. ${tail(c)}`);
  const fut = cards.find(c => c.position === "Future") || cards[cards.length - 1];
  const advice: Record<string, string> = {
    Love: "dil ki baat seedhe aur pyaar se kaho, andaaze mat lagao.", Marriage: "family se khul kar baat karo, jaldbaazi mein haan ya na mat bolo.",
    Career: "agla professional kadam plan ke saath uthao, mauka aaye toh haan kehna.", Money: "kharch aur bachat ka hisaab saaf rakho, bade nivesh se pehle expert se poocho.",
    Business: "ek clear plan aur sahi partner ke saath aage badho.", Family: "chhoti baaton ko dil par mat lo, pehla kadam aap uthao.",
    Health: "routine aur neend theek rakho, kuch bhi serious lage toh doctor se milo.", Studies: "roz thoda padho, consistency hi jeet hai.",
    "Foreign settlement": "documents aur plan pehle se taiyar rakho.", General: "jo kaam taal rahe ho, use ab shuru karo.",
  };
  const q = question ? ` "${question.slice(0, 80)}" ke liye` : "";
  return paras.join("\n\n") + `\n\n${name ? name + ", " : ""}${q ? q.trim() + " " : ""}cards ka saar: ${fut ? `${fut.name} ${fut.reversed ? "ulta hai, toh thoda dheeraj" : "seedha hai, toh energy aapke saath hai"}` : "samay aapke saath hai"}. Meri salah: ${advice[area] || advice.General}`;
}
function offlineTarotFollowup(cards: any[], topic: string, text: string, name: string) {
  const area = areaOf(text) !== "General" ? areaOf(text) : topicArea(topic);
  const focus = TOPIC_FOCUS[area] || TOPIC_FOCUS.General;
  const want = /kab|when|samay|time/i.test(text) ? "Future" : /kyun|why|pehle|past/i.test(text) ? "Past" : "";
  const c = cards.find(x => AREA_SUIT[area] && cardSuit(x.name) === AREA_SUIT[area])
    || (want && cards.find(x => x.position === want))
    || cards.find(x => !cardSuit(x.name))
    || cards[seedOf(text) % Math.max(1, cards.length)] || { name: "The Star", position: "Future", reversed: false };
  const timing = /kab|when|samay|time/i.test(text)
    ? (c.position === "Future" ? (c.reversed ? " Timing ke hisaab se thoda intezaar hai, jaldbaazi mat karo." : " Timing ke hisaab se yeh jaldi khulne wali baat hai, agle kuch hafton mein ishaara milega.") : " Timing ke liye Future card dekho: woh keh raha hai ki pehle abhi wali baat sulajhni hai.")
    : "";
  return `${name ? name + ", " : ""}${focus} ke is sawaal par ${c.name}${c.reversed ? " (ulta)" : ""} jo ${c.position} position mein hai, sabse zyada bol raha hai: ${cardMeaning(c)}.${timing} ${c.reversed ? "Ulta card kehta hai pehle andar ki uljhan suljhao, phir kadam uthao." : "Seedha card kehta hai energy aapke saath hai, pehla kadam aap uthao."}`;
}

H["tarot.draw"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const topic = String(body.topic || "General").slice(0, 30);
  const question = String(body.question || "").trim().slice(0, 300);
  const picks = Array.isArray(body.picks) ? [...new Set(body.picks.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 5))].slice(0, 3) as number[] : [];
  if (Array.isArray(body.picks) && picks.length !== 3) fail(400, "invalid_picks");
  const can = await rpc("astro_tarot_charge", { p_user: uid, p_price: TAROT_PRICE, p_commit: false });
  if (!can.ok) fail(402, "need_recharge", can);
  const pick = new Set<number>();
  while (pick.size < 3) pick.add(crypto.getRandomValues(new Uint32Array(1))[0] % DECK.length);
  const pos = ["Past", "Present", "Future"];
  const cards = [...pick].map((i, k) => ({ name: DECK[i], position: pos[k], reversed: crypto.getRandomValues(new Uint8Array(1))[0] < 64, ...(picks.length ? { pick: picks[k] } : {}) }));
  const { data: profile } = await admin.from("astro_profiles").select("name").eq("user_id", uid).single();
  let reading: string;
  let live = true;
  try {
    reading = await claude(
      `You are Tarot Rhea, a casual, friendly young tarot reader in the Astro app who talks like a close friend in Hinglish. Give a 3-card Past/Present/Future reading. Write 3 short paragraphs, one per card, starting with the card name and position, then one closing line of advice. No markdown, no emoji, no fear-selling, no paid remedies, no predictions of death or illness.`,
      [{ role: "user", content: `Name: ${profile?.name || "friend"}. Topic: ${topic}. Question: ${question || "(no specific question)"}. Cards: ${cards.map(c => `${c.position}: ${c.name}${c.reversed ? " (reversed)" : ""}`).join("; ")}.` }],
      900,
    );
  } catch (e) {
    live = false; if (ai) console.error("tarot_ai", e);
    reading = offlineTarotReading(cards, topic, question, (profile?.name || "").split(" ")[0]);
  }
  const charged = await rpc("astro_tarot_charge", { p_user: uid, p_price: TAROT_PRICE, p_commit: true });
  if (!charged.ok) fail(402, "need_recharge", charged);
  const { data: row } = await admin.from("astro_tarot").insert({ user_id: uid, topic, question, cards, reading, paid_via: charged.via, price: charged.price, picks }).select().single();
  return { reading: row, charged, live, followup_until: null };
};

H["tarot.ask"] = async ({ req, body }) => {
  const uid = await requireUser(req);
  const text = String(body.text || "").trim().slice(0, 300);
  if (!text) fail(400, "empty_message");
  if (!isUuid(body.reading_id)) fail(400, "invalid_id");
  const { data: r } = await admin.from("astro_tarot").select("*").eq("id", body.reading_id).eq("user_id", uid).maybeSingle();
  if (!r) fail(404, "not_found");
  const { data: prof } = await admin.from("astro_profiles").select("name,fast_timers,reply_language").eq("user_id", uid).single();
  // 10-minute free window from the first follow-up (2 minutes with fast demo timers).
  const windowMs = (prof?.fast_timers ? 2 : 10) * 60e3;
  let until: string = r.followup_until, charged: any = null;
  if (!until) until = new Date(Date.now() + windowMs).toISOString();
  else if (Date.now() >= new Date(until).getTime()) {
    const c = await rpc("astro_tarot_followup_charge", { p_user: uid, p_price: TAROT_PRICE });
    if (!c.ok) fail(402, "need_recharge", c);
    charged = { via: c.via, price: c.price };
  }
  const cards = (r.cards || []) as any[];
  const prior = ((r.followups || []) as any[]).slice(-8);
  let reply: string, live = true;
  try {
    const msgs: { role: "user" | "assistant"; content: string }[] = [];
    for (const m of prior) msgs.push({ role: m.role === "user" ? "user" : "assistant", content: String(m.text) });
    msgs.push({ role: "user", content: text });
    while (msgs.length && msgs[0].role !== "user") msgs.shift();
    reply = await claude(
      `You are Tarot Rhea in the Astro app, a casual, friendly young tarot reader. The user is asking a follow-up about their 3-card reading. Cards: ${cards.map(c => `${c.position}: ${c.name}${c.reversed ? " (reversed)" : ""}`).join("; ")}. Topic: ${r.topic}. Original question: ${r.question || "none"}. Earlier reading: ${String(r.reading).slice(0, 1200)}
${langRule(prof)} Answer in 2 to 3 short sentences, tied to a specific card. No markdown, no emoji, no fear-selling, no paid remedies, no predictions of death or illness.`,
      msgs, 400);
  } catch (e) {
    live = false; if (ai) console.error("tarot_ask_ai", e);
    reply = offlineTarotFollowup(cards, String(r.topic || "General"), text, (prof?.name || "").split(" ")[0]);
  }
  const at = new Date().toISOString();
  const followups = [...((r.followups || []) as any[]), { role: "user", text, at }, { role: "assistant", text: reply, at, charged, live }];
  await admin.from("astro_tarot").update({ followups, followup_until: until }).eq("id", r.id).eq("user_id", uid);
  return { reply, charged, followup_until: until };
};

H["tarot.list"] = async ({ req }) => {
  const uid = await requireUser(req);
  const { data } = await admin.from("astro_tarot").select("*").eq("user_id", uid).order("created_at", { ascending: false }).limit(20);
  return { readings: data || [] };
};

// ---------- horoscope ----------
// Offline generator (used when the AI is off or fails). Every sign has its own ruler, element, nature and
// sign-specific lines; picks use a seeded PRNG of sign + date + period, so one user's day stays stable while
// signs, days and periods differ. Tone: warm Hinglish, no fear, no guarantees, no paid remedies.
// HORO_GEN_START
type HArea = "love" | "career" | "money" | "health";
type HSign = {
  ruler: string; el: "agni" | "prithvi" | "vayu" | "jal"; nature: string;
  bias: Record<HArea, number>; // -1..+1: which areas this sign leans strong in
  open: string[]; love: string[]; career: string[]; money: string[]; health: string[];
};
// Ruler -> weekday (Sun = 0), numerology number, friendly numbers, colours (names match the web swatch table).
const H_PLANET: Record<string, { wd: number; num: number; friends: number[]; colors: string[] }> = {
  Surya: { wd: 0, num: 1, friends: [2, 3, 9], colors: ["Sunehra", "Narangi", "Lal"] },
  Chandra: { wd: 1, num: 2, friends: [1, 5], colors: ["Safed", "Chandi", "Cream"] },
  Mangal: { wd: 2, num: 9, friends: [1, 2, 3], colors: ["Lal", "Maroon", "Narangi"] },
  Budh: { wd: 3, num: 5, friends: [1, 6], colors: ["Hara", "Hara", "Aasmani"] },
  Guru: { wd: 4, num: 3, friends: [1, 2, 9], colors: ["Peela", "Sunehra", "Narangi"] },
  Shukra: { wd: 5, num: 6, friends: [5, 8], colors: ["Safed", "Gulabi", "Cream"] },
  Shani: { wd: 6, num: 8, friends: [5, 6], colors: ["Neela", "Jamuni", "Kala"] },
};
const H_EL_COLOR: Record<HSign["el"], string[]> = { agni: ["Narangi", "Lal"], prithvi: ["Hara", "Bhura"], vayu: ["Aasmani", "Neela"], jal: ["Safed", "Chandi"] };
const H_EL_WORD: Record<HSign["el"], string> = { agni: "agni", prithvi: "prithvi", vayu: "vayu", jal: "jal" };
const H_WEEKDAY = ["Raviwaar", "Somwaar", "Mangalwaar", "Budhwaar", "Guruwaar", "Shukrawaar", "Shaniwaar"];
const H_MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const H_SIGNS: HSign[] = [
  { // 0 Mesh
    ruler: "Mangal", el: "agni", nature: "josh aur pehal", bias: { love: 0, career: 1, money: 0, health: 0.5 },
    open: [
      "aapka josh aur pehal karne ka andaaz kaam aayega, bas jaldbazi par thodi lagaam rakhiye.",
      "jo kaam kab se tal rahe the, unhe shuru karne ki himmat aur energy dono milegi.",
      "aapki seedhi baat logon ko pasand aayegi, aur leadership ke mauke saamne aa sakte hain.",
      "andar ki aag ko sahi disha mein lagaiye, chhoti jeet bhi aapka mood bana degi.",
    ],
    love: [
      "Partner ke saath koi chhota adventure ya bahar ghoomna rishte mein nayi chamak laa sakta hai.",
      "Gussa jaldi aaye toh ek pal ruk kar boliye, pyaar mein narmi zyada kaam karegi.",
      "Single hain toh kisi energetic insaan se mulaqat dil ki dhadkan badha sakti hai.",
      "Dil ki baat seedhe keh dena aapke liye sabse achha raasta hai.",
    ],
    career: [
      "Naye project mein aage badh kar zimmedari lena aapko alag pehchaan dila sakta hai.",
      "Competition se ghabraiye nahi, aapki speed aur hausla aapko aage rakhega.",
      "Boss ke saamne apna idea confidence se rakhiye, sunwai ho sakti hai.",
      "Team ko saath le kar chaliye, akele daudne se behtar nateeje milenge.",
    ],
    money: [
      "Impulse shopping se bachiye, ek din ruk kar kharidna zyada samajhdari hogi.",
      "Kamai badhane ka koi naya idea dimaag mein aa sakta hai, use note kar lijiye.",
      "Jokhim wale invest se pehle thoda research zaroor kijiye.",
      "Purana udhaar chukane ya wasoolne ki baat aage badh sakti hai.",
    ],
    health: [
      "Daud ya tez walk se apni extra energy ko sahi jagah lagaiye.",
      "Sir dard ya thakan ho toh paani zyada pijiye aur screen se break lijiye.",
      "Workout mein josh achha hai, par warm-up chhodiye mat.",
    ],
  },
  { // 1 Vrishabh
    ruler: "Shukra", el: "prithvi", nature: "dhairya aur sukoon", bias: { love: 0.5, career: 0, money: 1, health: 0 },
    open: [
      "aapka dhairya aur sthirta sabse badi taakat banegi, dheere par pakke kadam uthaiye.",
      "sukoon aur sundar cheezon ki taraf mann khinchega, ghar ko sajaane ka mann ho sakta hai.",
      "jo cheezein aapne mehnat se banaayi hain, unka fal dikhna shuru ho sakta hai.",
      "zid ko thoda dheela chhodenge toh naye raaste aasaani se khulenge.",
    ],
    love: [
      "Partner ke saath achha khaana ya shaant shaam rishte mein mithaas ghol degi.",
      "Pyaar mein bharosa aapki pehchaan hai, woh aur gehra hoga.",
      "Single hain toh kisi jaane-pehchane insaan ki taraf jhukaav mehsoos ho sakta hai.",
      "Chhota sa tohfa ya pyaar bhara message dil jeet sakta hai.",
    ],
    career: [
      "Lambi chalne wali yojana par mehnat ka phal milne ke sanket hain.",
      "Kaam mein quality par dhyan dijiye, wahi aapko alag banayegi.",
      "Creative ya design se jude kaam mein aapka hunar chamkega.",
      "Badlav se ghabraiye nahi, naya tareeka seekhna faydemand rahega.",
    ],
    money: [
      "Bachat aur samajhdari se kiye kharch se aapka budget majboot rahega.",
      "Property ya ghar se judi baat aage badh sakti hai, kaagaz dhyan se padhiye.",
      "Luxury par kharch ka mann karega, par pehle zaroori cheezein dekhiye.",
      "Ruka hua paisa ya bonus aane ki sambhavna hai.",
    ],
    health: [
      "Gale ka khayal rakhiye, garam paani aur halka khaana achha rahega.",
      "Meetha thoda kam, aur khaane ke baad chhoti walk faydemand rahegi.",
      "Aaram zaroori hai, par zyada der baithe rehne se bachiye.",
    ],
  },
  { // 2 Mithun
    ruler: "Budh", el: "vayu", nature: "tez dimaag aur baatcheet", bias: { love: 0, career: 0.5, money: 0, health: -0.5 },
    open: [
      "aapka tez dimaag aur baaton ka jaadu logon ko aapki taraf kheenchega.",
      "naye log, nayi jaankari aur ek se zyada kaam saath chalenge, maza aayega.",
      "kisi baatcheet ya message se koi kaam ki khabar mil sakti hai.",
      "mann idhar udhar bhaag sakta hai, ek list bana lenge toh sab sambhal jaayega.",
    ],
    love: [
      "Partner ke saath lambi aur mazedaar baatein rishte ko taaza rakhengi.",
      "Mixed signals dene se bachiye, jo mehsoos karte hain saaf kahiye.",
      "Single hain toh chat ya social circle se koi dilchasp pehchaan ban sakti hai.",
      "Halki-phulki masti aur hasi pyaar ki sabse achhi bhasha hai.",
    ],
    career: [
      "Presentation, writing ya sales jaise kaam mein aap chamkenge.",
      "Networking se koi kaam ka contact mil sakta hai, phone uthate rahiye.",
      "Ek saath bahut kaam na pakdiye, priority tay karenge toh tareef milegi.",
      "Naya skill ya course shuru karne ka achha samay hai.",
    ],
    money: [
      "Chhote chhote kharch jod kar dekhiye, bachat ka raasta khud dikhega.",
      "Side income ya freelance kaam se kuch extra aane ke sanket hain.",
      "Kisi ki salah par turant paisa na lagaiye, pehle khud samjhiye.",
      "Online deal ya offer mein terms dhyan se padhiye.",
    ],
    health: [
      "Dimaag ko aaram dijiye, sone se pehle phone door rakhiye.",
      "Gehri saans aur thodi stretching se bechaini kam hogi.",
      "Khaana time par kijiye, bhaag-daud mein meal skip na karein.",
    ],
  },
  { // 3 Kark
    ruler: "Chandra", el: "jal", nature: "bhavna aur parivaar", bias: { love: 1, career: 0, money: 0, health: 0 },
    open: [
      "parivaar aur apnon ka saath aapko andar se majboot mehsoos karayega.",
      "aapki samvedansheelta kisi ki madad karne mein kaam aayegi.",
      "mann ki baat sunna sahi faisle tak le jaayega.",
      "ghar se judi koi khushi ya yojana mann ko sukoon de sakti hai.",
    ],
    love: [
      "Partner ke saath ghar par bitaya samay rishte ko aur gehra karega.",
      "Purani baaton ko dil se lagaane ke bajaye abhi ki khushi par dhyan dijiye.",
      "Single hain toh kisi caring insaan se judne ka mauka mil sakta hai.",
      "Maa ya ghar ke bado ka aashirvaad aapke rishton mein mithaas laayega.",
    ],
    career: [
      "Team mein aapka caring swabhaav logon ko jodega aur kaam aasaan karega.",
      "Ghar se kaam ya property se jude kaam mein achhi pragati ho sakti hai.",
      "Mood ke hisaab se nahi, plan ke hisaab se kaam kijiye, nateeje behtar honge.",
      "Kisi senior ka sahyog milne ke sanket hain.",
    ],
    money: [
      "Parivaar ke liye kharch hoga, par woh khushi dene wala rahega.",
      "Bachat ko surakshit jagah lagaane ka socha ja sakta hai.",
      "Bhavnaon mein aakar udhaar dene se pehle ek baar sochiye.",
      "Ghar ke budget ki planning se mahine ka kharch sambhal jaayega.",
    ],
    health: [
      "Paani aur neend dono poore rakhiye, mann bhi halka rahega.",
      "Pet ka khayal rakhiye, ghar ka saada khaana sabse achha.",
      "Raat ko chaand ki roshni mein thodi der tehalna mann shaant karega.",
    ],
  },
  { // 4 Simha
    ruler: "Surya", el: "agni", nature: "aatmavishwas aur shaan", bias: { love: 0.5, career: 1, money: 0, health: 0 },
    open: [
      "aapka aatmavishwas aur chamak logon ka dhyan kheenchegi.",
      "kisi kaam mein aapko aage aakar netritva karne ka mauka mil sakta hai.",
      "tareef milegi, bas dusron ki mehnat ko bhi credit dena na bhooliye.",
      "dil bada rakhiye, aapki udaarta kisi ka din bana degi.",
    ],
    love: [
      "Partner ko special mehsoos karayiye, badle mein dher saara pyaar milega.",
      "Ego ko rishte ke beech na aane dein, ek muskaan sab theek kar degi.",
      "Single hain toh kisi party ya event mein aap sabki nazar mein rahenge.",
      "Romantic plan banane ka mann hoga, aur mood bhi saath dega.",
    ],
    career: [
      "Aapki leadership ki tareef ho sakti hai, bade logon ki nazar aap par hai.",
      "Public speaking ya client meeting mein aapka andaaz kaam aayega.",
      "Sarkari ya official kaam mein ruki file aage badh sakti hai.",
      "Akele credit lene ke bajaye team ke saath jeet ka jashn manaiye.",
    ],
    money: [
      "Dikhawe par kharch se bachenge toh bachat achhi rahegi.",
      "Kisi senior ya pita samaan vyakti se paise se judi achhi salah mil sakti hai.",
      "Kamai badhane ke liye apne hunar ko dikhaane ka samay hai.",
      "Bade kharch ko ek hafte ke liye tal dena samajhdari hogi.",
    ],
    health: [
      "Subah ki dhoop mein thodi der baithna energy badhayega.",
      "Dil aur peeth ka khayal rakhiye, seedhe baith kar kaam kijiye.",
      "Bhaag-daud ke beech chhota break lena na bhooliye.",
    ],
  },
  { // 5 Kanya
    ruler: "Budh", el: "prithvi", nature: "baareeki aur seva", bias: { love: -0.5, career: 1, money: 0.5, health: 0.5 },
    open: [
      "aapki baareeki par nazar kisi ulajhe kaam ko suljha degi.",
      "plan bana kar chalenge toh har kaam samay par aur safai se hoga.",
      "kisi ki madad karne ka mauka milega, aur usse mann ko khushi milegi.",
      "perfection ki chinta chhodiye, achha kaam bhi kaafi achha hota hai.",
    ],
    love: [
      "Partner ki chhoti chhoti zarooraton ka dhyan rakhna rishta majboot karega.",
      "Har baat mein kami nikaalne ke bajaye tareef kijiye, mahaul khil uthega.",
      "Single hain toh kaam ya class mein kisi samajhdar insaan se baat badh sakti hai.",
      "Pyaar jataane ke liye shabd nahi, aapki care hi kaafi hai.",
    ],
    career: [
      "Report, data ya hisaab-kitaab ke kaam mein aapki mehnat dikhegi.",
      "Ruke hue kaam ko step by step poora karne ka achha samay hai.",
      "Boss aapki accuracy ko notice karenge, bas kaam ka bojh had se zyada na lein.",
      "Health, seva ya teaching se jude kaam mein pragati ke sanket hain.",
    ],
    money: [
      "Budget banane aur purane bills check karne se bachat ka raasta milega.",
      "Chhote invest ya recurring bachat shuru karna achha rahega.",
      "Sasta dekh kar kharidne se pehle quality bhi dekhiye.",
      "Kisi ka ruka hua payment aa sakta hai, ek baar yaad dila dijiye.",
    ],
    health: [
      "Pet aur paachan ka khayal rakhiye, fiber wala khaana lijiye.",
      "Chinta kam karne ke liye 10 minute ka dhyaan madad karega.",
      "Routine time par sona aur uthna aapki energy theek rakhega.",
    ],
  },
  { // 6 Tula
    ruler: "Shukra", el: "vayu", nature: "santulan aur rishte", bias: { love: 1, career: 0, money: 0.5, health: 0 },
    open: [
      "aapka santulit nazariya kisi uljhan ko pyaar se suljha dega.",
      "rishte aur partnership aapke liye khushiyaan laa sakte hain.",
      "sundar cheezon aur achhe logon ka saath mood ko khush rakhega.",
      "faisla lene mein der lagti hai, par mann jo kahe us par bharosa kijiye.",
    ],
    love: [
      "Partner ke saath koi pyaari si date rishte mein romance badhayegi.",
      "Dono taraf ki baat sun kar chalenge toh chhoti nok-jhok door ho jaayegi.",
      "Single hain toh kisi stylish aur sweet insaan se mulaqat ho sakti hai.",
      "Shaadi ya rishte ki baat chal rahi hai toh mahaul anukool hai.",
    ],
    career: [
      "Partnership ya team project se achha fayda ho sakta hai.",
      "Negotiation mein aapki diplomacy kaam aayegi.",
      "Design, fashion ya client se jude kaam mein tareef milegi.",
      "Har kisi ko khush karne ke chakkar mein apna kaam peeche na chhodein.",
    ],
    money: [
      "Saajhedari wale kaam se kamai badhne ke sanket hain.",
      "Sundar cheezon par kharch ka mann karega, budget ka dhyan rakhiye.",
      "Jeevan saathi ki salah se liya paise ka faisla achha rahega.",
      "Ruka hua paisa samjhaute se wapas aa sakta hai.",
    ],
    health: [
      "Kamar aur skin ka khayal rakhiye, paani zyada pijiye.",
      "Halka music aur thodi walk mann ka santulan banaye rakhegi.",
      "Meetha aur bahar ka khaana thoda kam rakhiye.",
    ],
  },
  { // 7 Vrishchik
    ruler: "Mangal", el: "jal", nature: "gehraai aur sankalp", bias: { love: 0.5, career: 0.5, money: 0.5, health: -0.5 },
    open: [
      "aapka pakka sankalp kisi mushkil kaam ko bhi aasaan bana dega.",
      "andar ki samajh tez rahegi, logon ke mann ki baat aap jaldi pakad lenge.",
      "kisi purani baat ko chhod kar aage badhne ka samay hai, mann halka hoga.",
      "chupchaap mehnat karte rahiye, nateeje khud bolenge.",
    ],
    love: [
      "Partner ke saath gehri aur sachchi baatchit rishte ko naya bharosa degi.",
      "Shak ki jagah bharosa rakhiye, pyaar aur badhega.",
      "Single hain toh kisi rahasyamay aur aakarshak insaan se judaav ho sakta hai.",
      "Jazbaat zyada hon toh unhe pyaar se zaahir kijiye, dabaaiye nahi.",
    ],
    career: [
      "Research, finance ya investigation jaise kaam mein aapka dimaag chamkega.",
      "Office politics se door reh kar apne kaam par focus kijiye.",
      "Koi chhupi hui jaankari aapke kaam aa sakti hai.",
      "Badlav ka daur hai, use mauke ki tarah dekhiye.",
    ],
    money: [
      "Joint account, insurance ya tax ke kaam niptaane ka achha samay hai.",
      "Lambe samay ke invest par socha ja sakta hai, jaldbazi nahi.",
      "Kisi ke saath paise ka lena-dena likhit mein rakhiye.",
      "Achanak koi chhota fayda ho sakta hai.",
    ],
    health: [
      "Mann ke tanaav ko likh kar ya kisi apne se baat karke halka kijiye.",
      "Paani aur detox wala halka khaana achha rahega.",
      "Swimming ya stretching se body aur mann dono relax honge.",
    ],
  },
  { // 8 Dhanu
    ruler: "Guru", el: "agni", nature: "ummeed aur gyaan", bias: { love: 0, career: 0.5, money: 0, health: 0.5 },
    open: [
      "aapki ummeed aur khula nazariya aas-paas ke logon ko bhi khush kar dega.",
      "kuch naya seekhne ya kahin ghoomne ka plan ban sakta hai.",
      "kisi guru ya bade ki salah aapko sahi raasta dikhayegi.",
      "aapki imaandaari aur seedhi baat logon ka bharosa jeetegi.",
    ],
    love: [
      "Partner ke saath kisi trip ya nayi jagah ka plan rishte mein josh laayega.",
      "Azaadi aur pyaar dono ka santulan banaye rakhiye.",
      "Single hain toh kisi alag culture ya shehar ke insaan se dosti ho sakti hai.",
      "Hasi-mazaak aur khulapan aapke rishte ki jaan hai.",
    ],
    career: [
      "Higher studies, training ya travel se jude kaam mein pragati ho sakti hai.",
      "Bade sapne dekhiye, par unhe chhote steps mein todiye.",
      "Teaching, law ya consulting se jude logon ke liye achha samay hai.",
      "Kisi mentor ka saath aapke career ko nayi disha de sakta hai.",
    ],
    money: [
      "Travel ya padhai par kharch hoga, par woh aage kaam aayega.",
      "Kismat saath de sakti hai, par andaaze par bada paisa na lagaiye.",
      "Daan ya kisi ki madad karne se mann ko santosh milega.",
      "Kamai ke naye srot ke baare mein socha ja sakta hai.",
    ],
    health: [
      "Bahar khuli hawa mein walk ya cycling energy badhayegi.",
      "Liver ka khayal rakhiye, tala-bhuna thoda kam kijiye.",
      "Bhaag-daud zyada ho toh neend poori lena na bhooliye.",
    ],
  },
  { // 9 Makar
    ruler: "Shani", el: "prithvi", nature: "mehnat aur anushasan", bias: { love: -0.5, career: 1, money: 0.5, health: 0 },
    open: [
      "aapki mehnat aur anushasan dheere dheere bada nateeja dikhane lagenge.",
      "lambi yojana par dhyan dene ka samay hai, abhi ki mehnat aage ka sahara banegi.",
      "zimmedari badh sakti hai, aur aap use bakhoobi sambhal lenge.",
      "kaam ke beech khud ke liye bhi thoda samay nikaliye.",
    ],
    love: [
      "Kaam ki bhaag-daud mein partner ko samay dena na bhooliye, unhe achha lagega.",
      "Pyaar jataane mein sankoch chhodiye, ek chhota sa gesture kaafi hai.",
      "Single hain toh kisi samajhdar aur mature insaan se baat aage badh sakti hai.",
      "Parivaar ki raay se rishte ki baat aage badh sakti hai.",
    ],
    career: [
      "Seniors aapki lagan ko notice karenge, promotion ki baat chal sakti hai.",
      "Pending kaam niptaane ke liye ek fixed schedule banaiye.",
      "Sarkari ya badi company se juda kaam aage badh sakta hai.",
      "Dheere chalne se ghabraiye nahi, aapki raftaar pakki hai.",
    ],
    money: [
      "Lambe samay ki bachat ya retirement plan par dhyan dena achha rahega.",
      "Kharch par control aapko mahine ke aakhir mein sukoon dega.",
      "Property ya zameen se judi baat mein dhairya rakhiye.",
      "Mehnat ka paisa dheere par pakka aane ke sanket hain.",
    ],
    health: [
      "Ghutno aur haddiyon ka khayal rakhiye, calcium wala khaana lijiye.",
      "Kaam ke beech stretching break lena na bhooliye.",
      "Neend poori kijiye, thakan kam hogi aur mood behtar rahega.",
    ],
  },
  { // 10 Kumbh
    ruler: "Shani", el: "vayu", nature: "naye vichaar aur dosti", bias: { love: 0, career: 0.5, money: 0, health: 0 },
    open: [
      "aapke naye aur alag vichaar logon ko prabhavit karenge.",
      "doston aur group ka saath kisi kaam ko aasaan bana dega.",
      "kuch hatke karne ka mann hoga, aur waqt bhi uske liye anukool hai.",
      "samaaj ya kisi ki bhalai ke kaam se mann ko khushi milegi.",
    ],
    love: [
      "Partner ko thoda space aur dosti wala pyaar dono chahiye, dono dijiye.",
      "Dil ki baat dimaag se nahi, dil se kahiye, rishta garm rahega.",
      "Single hain toh doston ke group mein kisi khaas se mulaqat ho sakti hai.",
      "Kuch alag aur unique plan partner ko khush kar dega.",
    ],
    career: [
      "Tech, online ya innovation se jude kaam mein aapka idea chal sakta hai.",
      "Network aur doston se koi achha mauka mil sakta hai.",
      "Team mein naye tareeke sujhaiye, log aapki baat sunenge.",
      "Rules se ladne ke bajaye unke andar raasta nikaliye.",
    ],
    money: [
      "Online kamai ya kisi naye platform se fayda ho sakta hai.",
      "Doston ke saath paise ka lena-dena saaf rakhiye.",
      "Gadget ya tech par kharch ka mann karega, zaroorat dekh kar kijiye.",
      "Bachat ke liye koi app ya system shuru karna achha rahega.",
    ],
    health: [
      "Pairon aur circulation ka khayal rakhiye, thoda chaliye phiriye.",
      "Screen time kam karke aankhon ko aaram dijiye.",
      "Naya workout ya yoga try karna mazedaar aur faydemand rahega.",
    ],
  },
  { // 11 Meen
    ruler: "Guru", el: "jal", nature: "kalpana aur karuna", bias: { love: 1, career: 0, money: -0.5, health: 0 },
    open: [
      "aapki kalpana aur creativity kisi kaam mein jaan daal degi.",
      "andar ki awaaz par bharosa kijiye, sahi raasta khud dikhega.",
      "aapki karuna aur madad ka swabhaav kisi ka bada sahara banega.",
      "sapnon ko zameen par utaarne ke liye ek chhota sa kadam uthaiye.",
    ],
    love: [
      "Partner ke saath romantic aur sapnon bhari shaam rishte ko khoobsurat banayegi.",
      "Bhavnaon mein beh kar har baat dil par na lijiye.",
      "Single hain toh kisi kalakar ya samvedansheel insaan se judaav ho sakta hai.",
      "Pyaar mein chhota sa surprise dil chhoo lega.",
    ],
    career: [
      "Art, music, healing ya creative kaam mein aapki pratibha chamkegi.",
      "Kaam mein spasht plan banaiye, sirf sapnon se kaam nahi chalega.",
      "Kisi ki madad karne se aapke kaam mein bhi raasta khul sakta hai.",
      "Shaant mann se kiya kaam sabse achha nateeja dega.",
    ],
    money: [
      "Bhavnaon mein aakar kharch ya udhaar dene se bachiye.",
      "Kisi bharosemand vyakti ki salah se paise ka faisla lijiye.",
      "Daan-punya se mann ko shaanti milegi, apni kshamta ke hisaab se kijiye.",
      "Chhoti bachat dheere dheere achha sahara banegi.",
    ],
    health: [
      "Pairon ka khayal rakhiye aur neend poori lijiye.",
      "Dhyaan ya halka sangeet mann ki thakan door karega.",
      "Paani khoob pijiye aur bahar ka khaana kam rakhiye.",
    ],
  },
];

// Area phrases for the highlight / week-flow sentences (generic, flavoured by the score).
const H_HI: Record<HArea, string[]> = {
  love: ["rishton mein garmahat sabse zyada mehsoos hogi", "pyaar aur apnapan ka paksh sabse majboot rahega", "dil ke maamle khushi denge"],
  career: ["kaam mein raftaar aur pehchaan dono milegi", "career ka paksh sabse majboot dikh raha hai", "mehnat ka asar office mein dikhega"],
  money: ["paison ka paksh sabse majboot rahega", "aarthik planning ka fayda dikhega", "kamai aur bachat dono mein sudhaar ke sanket hain"],
  health: ["energy aur sehat achhi rahegi", "body aur mann dono taaza mehsoos karenge", "fitness par dhyan dene ka achha nateeja milega"],
};
const H_FLOW: Record<HArea, string[]> = {
  love: ["rishton mein mithaas badhegi", "apnon ke saath achha samay beetega", "dil ki baat kehne ke mauke milenge"],
  career: ["kaam mein raftaar aayegi", "ruke kaam aage badhenge", "office mein aapki baat suni jaayegi"],
  money: ["paison ki planning kaam aayegi", "kharch aur kamai mein santulan banega", "ruka hua paisa aane ke sanket hain"],
  health: ["energy behtar rahegi", "routine sudharne ka mann hoga", "aaram aur fitness dono par dhyan jaayega"],
};
const H_BEST: Record<HArea, string[]> = {
  love: ["dil ki baat kehne", "partner ke saath plan banane", "rishton ko samay dene"],
  career: ["naya kaam shuru karne", "zaroori meeting rakhne", "apna idea pesh karne"],
  money: ["paise se jude faisle lene", "bachat ki shuruaat karne", "zaroori kharid karne"],
  health: ["naya routine shuru karne", "health checkup karwane", "khud ko aaram dene"],
};
const H_TAIL_HI: Record<HArea, string[]> = {
  love: ["Taare is maamle mein aapke saath hain.", "Mahaul anukool hai."],
  career: ["Mauka achha hai, use pakadiye.", "Mehnat rang laa sakti hai."],
  money: ["Aarthik paksh majboot hai.", "Samay anukool hai."],
  health: [], // health has no text field
};
const H_TAIL_LO: Record<HArea, string[]> = {
  love: ["Thoda dhairya rakhiye.", "Jaldbazi se bachiye."],
  career: ["Dheere chaliye, par chalte rahiye.", "Bade faisle thoda tal sakte hain."],
  money: ["Bada kharch abhi tal dijiye.", "Soch samajh kar chaliye."],
  health: [],
};

// FNV-1a + mulberry32: a well mixed seeded PRNG (seedOf alone gives correlated picks).
function hRng(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hFmtD = (iso: string) => `${Number(iso.slice(8, 10))} ${H_MON[Number(iso.slice(5, 7)) - 1]}`;
const hAdd = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const hClock = (min: number) => {
  const h24 = Math.floor(min / 60) % 24, m = min % 60, ap = h24 < 12 ? "AM" : "PM";
  return `${h24 % 12 || 12}:${String(m).padStart(2, "0")} ${ap}`;
};

// when: "today" | "tomorrow" | "week" (only changes wording; the seed already differs by date and period).
function offlineHoroscope(sign: number, day: string, period: "day" | "week", when: "today" | "tomorrow" | "week" = period === "week" ? "week" : "today") {
  const S = H_SIGNS[sign], P = H_PLANET[S.ruler], name = RASHI[sign];
  const r = hRng(`horo|${sign}|${day}|${period}`);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const areas: HArea[] = ["love", "career", "money", "health"];

  // Scores 2..5: sign leaning + a slow day wave per area + noise; at least one area reads 4+.
  const dayN = Math.floor(Date.parse(day + "T00:00:00Z") / 864e5);
  const scores = {} as Record<HArea, number>;
  areas.forEach((k, i) => {
    const wave = Math.sin((dayN + sign * 3 + i * 5) / (period === "week" ? 2.3 : 1.7)) * 0.8;
    scores[k] = Math.max(2, Math.min(5, Math.round(3.1 + S.bias[k] * 0.7 + wave + (r() - 0.5) * 1.6)));
  });
  const top = areas.reduce((b, k) => (scores[k] > scores[b] || (scores[k] === scores[b] && S.bias[k] > S.bias[b]) ? k : b), areas[0]);
  if (scores[top] < 4) scores[top] = 4;
  const low = areas.filter((k) => k !== top).reduce((b, k) => (scores[k] < scores[b] ? k : b), areas.find((k) => k !== top)!);

  const areaLine = (k: HArea) => {
    const base = pick(S[k]);
    const tails = scores[k] >= 5 ? H_TAIL_HI[k] : scores[k] <= 2 ? H_TAIL_LO[k] : [];
    return tails.length && r() < 0.7 ? `${base} ${pick(tails)}` : base;
  };

  const W = when === "week" ? "Is hafte" : when === "tomorrow" ? "Kal" : "Aaj";
  const w = W.charAt(0).toLowerCase() + W.slice(1);
  const frames = [
    (o: string) => `${W} ${name} rashi walon ke liye ${o}`,
    (o: string) => `${S.ruler} ke prabhav se ${w} ${o}`,
    (o: string) => `${W} ${H_EL_WORD[S.el]} tatva ki ${name} rashi ke liye ${o}`,
    (o: string) => `${name} rashi: ${w} ${o}`,
  ];
  const opener = pick(frames)(pick(S.open));

  let text: string;
  if (period === "week") {
    // Best day: biased to the ruler's weekday, else the seeded pick; named with its date.
    const days = Array.from({ length: 7 }, (_, i) => hAdd(day, i));
    const rulerDay = days.find((d) => new Date(d + "T00:00:00Z").getUTCDay() === P.wd)!;
    const best = r() < 0.45 ? rulerDay : pick(days);
    const bestWd = H_WEEKDAY[new Date(best + "T00:00:00Z").getUTCDay()];
    const second = areas.filter((k) => k !== top).reduce((b, k) => (scores[k] > scores[b] ? k : b), areas.find((k) => k !== top)!);
    const flow = `Hafte ki shuruaat mein ${pick(H_FLOW[second])}, aur weekend tak ${pick(H_FLOW[top])}.`;
    const bestS = `${bestWd} (${hFmtD(best)}) is hafte ka sabse achha din rahega, ${pick(H_BEST[top])} ke liye ise chuniye${best === rulerDay ? `, kyunki yeh aapke swami ${S.ruler} ka din hai` : ""}.`;
    const hl = pick(S.health);
    const care = low === "health" ? `Sehat par thoda dhyan dijiye: ${hl.charAt(0).toLowerCase()}${hl.slice(1)}` : hl;
    text = `${opener} ${flow} ${bestS} ${care}`;
  } else {
    const wdToday = new Date(day + "T00:00:00Z").getUTCDay();
    const ownDay = wdToday === P.wd ? ` ${H_WEEKDAY[wdToday]} aapke swami ${S.ruler} ka din hai, isliye bhi mann utsaahit rahega.` : "";
    const hi = `${pick(["Sabse achhi baat yeh ki", "Khaas baat yeh ki", "Graho ka ishaara hai ki"])} ${pick(H_HI[top])}.`;
    text = `${opener} ${hi}${ownDay} ${pick(S.health)}`;
  }

  // Lucky colour: mostly the ruler's colours, sometimes the element's. Number: ruler's number or a friendly one.
  const lucky_color = r() < 0.75 ? pick(P.colors) : pick(H_EL_COLOR[S.el]);
  const lucky_number = r() < 0.4 ? P.num : pick([...P.friends, ((sign + dayN) % 9) + 1]);
  // Lucky time: a window between 7 AM and 8:30 PM, fire/air signs lean earlier, earth/water later; 30-min steps.
  const baseMin = (S.el === "agni" || S.el === "vayu" ? 7 * 60 : 10 * 60) + Math.floor(r() * 20) * 30;
  const start = Math.min(baseMin, 19 * 60), dur = 60 + Math.floor(r() * 3) * 30;
  const lucky_time = `${hClock(start)} to ${hClock(start + dur)}`;

  return {
    text, love: areaLine("love"), career: areaLine("career"), money: areaLine("money"),
    lucky_color, lucky_number, lucky_time, scores, live: false,
  };
}
// HORO_GEN_END

H["horoscope"] = async ({ req, body }) => {
  await requireUser(req);
  const sign = Math.max(0, Math.min(11, Number(body.sign) || 0));
  const period = ["today", "tomorrow", "week"].includes(body.period) ? body.period as string : "today";
  const today = istDate();
  let day = today, key: "day" | "week" = "day", range: string | null = null;
  if (period === "tomorrow") day = addDays(today, 1);
  if (period === "week") {
    const dow = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7; // Monday = 0
    day = addDays(today, -dow); key = "week";
    const end = addDays(day, 6);
    range = `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]} - ${Number(end.slice(8, 10))} ${MONTHS[Number(end.slice(5, 7)) - 1]}`;
  }
  const extra = { sign, day, period, ...(range ? { range } : {}) };
  const { data: cached } = await admin.from("astro_horoscopes").select("body").eq("sign", sign).eq("day", day).eq("period", key).maybeSingle();
  if (cached) return { ...cached.body, ...extra };
  let bodyJ: any;
  try {
    const raw = await claude(
      `You write ${key === "week" ? "weekly" : "daily"} Vedic horoscopes for the Astro app in warm Hinglish. Respond with only a JSON object, no prose, with keys: "text" (3 sentences for the ${key === "week" ? "week" : "day"}), "love" (1 sentence), "career" (1 sentence), "money" (1 sentence), "lucky_color" (one colour word), "lucky_number" (integer 1-9), "lucky_time" (like "4:00 PM to 5:30 PM"), "scores" (object with love, career, money, health integers 1-5). No fear, no disasters, no paid remedies.`,
      [{ role: "user", content: `Sign: ${RASHI[sign]} (${RASHI_EN[sign]}) moon sign; swami (ruler) ${H_SIGNS[sign].ruler}, ${H_SIGNS[sign].el} tatva, nature: ${H_SIGNS[sign].nature}. Write it for this sign only, not a generic template. Prefer a lucky colour of the ruler (${[...new Set(H_PLANET[H_SIGNS[sign].ruler].colors)].join(", ")}). ${key === "week" ? `Week starting ${day}: give a week overview and name the best day of the week.` : `Date: ${day}.`}` }],
      700,
    );
    bodyJ = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    bodyJ.live = true;
    await admin.from("astro_horoscopes").upsert({ sign, day, period: key, body: bodyJ });
  } catch (e) {
    if (ai) console.error("horo_ai", e);
    bodyJ = offlineHoroscope(sign, day, key, period as "today" | "tomorrow" | "week");
  }
  return { ...bodyJ, ...extra };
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

// Exported for local unit tests only.
export { offlineReply, cliffhangerText, payoffText, convArea, areaOf, winText, freshWindow };

/* mod-discover.js: discovery + chat screens (PRD S10 to S19, S34, S35, message reports).
   Overrides ZO.routes.home / chats / astro / chat / horoscope and adds ZO.routes.astrologers.
   The older versions in app.js stay as fallbacks if this file fails to load. */
(() => {
'use strict';
const Z = window.ZO;
if (!Z) return;
const { S, $, esc, rupee, mmss, fmtD, fmtT, fmtDT, toast, every, api, errText, go, setView, topbar, walletPill, openSheet, closeSheet, ask, passOn, refreshWallet, RASHI, RASHI_EN, GLYPH, ICON, sb } = Z;
const R = Z.routes;

// ---------- helpers ----------
const MALE = new Set(['vishnu', 'jyotish']);
const thinking = a => `${a.first_name} soch ${MALE.has(a.id) ? 'rahe' : 'rahi'} hain…`;
const MAXLEN = 500;
const isBusy = a => !!a && (!!a.busy || (S.busy || []).includes(a.id));
const isFav = id => (S.favs || []).includes(id);
const trialOpen = () => S.wallet && !S.wallet.trial_used;
const trialLabel = () => S.profile?.fast_timers ? '30 sec' : '2 min';
const passMins = () => (passOn() && S.wallet.pass_minutes > 0) ? S.wallet.pass_minutes : 0;
const rateOf = a => Number(a?.rate) || Number(S.meta.pricing?.rate) || 20;
const minsFor = (bal, rate) => Math.floor((Number(bal) || 0) / (rate || 20));
const firstName = () => (S.profile?.name || '').split(' ')[0] || 'ji';
const uniq = arr => [...new Set(arr)];
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const av = (a, cls = '', dot = true) => `<div class="av ${cls}"><img src="img/${esc(a.id)}.jpg" alt="" loading="lazy">${dot ? `<span class="dot${isBusy(a) ? ' busy' : ''}"></span>` : ''}</div>`;
const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true" ${extra}>${d}</svg>`;
const IC = {
  bell: svg('<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>'),
  heart: svg('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'),
  share: svg('<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>'),
};
// The live chat, only while the session is truly running (active / awaiting consent / locked, not ended).
const liveChat = () => (Z.isLive ? Z.isLive(S.live) : !!S.live && S.live.status !== 'ended') && S.astroMap[S.live.astrologer_id] ? S.live : null;
const liveCard = () => { const l = liveChat(); if (!l) return ''; const a = S.astroMap[l.astrologer_id]; return `<a class="card row dlive" href="#/chat/${esc(l.astrologer_id)}">${av(a, 'sm')}<div class="grow"><p class="h2">Chat in progress</p><p class="small">Tap to return to ${esc(a.first_name)}</p></div><span class="btn3">Open</span></a>`; };
// Ask the server again so a chat that ended elsewhere (or whose End failed) stops showing as live.
function recheckLive(v, force) {
  if (!force && !S.live && Date.now() - (S.meAt || 0) < 30000) return Promise.resolve();
  return Z.loadMe().then(() => { if (!v.isConnected) return; if (!liveChat()) v.querySelectorAll('.dlive').forEach(x => x.remove()); const d = $('#dbdot'); if (d) d.hidden = !S.unread; }).catch(() => {});
}
const dateish = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);

// Last-visit tracking for the Chats unread badge (local only).
const SEEN_KEY = 'zoastro-seen';
const HINT_KEY = 'zoastro-report-hint';
const markSeen = id => { const m = lsGet(SEEN_KEY, {}); m[id] = new Date().toISOString(); lsSet(SEEN_KEY, m); };

// Quick questions keyed by life area (S10 chips).
const QUICK = {
  'Love': 'Kya woh mujhse pyaar karta hai?', 'Marriage timing': 'Meri shaadi kab hogi?', 'Breakup / Ex': 'Ex wapas aayega?',
  'Career': 'Promotion kab hoga?', 'Job change': 'Job change karun ya nahi?', 'Money': 'Paisa kab aayega?', 'Business': 'Business shuru karun?',
  'Family': 'Ghar mein shanti kab aayegi?', 'Health': 'Meri kundli mein koi dosh hai?', 'Studies': 'Exam mein success milegi?', 'Foreign settlement': 'Videsh jaane ka yog hai?',
};
const QUICK_DEFAULT = ['Love', 'Career', 'Money', 'Marriage timing', 'Family'];
// One recommendation everywhere (first reading, Home hero, empty Chats, horoscope CTA): app.js's suggestedAstro
// prefers the server's me.suggested_astrologer_id, then the best specialist per chosen life area.
function recommendedAstro() { return Z.suggestedAstro(); }
function astroForArea(area) {
  const rec = recommendedAstro();
  if (rec && !isBusy(rec) && (rec.areas || []).includes(area)) return rec; // same face as the hero when they cover the topic
  const ok = S.astros.filter(a => (a.areas || []).includes(area)).sort((x, y) => x.areas.indexOf(area) - y.areas.indexOf(area));
  return ok.find(a => !isBusy(a)) || ok[0] || rec;
}
function quickQuestions(n = 4) {
  const areas = uniq([...(S.profile?.interests || []).filter(i => QUICK[i]), ...QUICK_DEFAULT]).slice(0, n);
  return areas.map(area => ({ area, q: QUICK[area], astro: astroForArea(area) }));
}
async function chattedSet() {
  if (S.chatted) return S.chatted;
  try { const { data } = await sb.from('astro_messages').select('astrologer_id').order('id', { ascending: false }).limit(500); S.chatted = new Set((data || []).map(m => m.astrologer_id)); }
  catch { S.chatted = new Set(); }
  return S.chatted;
}

// Queued first message for the next chat screen (S14 picked question / horoscope opener).
let pending = null;

// ---------- S14 start-chat sheet ----------
function chatMode(a) {
  const rate = rateOf(a), bal = Number(S.wallet?.balance) || 0;
  if (trialOpen()) return 'trial';
  if (passMins()) return 'pass';
  if (bal >= rate) return 'paid';
  return 'low';
}
async function startSheet(id, opts = {}) {
  const a = S.astroMap[id]; if (!a) return;
  if (!liveChat()) S.live = null;
  if (S.live && S.live.astrologer_id === id) { pending = opts.question ? { id, q: opts.question } : null; return go('#/chat/' + id); }
  if (isBusy(a)) return busySheet(a, null, opts);
  if (S.live && S.live.astrologer_id !== id) {
    const other = S.astroMap[S.live.astrologer_id];
    if (!(await ask(`End your chat with ${other?.first_name || 'the astrologer'}?`, 'Only one chat can run at a time. Your current chat will end and its summary stays in Chats.', 'End it and continue', 'Keep current chat'))) return;
  }
  const rate = rateOf(a), w = S.wallet || {}, bal = Number(w.balance) || 0, mode = chatMode(a);
  const qs = uniq([opts.question, ...(a.asks || [])].filter(Boolean)).slice(0, 3);
  let picked = opts.question || null, own = false;
  const price = mode === 'trial' ? `<span class="tag g">First ${trialLabel()} FREE</span>` : mode === 'pass' ? `<span class="tag m">Zo Pass · ${passMins()} min left</span>` : `<b>${rupee(rate)}/min</b>`;
  const cta = { trial: 'Start free chat', pass: `Use pass minutes (${passMins()} left)`, paid: 'Start chat', low: 'Add money' }[mode];
  const note = {
    trial: `Free for ${trialLabel()}. After that you choose whether to continue at ${rupee(rate)}/min. Nothing is charged automatically.`,
    pass: `Uses 1 Zo Pass minute per minute of chat. End anytime.`,
    paid: `Billed per minute from your wallet. End anytime.`,
    low: `You need at least ${rupee(rate)} to start a paid chat.`,
  }[mode];
  const sh = openSheet(`<div class="row">${av(a, 'sm')}<div class="grow"><p class="h2">${esc(a.name)}</p><p class="small">${esc(a.spec)} · <span class="ai-tag">AI astrologer</span></p></div></div>
    <div class="card dkv"><div class="kv"><span>Price</span><span>${price}</span></div>
      ${mode === 'trial' ? '' : `<div class="kv"><span>Wallet balance</span><span data-bal>${rupee(bal)}</span></div>
      <div class="kv"><span>That buys</span><span>${minsFor(bal, rate)} min of chat</span></div>`}</div>
    <p class="sec">Kya poochna hai?</p>
    <div class="col dq" id="dq">${qs.map((q, i) => `<button type="button" class="dqopt${q === picked ? ' on' : ''}" data-i="${i}">${esc(q)}</button>`).join('')}<button type="button" class="dqopt own" data-own>Type my own</button></div>
    <textarea id="ownq" class="inp dta" rows="2" maxlength="${MAXLEN}" placeholder="Apna sawaal likhein (optional)" hidden></textarea>
    <button class="btn" id="dgo">${esc(cta)}</button>
    <p class="small" style="text-align:center">${esc(note)}</p>`);
  const opts2 = $('#dq', sh), ownq = $('#ownq', sh);
  opts2.onclick = e => {
    const b = e.target.closest('.dqopt'); if (!b) return;
    own = b.hasAttribute('data-own'); picked = own ? null : qs[+b.dataset.i];
    if (!own && b.classList.contains('on')) { picked = null; b.classList.remove('on'); return; }
    opts2.querySelectorAll('.dqopt').forEach(x => x.classList.toggle('on', x === b));
    ownq.hidden = !own; if (own) ownq.focus();
  };
  $('#dgo', sh).onclick = async () => {
    const q = own ? ownq.value.trim().slice(0, MAXLEN) : picked;
    if (mode === 'low') { closeSheet(); return Z.rechargeSheet({ need: rate, rate, reason: `Add money to chat with ${a.first_name} at ${rupee(rate)}/min.`, after: () => { refreshWallet().finally(() => startSheet(id, { question: q || undefined })); } }); }
    const b = $('#dgo', sh); b.disabled = true; b.textContent = 'Connecting…';
    try {
      const r = await api('chat.start', { astrologer_id: id });
      S.live = r.state; pending = q ? { id, q } : null;
      await refreshWallet().catch(() => {});
      closeSheet(); go('#/chat/' + id);
    } catch (e) {
      b.disabled = false; b.textContent = cta;
      if (e.code === 'astrologer_busy') { S.busy = uniq([...(S.busy || []), id]); busySheet(a, e.data?.alternatives, { question: q || undefined }); }
      else if (e.code === 'need_recharge') { closeSheet(); Z.rechargeSheet({ need: rate, rate, reason: `You need at least ${rupee(rate)} to chat with ${a.first_name}.`, after: () => startSheet(id, { question: q || undefined }) }); }
      else toast(errText(e));
    }
  };
}

// ---------- S34 astrologer busy ----------
// Same ranking as the server's busyAlternatives (index.ts): shared areas x2, same specialty family +5,
// tarot vs chart reading -3, then the catalogue sort order. Used when the sheet opens without a 409 list.
const ASTRO_FAMILY = { jyotish: 'vedic', vishnu: 'vedic', aarohi: 'heart', neha: 'heart', komal: 'work', meera: 'work', rhea: 'tarot' };
const famOf = a => ASTRO_FAMILY[a.id] || (/tarot/i.test(`${a.spec} ${a.short}`) ? 'tarot' : /vedic|kundli|dosh/i.test(`${a.spec} ${a.short}`) ? 'vedic' : a.id);
function rankAlternatives(t, list = S.astros) {
  const tAreas = new Set(t?.areas || []), tf = t ? famOf(t) : '';
  return (list || []).filter(a => a && a.id !== t?.id && a.active !== false && !isBusy(a))
    .map(a => {
      const f = famOf(a);
      let score = (a.areas || []).filter(x => tAreas.has(x)).length * 2 + (f === tf ? 5 : 0);
      if ((f === 'tarot') !== (tf === 'tarot')) score -= 3;
      return { a, score, sort: Number(a.sort) || 0 };
    })
    .sort((x, y) => y.score - x.score || x.sort - y.sort).slice(0, 3).map(x => x.a);
}
// "Notify me when free": remembered per astrologer. The server's pending requests (me.notify_waiting) win when present;
// a local mark made after the last `me` load is kept until the next one confirms it.
const NOTIFY_KEY = 'zo_notify_busy';
function isNotifyOn(id) {
  const loc = lsGet(NOTIFY_KEY, {}) || {}, ts = Number(loc[id]) || 0;
  const srv = Array.isArray(S.me?.notify_waiting) ? S.me.notify_waiting : null;
  if (srv && srv.includes(id)) return true;
  if (!ts) return false;
  if (!srv || ts > (S.meAt || 0)) return true;
  delete loc[id]; lsSet(NOTIFY_KEY, loc); // the server already notified (or dropped) this request
  return false;
}
function setNotifyOn(id) { const loc = lsGet(NOTIFY_KEY, {}) || {}; loc[id] = Date.now(); lsSet(NOTIFY_KEY, loc); }
function busySheet(a, altIds, opts = {}) {
  let alts = (Array.isArray(altIds) ? altIds : []).map(x => S.astroMap[x]).filter(x => x && !isBusy(x) && x.id !== a.id);
  if (!alts.length) alts = rankAlternatives(a);
  alts = alts.slice(0, 3);
  const sh = openSheet(`<div class="col" style="align-items:center;text-align:center">${av(a, 'lg')}<p class="h2">${esc(a.first_name)} abhi busy hain</p>
      <p class="mut">${esc(a.first_name)} is in another chat right now. We can tell you when ${MALE.has(a.id) ? 'he is' : 'she is'} free.</p></div>
    ${isNotifyOn(a.id) ? `<button class="btn2" id="dnot" disabled data-on="1">We'll notify you</button>` : `<button class="btn2" id="dnot">Notify me when free</button>`}
    ${alts.length ? `<p class="sec">Available now</p><div class="col">${alts.map(x => `<div class="astro dalt">${av(x, 'sm')}<div class="grow"><p class="nm">${esc(x.name)}</p><p class="small">${esc(x.spec)} · ${trialOpen() ? 'First chat free' : rupee(rateOf(x)) + '/min'}</p></div><button class="btn3" data-alt="${esc(x.id)}">Chat</button></div>`).join('')}</div>` : ''}
    <button class="link" data-close style="align-self:center">Close</button>`);
  $('[data-close]', sh).onclick = closeSheet;
  $('#dnot', sh).onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    if (b.dataset.on) return;
    try { await api('notify.busy', { astrologer_id: a.id }); setNotifyOn(a.id); b.dataset.on = '1'; b.textContent = "We'll notify you"; toast(`We'll let you know when ${a.first_name} is free`); }
    catch (er) { b.disabled = false; toast(errText(er)); }
  };
  sh.querySelectorAll('[data-alt]').forEach(b => b.onclick = () => { closeSheet(); startSheet(b.dataset.alt, opts); });
}

// ---------- Report a message ----------
const REPORT_REASONS = ['Wrong or misleading answer', 'Scary or fear-based prediction', 'Pushing paid remedies', 'Offensive or inappropriate', 'Something else'];
function reportSheet(messageId) {
  let reason = null;
  const sh = openSheet(`<p class="h2">Report this message</p><p class="mut">Tell us what was wrong. Our team reviews every report.</p>
    <div class="col dq" id="drs">${REPORT_REASONS.map((r, i) => `<button type="button" class="dqopt" data-i="${i}">${esc(r)}</button>`).join('')}</div>
    <textarea id="drx" class="inp dta" rows="2" maxlength="300" placeholder="Add details (optional)" hidden></textarea>
    <button class="btn" id="drgo" disabled>Report</button><button class="link" data-close style="align-self:center">Cancel</button>`);
  $('[data-close]', sh).onclick = closeSheet;
  $('#drs', sh).onclick = e => {
    const b = e.target.closest('.dqopt'); if (!b) return;
    reason = REPORT_REASONS[+b.dataset.i];
    sh.querySelectorAll('#drs .dqopt').forEach(x => x.classList.toggle('on', x === b));
    $('#drx', sh).hidden = reason !== 'Something else'; $('#drgo', sh).disabled = false;
  };
  $('#drgo', sh).onclick = async () => {
    const b = $('#drgo', sh); b.disabled = true; b.textContent = 'Sending…';
    const extra = $('#drx', sh).value.trim();
    try { await api('chat.report', { message_id: messageId, reason: extra ? `${reason}: ${extra}` : reason }); closeSheet(); toast("Reported, we'll review it"); }
    catch (e) { b.disabled = false; b.textContent = 'Report'; toast(errText(e)); }
  };
}

// ---------- horoscope cache (Home card + S13) ----------
// localStorage keeps the last answer per sign + period + local date, so Home paints the line instantly on launch;
// a fresh copy is always fetched in the background. One request per key at a time (Home can re-render meanwhile).
const HORO_KEY = 'zo-horo-cache-v2'; // v2: server horoscopes became per-sign (astro-api v8); drop older cached copies
try { localStorage.removeItem('zo-horo-cache'); } catch {}
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const horoKey = (sign, period) => `${sign}|${period}|${localDay()}`;
function horoCached(sign, period) {
  const c = lsGet(HORO_KEY, null), h = c && typeof c === 'object' ? c[horoKey(sign, period)] : null;
  return h && typeof h === 'object' && typeof h.text === 'string' && h.text ? h : null;
}
function horoStore(sign, period, h) {
  if (!h || typeof h.text !== 'string' || !h.text) return;
  const day = '|' + localDay(), c = lsGet(HORO_KEY, null), out = {};
  if (c && typeof c === 'object') for (const [k, x] of Object.entries(c)) if (k.endsWith(day)) out[k] = x; // drop older days
  out[horoKey(sign, period)] = h; lsSet(HORO_KEY, out);
}
const horoInflight = new Map();
function fetchHoro(sign, period) {
  const k = horoKey(sign, period);
  if (horoInflight.has(k)) return horoInflight.get(k);
  const p = api('horoscope', { sign, period }).then(h => { horoStore(sign, period, h); horoMem.set(sign + '|' + period, h); return h; })
    .finally(() => horoInflight.delete(k));
  horoInflight.set(k, p); return p;
}
const horoMem = new Map(); // fetched this session (fresh)
// Cold start: Home needs `me` before it knows the sign, so ask for the last known sign's horoscope right away,
// in parallel with `me`. Only with a stored session (an anonymous call would 401). Home reuses this request.
const HORO_SIGN = 'zo-horo-sign';
(() => {
  const sign = lsGet(HORO_SIGN, null);
  if (!Number.isInteger(sign) || sign < 0 || sign > 11) return;
  Promise.resolve().then(() => sb.auth.getSession()).then(r => { if (r && r.data && r.data.session) fetchHoro(sign, 'today').catch(() => {}); }).catch(() => {});
})();

// ---------- S10 home (home2: ZO Play "Astro Center" look) ----------
const PRED_KEY = 'zo-preds-cache';
const uid = () => S.profile?.user_id || null;
// Last predictions.list answer for this user (localStorage), so the predicted-window card paints with Home.
function predCache(list) {
  if (list === undefined) { const c = lsGet(PRED_KEY, null); return c && c.uid && c.uid === uid() && Array.isArray(c.list) ? c.list : []; }
  if (uid()) lsSet(PRED_KEY, { uid: uid(), list: list.filter(x => x && !x.outcome && x.window_to).slice(0, 20) });
}
function nextPred(list) {
  const now = new Date(); now.setHours(0, 0, 0, 0);
  return (list || []).filter(x => x && !x.outcome && x.window_to && new Date(x.window_to) >= now).sort((x, y) => String(x.window_from).localeCompare(String(y.window_from)))[0] || null;
}
function predHtml(up) {
  const a = S.astroMap[up.astrologer_id];
  const open = up.window_from && new Date(up.window_from) <= new Date();
  return `<a class="card col dpred" href="#/predictions"><div class="row"><span class="tag ${open ? 'g' : 'm'}">${open ? 'WINDOW OPEN NOW' : 'NEXT PREDICTED WINDOW'}</span><span class="grow"></span><span class="small">${esc(up.area || '')}</span></div>
        <p class="h2">${esc(fmtD(up.window_from))} – ${esc(fmtD(up.window_to))}</p><p class="mut dclamp">${esc(up.text || '')}</p>
        <div class="row">${a ? av(a, 'sm', false) : ''}<p class="small grow">${a ? `Predicted by ${esc(a.first_name)}` : 'Saved prediction'}</p><span class="gold small">View all ›</span></div></a>`;
}

// Zodiac art: cropped from ZO Play's own sign picker (web/img/zod/<0-11>.webp, index = rashi number).
const zodImg = (i, cls = '') => `<img class="${cls}" src="img/zod/${Number(i) || 0}.webp" alt="" decoding="async">`;
const zodSvg = () => { // no birth details yet: a starry wheel of all 12 glyphs
  const g = GLYPH.map((x, i) => { const a = (i * 30 - 90) * Math.PI / 180; return `<text x="${(50 + 34 * Math.cos(a)).toFixed(1)}" y="${(50 + 34 * Math.sin(a) + 3.5).toFixed(1)}">${x}\uFE0E</text>`; }).join('');
  return `<svg viewBox="0 0 100 100" class="h2z-wheel" aria-hidden="true"><circle cx="50" cy="50" r="47" fill="#14062A" stroke="#D9CFF0" stroke-width="1.2"/><circle cx="50" cy="50" r="24" fill="none" stroke="#F5B53F" stroke-opacity=".5" stroke-dasharray="2 3"/>
    <g fill="#FFE7BF" font-size="9" text-anchor="middle">${g}</g><text x="50" y="58" fill="#F5B53F" font-size="22" font-weight="800" text-anchor="middle">?</text>
    <g fill="#fff">${[[20, 22], [80, 26], [74, 80], [24, 76], [50, 12], [88, 52]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r=".9"/>`).join('')}</g></svg>`;
};
const PENCIL = svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>');
const CLOCK = svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>');
const CHEV = svg('<path d="M6 9l6 6 6-6"/>');
const VERIFIED = '<svg viewBox="0 0 24 24" class="h2c-ver" aria-label="Verified"><path fill="#F5B53F" d="M12 1.8l2.4 1.8 3-.2 1 2.8 2.6 1.6-.7 2.9 1.2 2.7-2.2 2 .1 3-2.9.7-1.6 2.6-2.9-.9L12 22.2l-2.4-1.8-2.9.9-1.6-2.6-2.9-.7.1-3-2.2-2 1.2-2.7-.7-2.9 2.6-1.6 1-2.8 3 .2z"/><path d="M7.8 12.3l2.8 2.8 5.6-5.8" fill="none" stroke="#3A1468" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// Lucky colour names (Hinglish or English) to a swatch; anything else falls back to a CSS colour name, then gold.
const COLORS = { hara: '#2FBF5B', harā: '#2FBF5B', lal: '#E53935', peela: '#F7D23A', pila: '#F7D23A', neela: '#3D7BFF', nila: '#3D7BFF', safed: '#FFFFFF', kala: '#222', kaala: '#222', gulabi: '#FF7AB6', narangi: '#FF8A2A', santri: '#FF8A2A', baingani: '#9B4DFF', jamuni: '#7E3FD0', aasmani: '#7CC8FF', asmani: '#7CC8FF', bhura: '#8B5A2B', sunehra: '#F5B53F', sunahra: '#F5B53F', chandi: '#C9CCD6', maroon: '#7A1F2B', seafoam: '#7EE2C8', taupe: '#8B7D6B', cream: '#F4E6C3' };
function swatch(name) {
  const k = String(name || '').trim().toLowerCase();
  if (COLORS[k]) return COLORS[k];
  if (/^[a-z]{3,20}$/.test(k) && window.CSS && CSS.supports && CSS.supports('color', k)) return k;
  return '#F5B53F';
}
const hashN = s => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
// Luck meter: the horoscope's own score when it sends one; else a stable daily number per user + date (40-90),
// nudged by today's area scores so a good day reads higher.
function luckOf(h) {
  const own = Number(h?.luck ?? h?.luck_score ?? h?.score);
  if (Number.isFinite(own) && own > 0) return Math.max(5, Math.min(99, Math.round(own <= 5 ? own * 20 : own <= 10 ? own * 10 : own)));
  const base = 40 + hashN(`${uid() || 'guest'}|${localDay()}`) % 51;
  const sc = h && h.scores ? Object.values(h.scores).map(Number).filter(Number.isFinite) : [];
  if (!sc.length) return base;
  const m = sc.reduce((s, x) => s + x, 0) / sc.length; // 1..5
  return Math.max(40, Math.min(95, Math.round(base * 0.5 + (40 + (m - 1) * 13.75) * 0.5)));
}
const firstTime = t => String(t || '').split(/\s+to\s+|\s*[-–]\s*/i)[0].trim();
function luckHtml(h) {
  if (!h) return `<div class="h2z-luck" aria-busy="true"><span>Luck meter</span><i class="h2z-bar"><b class="dskel"></b></i><em class="h2z-pct"><span class="dskel"></span></em></div>`;
  const n = luckOf(h);
  return `<div class="h2z-luck"><span>Luck meter</span><i class="h2z-bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${n}" aria-label="Luck meter ${n}%"><b style="width:${n}%"></b></i><em class="h2z-pct">${n}%</em></div>`;
}
function chipsHtml(h) {
  if (!h) return '<span class="h2z-chip sk"><span class="dskel"></span></span><span class="h2z-chip sk"><span class="dskel"></span></span><span class="h2z-chip sk"><span class="dskel"></span></span>';
  return `<span class="h2z-chip" title="Lucky colour"><i class="h2z-sw" style="background:${esc(swatch(h.lucky_color))}"></i>${esc(h.lucky_color || '—')}</span>
    <span class="h2z-chip" title="Lucky number"><b>${esc(h.lucky_number ?? '—')}</b>Number</span>
    <span class="h2z-chip" title="Lucky time ${esc(h.lucky_time || '')}">${CLOCK}${esc(firstTime(h.lucky_time) || '—')}</span>`;
}
function zodiacCard(p, moon, h) {
  if (!p.chart) return `<section class="h2z" id="dzod"><div class="h2z-l"><p class="h2z-sign">YOUR ZODIAC</p><p class="h2z-dob">Add your birth details to see your sign, luck meter and lucky colour for today.</p>
      <a class="h2z-cta" href="#/onboard">Add birth details <span aria-hidden="true">›</span></a></div>
    <div class="h2z-r"><div class="h2z-art">${zodSvg()}</div><button class="h2z-chg" id="dzchg" type="button">Change ${CHEV}</button></div></section>`;
  return `<section class="h2z" id="dzod"><div class="h2z-l">
      <div class="h2z-top"><p class="h2z-sign${RASHI[moon].length > 7 ? ' xs' : RASHI[moon].length > 6 ? ' sm' : ''}" aria-label="${esc(`${RASHI[moon]} rashi (${RASHI_EN[moon]})`)}">${esc(RASHI[moon].toUpperCase())}</p><span class="h2z-meta"><span class="h2z-en">${esc(RASHI_EN[moon])}</span>${p.dob ? `<span class="h2z-dob">${esc(fmtD(p.dob))}</span>` : ''}</span><button class="h2z-edit" id="dzedit" type="button" aria-label="Edit birth details">${PENCIL}</button></div>
      <div id="dzluck">${luckHtml(h)}</div>
      <div class="h2z-chips" id="hL"${h ? '' : ' aria-busy="true" aria-label="Loading horoscope"'}>${chipsHtml(h)}</div>
      <a class="h2z-cta" href="#/horoscope/${moon}">Read Your Horoscope <span aria-hidden="true">›</span></a></div>
    <div class="h2z-r"><div class="h2z-art">${zodImg(moon)}</div><button class="h2z-chg" id="dzchg" type="button" aria-haspopup="dialog">Change ${CHEV}</button></div></section>`;
}
function signSheet(cur) {
  const sh = openSheet(`<p class="h2z-sh">SELECT YOUR ZODIAC</p><div class="h2z-grid">${RASHI_EN.map((n, i) => `<button type="button" class="h2z-pick${i === cur ? ' on' : ''}" data-z="${i}"><span class="h2z-pi">${zodImg(i)}${i === cur ? '<i class="h2z-ok" aria-label="Your sign">✓</i>' : ''}</span><b>${esc(RASHI[i].toUpperCase())}</b><small>${esc(n)}</small></button>`).join('')}</div>
    <p class="small" style="text-align:center">Tap a sign to read its horoscope for today.</p>`);
  sh.classList.add('h2z-sheet');
  sh.querySelectorAll('[data-z]').forEach(b => b.onclick = () => { closeSheet(); go('#/horoscope/' + b.dataset.z); });
}

// Astrologer cards: every card is one full-bleed scene. ZO Play's illustrated scenes where we have them
// (web/img/scene/<id>.jpg); otherwise a feathered cut-out portrait (web/img/cut/<id>.webp) standing in front of a
// themed illustrated backdrop (inline SVG: sky, glows, bokeh, silhouettes). Meera only has a soft photo, so she sits
// smaller inside a lit gold arch with coins and diyas in front, which keeps the softness out of focus.
const SCENES = { aarohi: { pos: '32% 0' }, vishnu: { pos: '50% 0' }, neha: { pos: '34% 0' } };
const CUTS = { komal: 'l', rhea: 'c', jyotish: 'c' }, ARCH = new Set(['meera']);
const themeOf = a => { const f = famOf(a), t = `${a.spec} ${(a.areas || []).join(' ')}`; return f === 'tarot' ? 'tarot' : f === 'vedic' ? 'vedic' : /money|business/i.test(t) ? 'money' : /career|job/i.test(t) ? 'career' : /family/i.test(t) ? 'family' : 'love'; };
const CAT_IC = {
  love: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="currentColor"/>',
  family: '<path d="M4 11l8-7 8 7v9H4z"/><path d="M12 17.5s-3-1.8-3-4a1.6 1.6 0 0 1 3-.9 1.6 1.6 0 0 1 3 .9c0 2.2-3 4-3 4z" fill="currentColor"/>',
  career: '<rect x="3.5" y="7.5" width="17" height="12" rx="2"/><path d="M9 7.5V5.5h6v2M3.5 12.5h17"/>',
  money: '<circle cx="12" cy="12" r="8.5"/><path d="M9 8h6M9 11h6M13 8c2.5 0 2.5 5 0 5H9l5 4"/>',
  vedic: '<circle cx="12" cy="12" r="2.5"/><path d="M12 3.5c2 2.5 2 4.5 0 6-2-1.5-2-3.5 0-6zM12 20.5c2-2.5 2-4.5 0-6-2 1.5-2 3.5 0 6zM3.5 12c2.5-2 4.5-2 6 0-1.5 2-3.5 2-6 0zM20.5 12c-2.5-2-4.5-2-6 0 1.5 2 3.5 2 6 0z"/>',
  tarot: '<rect x="5" y="4" width="10" height="15" rx="1.5" transform="rotate(-10 10 11.5)"/><rect x="9" y="5" width="10" height="15" rx="1.5" transform="rotate(8 14 12.5)"/><path d="M14 10.5l.8 1.6 1.7.3-1.2 1.2.3 1.7-1.6-.8-1.6.8.3-1.7-1.2-1.2 1.7-.3z" fill="currentColor"/>',
};
const catIcon = t => `<svg viewBox="0 0 24 24" aria-hidden="true">${CAT_IC[t] || CAT_IC.love}</svg>`;
const catLabel = a => String(a.spec || (a.areas || [])[0] || 'Astrology').replace(/\s+and\s+/gi, ' & ').replace(/,\s*([^,]+)$/, ' & $1').toUpperCase();
const expertLine = a => `Verified ${String(a.spec || 'Astro').split(/\s+and\s+|,|\s/)[0]} Expert`;
// Themed illustrated backdrop (inline SVG, no assets). Returns [back, front]: the front layer sits over the portrait
// (bokeh, sparkles, coins, diyas) so the person reads as standing inside the scene, not pasted on it.
function sceneArt(t, seed) {
  let r = hashN(seed); const rnd = () => ((r = Math.imul(r ^ (r >>> 15), 2246822507) >>> 0) % 1000) / 1000;
  const id = `s${hashN(seed) % 1e6}`, f = n => n.toFixed(1);
  const stars = (n, y1, o = 1) => Array.from({ length: n }, () => `<circle cx="${f(rnd() * 300)}" cy="${f(rnd() * y1)}" r="${f(0.4 + rnd() * 1.3)}" opacity="${(o * (0.35 + rnd() * 0.65)).toFixed(2)}"/>`).join('');
  const bokeh = (n, col, x0, x1, y0, y1, r0, r1) => Array.from({ length: n }, () => `<circle cx="${f(x0 + rnd() * (x1 - x0))}" cy="${f(y0 + rnd() * (y1 - y0))}" r="${f(r0 + rnd() * (r1 - r0))}" fill="url(#${id}${col})" opacity="${(0.45 + rnd() * 0.5).toFixed(2)}"/>`).join('');
  const glow = (k, c) => `<radialGradient id="${id}${k}"><stop offset="0" stop-color="${c}" stop-opacity=".95"/><stop offset=".45" stop-color="${c}" stop-opacity=".45"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`;
  const sparkle = (x, y, s, c = '#FFF4C8') => `<path d="M${x} ${y - s}Q${x} ${y} ${x + s} ${y}Q${x} ${y} ${x} ${y + s}Q${x} ${y} ${x - s} ${y}Q${x} ${y} ${x} ${y - s}z" fill="${c}"/>`;
  const coin = (x, y, rr, rot = 0) => `<g transform="translate(${f(x)} ${f(y)}) rotate(${rot})"><ellipse rx="${rr}" ry="${f(rr * 0.92)}" fill="url(#${id}coin)" stroke="#FFF0B0" stroke-width="1.4"/><ellipse rx="${f(rr * 0.7)}" ry="${f(rr * 0.64)}" fill="none" stroke="#B57A10" stroke-width="1.2" opacity=".7"/><text y="${f(rr * 0.36)}" font-size="${f(rr * 1.05)}" font-weight="800" fill="#8A5600" text-anchor="middle" font-family="system-ui,sans-serif">₹</text></g>`;
  const stack = (x, y, n, rr) => Array.from({ length: n }, (_, i) => `<ellipse cx="${x}" cy="${y - i * 5.2}" rx="${rr}" ry="${f(rr * 0.34)}" fill="${i % 2 ? '#E9A62C' : '#F7C24A'}" stroke="#8A5A10" stroke-width=".8"/>`).join('') + `<ellipse cx="${x}" cy="${y - (n - 1) * 5.2}" rx="${rr}" ry="${f(rr * 0.34)}" fill="#FFD866" stroke="#FFF0B0" stroke-width="1"/>`;
  const diya = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><circle cy="-22" r="30" fill="url(#${id}flame)"/><path d="M0 -38C6 -28 7 -20 0 -14C-7 -20 -6 -28 0 -38z" fill="#FFE27A"/><path d="M0 -31C3 -25 3 -20 0 -17C-3 -20 -3 -25 0 -31z" fill="#FFF8E0"/><path d="M-26 -12C-18 6 18 6 26 -12C14 -8 -14 -8 -26 -12z" fill="#C4561A"/><path d="M-26 -12C-14 -8 14 -8 26 -12C24 -15 -24 -15 -26 -12z" fill="#F08A3A"/><path d="M-16 -3h32" stroke="#FFC46B" stroke-width="1.4" opacity=".7"/></g>`;
  const wheel = (cx, cy, R, op = 0.5) => `<g fill="none" stroke="#FFD27A" stroke-opacity="${op}"><circle cx="${cx}" cy="${cy}" r="${R}" stroke-width="1.6"/><circle cx="${cx}" cy="${cy}" r="${R * 0.74}"/><circle cx="${cx}" cy="${cy}" r="${R * 0.32}"/>${Array.from({ length: 12 }, (_, i) => { const a = i * Math.PI / 6; return `<path d="M${f(cx + R * 0.32 * Math.cos(a))} ${f(cy + R * 0.32 * Math.sin(a))}L${f(cx + R * Math.cos(a))} ${f(cy + R * Math.sin(a))}"/>`; }).join('')}</g>
    <g fill="#FFE2A0" fill-opacity="${op + 0.2}" font-size="${f(R * 0.19)}" text-anchor="middle" font-family="system-ui,sans-serif">${GLYPH.map((g, i) => { const a = (i * 30 + 15) * Math.PI / 180; return `<text x="${f(cx + R * 0.87 * Math.cos(a))}" y="${f(cy + R * 0.87 * Math.sin(a) + R * 0.07)}">${g}︎</text>`; }).join('')}</g>`;
  const defs = `<defs>${glow('w', '#FFD9A0')}${glow('g', '#FFC24D')}${glow('p', '#E68BFF')}${glow('b', '#9FD0FF')}${glow('o', '#FF9A4D')}${glow('flame', '#FFB23D')}
    <radialGradient id="${id}coin" cx=".38" cy=".32"><stop offset="0" stop-color="#FFF4B8"/><stop offset=".5" stop-color="#F8C440"/><stop offset="1" stop-color="#C8860E"/></radialGradient></defs>`;
  let back = '', front = '';
  if (t === 'career') {
    const win = (x, y, w, h) => { let s = ''; for (let yy = y + 6; yy < 330; yy += 9) for (let xx = x + 4; xx < x + w - 4; xx += 7) if (rnd() > 0.45) s += `<rect x="${xx}" y="${yy}" width="3" height="4" fill="#FFD27A" opacity="${(0.4 + rnd() * 0.6).toFixed(2)}"/>`; return s; };
    const far = [[0, 214, 26], [24, 196, 22], [44, 224, 30], [72, 188, 18], [88, 206, 26], [196, 202, 24], [218, 180, 20], [236, 210, 28], [262, 192, 22], [282, 216, 20]];
    const near = [[-4, 240, 40], [34, 222, 30], [62, 252, 34], [210, 232, 30], [238, 214, 26], [262, 246, 42]];
    back = `<linearGradient id="${id}sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2A0C58"/><stop offset=".3" stop-color="#7A2A92"/><stop offset=".55" stop-color="#E25C5A"/><stop offset=".72" stop-color="#FFAE4A"/><stop offset="1" stop-color="#FFC870"/></linearGradient>
      <rect width="300" height="360" fill="url(#${id}sky)"/><g fill="#fff">${stars(18, 90, 0.8)}</g>
      <circle cx="232" cy="196" r="120" fill="url(#${id}g)" opacity=".85"/><circle cx="232" cy="196" r="38" fill="#FFF0C0"/><circle cx="232" cy="196" r="31" fill="#FFE08A"/>
      <g fill="#FFC3A0" opacity=".35"><ellipse cx="70" cy="150" rx="70" ry="9"/><ellipse cx="250" cy="138" rx="60" ry="7"/><ellipse cx="190" cy="168" rx="48" ry="5"/></g>
      <g fill="none" stroke="#3A1450" stroke-width="1.6" stroke-linecap="round" opacity=".7"><path d="M196 92q5-5 10 0q5-5 10 0"/><path d="M226 74q4-4 8 0q4-4 8 0"/><path d="M60 104q4-4 8 0q4-4 8 0"/></g>
      <g fill="#8A3A86" opacity=".75">${far.map(([x, y, w]) => `<rect x="${x}" y="${y}" width="${w}" height="${360 - y}"/>`).join('')}<path d="M226 180l2-22 2 22z"/></g>
      <g fill="#3A1250">${near.map(([x, y, w]) => `<rect x="${x}" y="${y}" width="${w}" height="${360 - y}"/>`).join('')}<path d="M248 214l5-18 5 18z"/></g>
      ${near.map(([x, y, w]) => win(x, y, w)).join('')}
      ${bokeh(9, 'g', 150, 300, 150, 300, 6, 16)}${bokeh(5, 'w', 0, 120, 160, 300, 5, 12)}`;
    front = `${bokeh(5, 'g', 210, 300, 40, 220, 3, 9)}${sparkle(272, 58, 7)}${sparkle(30, 70, 5)}${sparkle(286, 132, 4)}`;
  } else if (t === 'money') {
    const garland = Array.from({ length: 15 }, (_, i) => { const x = 8 + i * 20.4, y = 18 + Math.sin(i / 14 * Math.PI) * 26; return `<circle cx="${f(x)}" cy="${f(y)}" r="7.5" fill="${i % 2 ? '#FF9F1C' : '#FFC93C'}"/><circle cx="${f(x)}" cy="${f(y)}" r="3.6" fill="${i % 2 ? '#E2700A' : '#F2A20C'}"/>`; }).join('');
    back = `<radialGradient id="${id}bg" cx=".42" cy=".36" r=".8"><stop offset="0" stop-color="#FFE08A"/><stop offset=".22" stop-color="#F0A030"/><stop offset=".5" stop-color="#9A2E6A"/><stop offset=".8" stop-color="#3A0E52"/><stop offset="1" stop-color="#1C0634"/></radialGradient>
      <rect width="300" height="360" fill="url(#${id}bg)"/><g fill="#FFF3C8">${stars(20, 360, 0.7)}</g>
      ${wheel(128, 138, 112, 0.28)}
      <g stroke="#7A3A00" stroke-width="1.2" fill="none" opacity=".8"><path d="M0 14Q150 70 300 14"/></g><g>${garland}</g>
      ${bokeh(12, 'g', 0, 300, 60, 330, 5, 16)}
      ${coin(254, 86, 15, -12)}${coin(274, 128, 12, 14)}${coin(232, 134, 11, 6)}${coin(36, 96, 11, 10)}${coin(18, 140, 8, -8)}`;
    front = `${stack(238, 262, 7, 22)}${stack(276, 268, 4, 18)}${coin(258, 214, 15, 8)}${diya(36, 206, 0.72)}${diya(272, 182, 0.6)}
      ${bokeh(5, 'g', 160, 300, 160, 270, 3, 8)}${sparkle(214, 62, 7)}${sparkle(62, 52, 5)}${sparkle(286, 176, 5)}`;
  } else if (t === 'tarot') {
    const card = (x, y, rot, sym, fill) => `<g transform="translate(${x} ${y}) rotate(${rot})"><rect x="-27" y="-42" width="54" height="84" rx="6" fill="${fill}" stroke="#FFD27A" stroke-width="2.2"/><rect x="-21" y="-36" width="42" height="72" rx="4" fill="none" stroke="#FFD27A" stroke-opacity=".6"/>${sym}</g>`;
    back = `<radialGradient id="${id}bg" cx=".55" cy=".35" r=".85"><stop offset="0" stop-color="#C46BFF"/><stop offset=".35" stop-color="#6A20B8"/><stop offset=".7" stop-color="#2E0C66"/><stop offset="1" stop-color="#140434"/></radialGradient>
      <rect width="300" height="360" fill="url(#${id}bg)"/><g fill="#fff">${stars(46, 360)}</g>
      <g stroke="#E8D2FF" stroke-opacity=".45" stroke-width=".8" fill="none"><path d="M20 120L48 96 78 108 96 78M236 260L262 236 290 248"/></g><g fill="#fff"><circle cx="20" cy="120" r="1.8"/><circle cx="48" cy="96" r="1.8"/><circle cx="78" cy="108" r="1.8"/><circle cx="96" cy="78" r="2"/></g>
      <circle cx="248" cy="70" r="80" fill="url(#${id}p)" opacity=".8"/><path d="M262 34a40 40 0 1 0 22 70 32 32 0 1 1-22-70z" fill="#FFF0D0"/><path d="M262 34a40 40 0 1 0 22 70 32 32 0 1 1-22-70z" fill="none" stroke="#FFD27A" stroke-opacity=".6" stroke-width="1.5"/>
      <g fill="#C78BFF" opacity=".35"><ellipse cx="60" cy="300" rx="110" ry="30"/><ellipse cx="250" cy="320" rx="100" ry="26"/></g>
      ${card(238, 196, -16, `<circle cy="-4" r="11" fill="#FFD27A"/><g stroke="#FFD27A" stroke-width="2">${Array.from({ length: 8 }, (_, i) => { const a = i * Math.PI / 4; return `<path d="M${f(15 * Math.cos(a))} ${f(-4 + 15 * Math.sin(a))}L${f(20 * Math.cos(a))} ${f(-4 + 20 * Math.sin(a))}"/>`; }).join('')}</g>`, '#3A1270')}
      ${card(270, 214, 14, `<path d="M4 -16a13 13 0 1 0 8 22 10 10 0 1 1-8-22z" fill="#FFD27A"/>`, '#4B1A8E')}
      ${bokeh(10, 'p', 0, 300, 120, 330, 5, 15)}`;
    front = `${card(30, 250, -10, `<path d="M0 -15l4.4 9 10 1.4-7.2 7 1.7 9.9L0 7.6-8.9 12.3l1.7-9.9-7.2-7 10-1.4z" fill="#FFD27A"/>`, '#4A1690')}
      ${bokeh(6, 'p', 200, 300, 40, 260, 3, 8)}${sparkle(208, 40, 7)}${sparkle(40, 50, 6)}${sparkle(288, 150, 5)}${sparkle(76, 170, 4)}`;
  } else if (t === 'vedic') {
    const temple = (x, base, s, col) => `<g transform="translate(${x} ${base}) scale(${s})" fill="${col}"><path d="M-46 0V-40h92V0z"/><path d="M-34 -40C-30 -80 -14 -112 0 -132C14 -112 30 -80 34 -40z"/><path d="M-60 -40C-58 -56 -50 -66 -42 -70C-36 -62 -34 -52 -34 -40zM60 -40C58 -56 50 -66 42 -70C36 -62 34 -52 34 -40z"/><path d="M0 -132V-150" stroke="${col}" stroke-width="2"/><path d="M0 -150l18 5-18 6z" fill="#E2462A"/><circle cy="-134" r="4"/><path d="M-12 0V-22a12 12 0 0 1 24 0V0z" fill="#FFB347" opacity=".85"/></g>`;
    back = `<linearGradient id="${id}sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1A0630"/><stop offset=".28" stop-color="#5A1A5A"/><stop offset=".5" stop-color="#C2482E"/><stop offset=".66" stop-color="#F49040"/><stop offset="1" stop-color="#FFC070"/></linearGradient>
      <rect width="300" height="360" fill="url(#${id}sky)"/><g fill="#fff">${stars(50, 200)}</g>
      ${wheel(150, 128, 104, 0.32)}
      <circle cx="150" cy="250" r="150" fill="url(#${id}o)" opacity=".55"/>
      ${temple(262, 300, 1.25, '#3A0E2A')}${temple(30, 300, 0.95, '#4A1430')}<path d="M0 300h300v60H0z" fill="#2A0820"/>
      ${bokeh(10, 'o', 0, 300, 180, 320, 5, 14)}`;
    front = `${diya(24, 318, 0.8)}${diya(276, 318, 0.8)}${bokeh(5, 'g', 0, 300, 40, 220, 3, 7)}${sparkle(40, 56, 6)}${sparkle(262, 46, 7)}${sparkle(286, 120, 4)}`;
  } else {
    back = `<g fill="#fff">${stars(40, 360)}</g>${wheel(150, 130, 104, 0.4)}${bokeh(10, 'w', 0, 300, 150, 330, 5, 14)}`;
    front = `${sparkle(262, 50, 7)}${sparkle(40, 60, 5)}`;
  }
  const svg = (cls, body) => `<svg class="${cls}" viewBox="0 0 300 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${body}</svg>`;
  return [svg('h2c-art', defs + back), front ? svg('h2c-fg', defs.replace(/id="s/g, 'id="f').replace(/url\(#s/g, 'url(#f') + front.replace(/url\(#s/g, 'url(#f')) : ''];
}
const priceTag = a => { const m = chatMode(a); return m === 'trial' ? '<span class="h2c-tag free">FIRST CHAT<b>FREE</b></span>' : m === 'pass' ? `<span class="h2c-tag pass">ZO PASS<b>${passMins()} min</b></span>` : `<span class="h2c-tag">${esc(rupee(rateOf(a)))}<b>/min</b></span>`; };
function headline(q) {
  const w = String(q || '').trim().toUpperCase().split(/\s+/).filter(Boolean), cut = Math.max(1, Math.floor(w.length / 2));
  const len = w.join(' ').length, size = len <= 16 ? 'xl' : len <= 24 ? 'l' : len <= 32 ? 'm' : 's';
  return `<span class="h2c-q ${size}"><span>${esc(w.slice(0, cut).join(' '))}</span> <em>${esc(w.slice(cut).join(' '))}</em></span>`;
}
function carouselList() {
  const rec = recommendedAstro();
  const rest = S.astros.filter(a => a && a.active !== false && a.id !== rec?.id).sort((x, y) => (isBusy(x) - isBusy(y)) || ((x.sort ?? 99) - (y.sort ?? 99)));
  if (!rec) return rest;
  return isBusy(rec) ? [...rest, rec] : [rec, ...rest];
}
function astroCard(a, i) {
  const t = themeOf(a), sc = SCENES[a.id], q = (a.asks || [])[0] || `${a.first_name} se poochiye`, busy = isBusy(a);
  const photo = sc ? `<img class="h2c-blur" src="img/scene/${esc(a.id)}.jpg" alt="" aria-hidden="true"><img class="h2c-scene" src="img/scene/${esc(a.id)}.jpg" alt="" style="object-position:${sc.pos}"${i ? ' loading="lazy"' : ''}>`
    : (() => { const [bg, fg] = sceneArt(t, a.id), lazy = i > 1 ? ' loading="lazy"' : '';
      const fig = ARCH.has(a.id) ? `<span class="h2c-arch"><img src="img/hd/${esc(a.id)}.jpg" alt=""${lazy}></span>`
        : CUTS[a.id] ? `<img class="h2c-cut ${CUTS[a.id]}" src="img/cut/${esc(a.id)}.webp" alt=""${lazy}>`
        : `<span class="h2c-arch"><img src="img/${esc(a.id)}.jpg" alt=""${lazy}></span>`;
      return `${bg}<span class="h2c-halo"></span>${fig}${fg}`; })();
  return `<button type="button" class="h2c t-${t}${sc ? ' has-scene' : ARCH.has(a.id) || !CUTS[a.id] ? ' has-arch' : ' has-cut'}${busy ? ' busy' : ''}" data-ca="${esc(a.id)}" aria-label="${esc(`${a.name}: ${q}${busy ? ' (busy)' : ''}`)}">
    ${photo}<span class="h2c-shade"></span>
    <span class="h2c-cat">${catIcon(t)}${esc(catLabel(a))}</span>
    ${busy ? '<span class="h2c-busy"><b>Busy right now</b><small>Tap for notify me or another astrologer</small></span>' : ''}
    <span class="h2c-btm">${headline(q)}
      <span class="h2c-plate"><span class="grow"><span class="nm${a.name.length > 18 ? ' long xlong' : a.name.length > 13 ? ' long' : ''}">${esc(a.name)} ${VERIFIED}</span><span class="sub"><i class="hc-dot${busy ? ' busy' : ''}"></i>${esc(expertLine(a))}</span></span>${priceTag(a)}</span></span></button>`;
}
const carouselHtml = list => `<div class="h2car" id="dcar" role="list">${list.map(astroCard).join('')}</div>${list.length > 1 ? `<div class="h2dots" id="dcdots" aria-hidden="true">${list.map((_, i) => `<i${i ? '' : ' class="on"'}></i>`).join('')}</div>` : ''}`;

// Explore more tiles: gradient + inline art + label, with a small ribbon like ZO Play.
const TILE_ART = {
  tarot: '<g transform="translate(60 44)"><rect x="-34" y="-30" width="34" height="52" rx="5" fill="#5B1E9A" stroke="#FFD27A" stroke-width="2" transform="rotate(-18)"/><rect x="-17" y="-34" width="34" height="52" rx="5" fill="#7B2CC4" stroke="#FFD27A" stroke-width="2"/><rect x="0" y="-30" width="34" height="52" rx="5" fill="#5B1E9A" stroke="#FFD27A" stroke-width="2" transform="rotate(18)"/><path d="M0 -16l4 8 9 1-6.5 6 1.6 9L0 3.6-8.1 8l1.6-9L-13-7l9-1z" fill="#FFD27A"/></g>',
  kundli: '<g fill="none" stroke="#FFD27A" stroke-width="1.8"><rect x="28" y="12" width="64" height="64" transform="rotate(0)"/><path d="M28 12l64 64M92 12L28 76M60 12l32 32-32 32-32-32z"/></g><circle cx="60" cy="44" r="5" fill="#FFE7A0"/>',
  pass: '<g transform="translate(60 46)"><path d="M-30 14l-6-30 18 14L0 -24l18 26 18-14-6 30z" fill="#FFC53D" stroke="#FFF1B8" stroke-width="2" stroke-linejoin="round"/><rect x="-30" y="16" width="60" height="9" rx="3" fill="#FFB020"/><circle cx="0" cy="-26" r="4" fill="#FF5DA2"/></g>',
};
function tilesHtml(moon) {
  const w = S.wallet || {}, passPrice = Number(S.meta.pricing?.pass) || 199, tarotPrice = Number(S.meta.pricing?.tarot) || 49;
  const tarotRib = passOn() && w.pass_tarot > 0 ? 'PASS' : !w.free_tarot_used ? 'FREE' : rupee(tarotPrice);
  const t = [
    ['#/tarot', 't-tarot', TILE_ART.tarot, 'Tarot Reading', 'Pick 3 cards', tarotRib],
    ['#/kundli', 't-kundli', TILE_ART.kundli, 'Your Kundli', 'Chart, dasha, dosh', 'FREE'],
    ['#/horoscope' + (S.profile?.chart ? '/' + moon : ''), 't-horo', null, 'Daily Horoscope', 'Today · Tomorrow · Week', 'FREE'],
    ['#/pass', 't-pass', TILE_ART.pass, 'Zo Pass', passOn() ? `${Number(w.pass_minutes) || 0} min · ${Number(w.pass_tarot) || 0} Tarot left` : '30 days of chat + Tarot', passOn() ? 'ACTIVE' : rupee(passPrice)],
  ];
  return `<div class="h2tiles">${t.map(([href, cls, art, label, sub, rib]) => `<a class="h2t ${cls}" href="${href}"><span class="h2t-rib">${esc(rib)}</span>
    <span class="h2t-art">${art ? `<svg viewBox="0 0 120 88" aria-hidden="true">${art}</svg>` : `<span class="h2t-z">${zodImg(S.profile?.chart ? moon : 0)}</span>`}</span>
    <span class="h2t-l">${esc(label)}</span><span class="h2t-s">${esc(sub)}</span></a>`).join('')}</div>`;
}

R.home = async () => {
  const p = S.profile, c = p.chart || {}, moon = Number.isFinite(+c.moonS) ? +c.moonS : 0;
  // Horoscope first: its request goes out before anything else on Home, and a cached copy paints at once.
  const horoP = p.chart ? fetchHoro(moon, 'today') : null, horoHit = p.chart ? (horoMem.get(moon + '|today') || horoCached(moon, 'today')) : null;
  if (horoP) { lsSet(HORO_SIGN, moon); horoP.catch(() => {}); }
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const list = carouselList();
  const v = setView(`<header class="top dhead h2head"><div class="grow"><p class="dhi">Namaste ${esc(firstName())}</p><p class="dsub">${c.rashi ? esc(RASHI[moon]) + ' rashi · ' : ''}${esc(today)}</p></div>
      ${walletPill()}<a class="ibtn dbell" href="#/notifications" aria-label="Notifications${S.unread ? `, ${S.unread} unread` : ''}">${IC.bell}<i class="ddot" id="dbdot" ${S.unread ? '' : 'hidden'}></i></a></header>
  <div class="scroll h2home">
    ${liveCard()}
    ${zodiacCard(p, moon, horoHit)}
    <div class="h2sec"><span>CHAT WITH ASTRO · POWERED BY AI</span><a href="#/astrologers">SEE ALL</a></div>
    <div class="h2carw" id="dhero">${carouselHtml(list)}</div>
    <div id="dpslot"></div>
    <div class="h2sec"><span>EXPLORE MORE <i aria-hidden="true">✦</i></span><b class="h2line" aria-hidden="true"></b></div>
    ${tilesHtml(moon)}
  </div>`);
  // Zodiac card
  const ed = $('#dzedit', v); if (ed) ed.onclick = () => (Z.editBirth ? Z.editBirth() : go('#/onboard/edit'));
  $('#dzchg', v).onclick = () => signSheet(p.chart ? moon : -1);
  // Carousel: tap opens the start-chat sheet with the card's question (busy -> the busy sheet, via startSheet).
  const car = $('#dcar', v), dots = $('#dcdots', v);
  car.onclick = e => { const b = e.target.closest('[data-ca]'); if (!b) return; const a = S.astroMap[b.dataset.ca]; if (a) startSheet(a.id, { question: (a.asks || [])[0] || undefined }); };
  // One card per swipe. Native touch momentum can carry a fast fling past 2-3 cards, so on touch the carousel is
  // driven here: touch-action pan-y leaves vertical page scrolling to the browser, a horizontal drag follows the
  // finger, and on release we glide to the neighbour of the card the swipe began on (or back to it for a short drag).
  // Mouse wheel / trackpad keep native scrolling, held to one card by scroll-snap-stop: always.
  {
    const cards = () => car.children, maxX = () => car.scrollWidth - car.clientWidth;
    const posOf = i => Math.min(cards()[i].offsetLeft - cards()[0].offsetLeft, maxX());
    const idxNow = () => { let best = 0, d = Infinity; for (let k = 0; k < cards().length; k++) { const dd = Math.abs(posOf(k) - car.scrollLeft); if (dd < d) { d = dd; best = k; } } return best; };
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    let t0 = null, want = null, done = 0;
    const settle = () => { clearTimeout(done); want = null; car.classList.remove('drag'); };
    const glide = i => {
      want = i; car.classList.add('drag');
      if (Math.abs(posOf(i) - car.scrollLeft) < 1) return settle();
      car.scrollTo({ left: posOf(i), behavior: smooth ? 'smooth' : 'auto' });
      clearTimeout(done); done = setTimeout(() => { if (want != null) { car.scrollLeft = posOf(want); settle(); } }, 900);
    };
    car.addEventListener('scrollend', () => { if (want != null && !t0 && Math.abs(posOf(want) - car.scrollLeft) < 2) settle(); });
    car.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) { t0 = null; return; }
      const p = e.touches[0], from = want != null ? want : idxNow();
      clearTimeout(done); want = null;
      t0 = { x: p.clientX, y: p.clientY, sx: car.scrollLeft, i: from, t: performance.now(), mode: null, dx: 0 };
    }, { passive: true });
    car.addEventListener('touchmove', e => {
      const p = e.touches[0]; if (!t0 || !p) return;
      const dx = p.clientX - t0.x, dy = p.clientY - t0.y;
      if (!t0.mode && Math.max(Math.abs(dx), Math.abs(dy)) > 6) t0.mode = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (t0.mode !== 'x') return;
      car.classList.add('drag'); t0.dx = dx;
      car.scrollLeft = Math.max(0, Math.min(maxX(), t0.sx - dx));
    }, { passive: true });
    const end = e => {
      if (!t0 || (e.touches && e.touches.length)) return;
      const s = t0; t0 = null; const p = e.changedTouches && e.changedTouches[0];
      if (p) { const dx = p.clientX - s.x, dy = p.clientY - s.y; if (!s.mode && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) s.mode = 'x'; if (s.mode === 'x') s.dx = dx; }
      if (s.mode !== 'x') { if (car.classList.contains('drag')) glide(idxNow()); return; }
      const v = Math.abs(s.dx) / Math.max(1, performance.now() - s.t); // px per ms
      const step = Math.abs(s.dx) > 40 || (Math.abs(s.dx) > 12 && v > 0.3) ? (s.dx < 0 ? 1 : -1) : 0;
      glide(Math.max(0, Math.min(cards().length - 1, s.i + step)));
    };
    car.addEventListener('touchend', end, { passive: true }); car.addEventListener('touchcancel', end, { passive: true });
  }
  if (dots) {
    let raf = 0;
    car.addEventListener('scroll', () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; const first = car.firstElementChild; if (!first) return; const step = (first.nextElementSibling ? first.nextElementSibling.offsetLeft - first.offsetLeft : 0) || first.getBoundingClientRect().width + 14; const i = Math.round(car.scrollLeft / step); dots.querySelectorAll('i').forEach((d, k) => d.classList.toggle('on', k === i)); }); }, { passive: true });
  }
  // Predicted window: fixed slot below the carousel, painted at once from the last known list, updated in place.
  const pslot = $('#dpslot', v);
  const paintPred = up => { const html = up ? predHtml(up) : ''; if (pslot.dataset.k !== html) { pslot.dataset.k = html; pslot.innerHTML = html; } };
  const cachedUp = nextPred(predCache());
  // First launch (no cached list) for a user with a chart: reserve the slot with a shimmer so the card doesn't push content down.
  if (!cachedUp && p.chart && !lsGet(PRED_KEY, null)) { pslot.dataset.k = 'skel'; pslot.innerHTML = '<div class="card col dpred dpskel" aria-busy="true" aria-label="Loading predictions"><span class="dskel" style="width:45%"></span><span class="dskel" style="width:70%;height:18px"></span><span class="dskel" style="width:90%"></span></div>'; }
  else paintPred(cachedUp);
  api('predictions.list').then(r => {
    const list2 = Array.isArray(r?.predictions) ? r.predictions : [];
    predCache(list2);
    if (pslot.isConnected) paintPred(nextPred(list2));
  }).catch(() => { if (pslot.dataset.k === 'skel') paintPred(null); });
  // Horoscope-driven parts of the zodiac card (luck meter, lucky chips) update in place: same boxes, no jump.
  if (horoP) horoP.then(h => {
    const l = $('#hL', v), m = $('#dzluck', v); if (!l || !m) return;
    const ch = chipsHtml(h), lu = luckHtml(h);
    if (l.innerHTML !== ch) l.innerHTML = ch; l.removeAttribute('aria-busy'); l.removeAttribute('aria-label');
    if (m.innerHTML !== lu) m.innerHTML = lu;
  }).catch(() => {
    const l = $('#hL', v), m = $('#dzluck', v); if (!l || horoHit) return;
    l.innerHTML = '<span class="h2z-chip">Tap below for today\'s horoscope</span>'; l.removeAttribute('aria-busy'); l.removeAttribute('aria-label');
    if (m) m.innerHTML = luckHtml({});
  });
  // Keep the bell dot and the "Chat in progress" card fresh without blocking first paint.
  recheckLive(v);
};

// Everything Home shows that a background `me` / astrologer refresh can change, except the balance and the bell
// dot, which patch() updates in place. app.js re-renders Home only when this changes (see refreshFromNetwork).
R.home.sig = () => {
  const p = S.profile || {}, c = p.chart || {}, w = S.wallet || {};
  return JSON.stringify([firstName(), !!p.chart, c.moonS, c.rashi, p.dob, uid(), liveChat()?.astrologer_id || null,
    carouselList().map(a => [a.id, a.name, a.spec, (a.asks || [])[0], isBusy(a), chatMode(a), rateOf(a)]), passMins(),
    passOn(), passOn() ? [w.pass_minutes, w.pass_tarot, w.pass_until] : 0, w.free_tarot_used, S.meta?.pricing?.pass, S.meta?.pricing?.tarot]);
};
R.home.patch = () => {
  const d = $('#dbdot'); if (d) d.hidden = !S.unread;
  const b = document.querySelector('.dbell'); if (b) b.setAttribute('aria-label', `Notifications${S.unread ? `, ${S.unread} unread` : ''}`);
};

// ---------- S11 all astrologers ----------
const FILTERS = [['All', null], ['Love', /love|breakup|relationship/i], ['Marriage', /marriage/i], ['Career', /career|job|studies|foreign/i], ['Money', /money|business/i], ['Family', /family/i], ['Kundli', /kundli|dosh|vedic|health/i], ['Tarot', /tarot/i]];
const hay = a => [a.spec, a.short, ...(a.areas || [])].join(' ');
R.astrologers = async (arg) => {
  let filter = FILTERS.some(f => f[0] === arg) ? arg : 'All';
  const chips = FILTERS.filter(([, re]) => !re || S.astros.some(a => re.test(hay(a))));
  const v = setView(`${topbar('Astrologers', true, walletPill())}<div class="hs dfilters" id="df">${chips.map(([n]) => `<button class="chip${n === filter ? ' on' : ''}" data-f="${esc(n)}">${esc(n)}</button>`).join('')}</div><div class="scroll" id="dl"><p class="small">Loading…</p></div>`);
  const chatted = await chattedSet();
  const ints = S.profile?.interests || [];
  const draw = () => {
    const re = (FILTERS.find(f => f[0] === filter) || [])[1];
    const list = S.astros.filter(a => !re || re.test(hay(a))).sort((x, y) =>
      (isBusy(x) - isBusy(y)) ||
      ((y.areas || []).some(t => ints.includes(t)) - (x.areas || []).some(t => ints.includes(t))) ||
      (chatted.has(y.id) - chatted.has(x.id)) || ((x.sort ?? 99) - (y.sort ?? 99)));
    const box = $('#dl', v);
    box.innerHTML = list.length ? list.map(a => `<div class="astro dcard" data-id="${esc(a.id)}" role="link" tabindex="0">${av(a)}<div class="grow">
        <p class="nm">${esc(a.name)}${isFav(a.id) ? ' <span class="gold" aria-label="Favourite">♥</span>' : ''}</p><p class="small">${esc(a.spec)}</p>
        <p class="small">${esc(a.experience || '')}${a.experience ? ' · ' : ''}${esc(a.langs)}</p><p class="small">★ ${esc(a.rating)} · <span class="ai-tag">AI astrologer</span>${chatted.has(a.id) ? ' · chatted before' : ''}</p></div>
        <div class="col dright">${trialOpen() ? '<span class="tag g">Free</span>' : `<b class="dprice">${rupee(rateOf(a))}<small>/min</small></b>`}
        ${isBusy(a) ? `<button class="btn3 dbusyb" data-busy="${esc(a.id)}" aria-disabled="true">Busy</button>` : `<button class="btn3" data-chat="${esc(a.id)}">Chat</button>`}</div></div>`).join('')
      : '<p class="empty">No astrologers for this filter yet.</p>';
  };
  draw();
  $('#df', v).onclick = e => { const b = e.target.closest('[data-f]'); if (!b) return; filter = b.dataset.f; v.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b)); history.replaceState(null, '', '#/astrologers/' + encodeURIComponent(filter)); draw(); };
  $('#dl', v).onclick = e => {
    const c = e.target.closest('[data-chat]'), bz = e.target.closest('[data-busy]'), card = e.target.closest('[data-id]');
    if (c) return startSheet(c.dataset.chat);
    if (bz) return busySheet(S.astroMap[bz.dataset.busy]);
    if (card) go('#/astro/' + card.dataset.id);
  };
  $('#dl', v).onkeydown = e => { const card = e.target.closest('[data-id]'); if (card && e.key === 'Enter') go('#/astro/' + card.dataset.id); };
};

// ---------- S12 astrologer profile ----------
// Areas + short tags without near-duplicates: "Marriage" is dropped when "Marriage timing" is listed.
const reEsc = x => x.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
function topicsOf(a) {
  const all = uniq([...(a.areas || []), ...String(a.short || '').split(',').map(x => x.trim()).filter(Boolean)]);
  const seen = new Set();
  return all.filter(t => {
    const k = t.toLowerCase(); if (seen.has(k)) return false; seen.add(k);
    const re = new RegExp('(^|\\W)' + reEsc(k) + '(\\W|$)', 'i');
    return !all.some(o => o.toLowerCase() !== k && re.test(o));
  });
}
R.astro = async (id) => {
  const a = S.astroMap[id]; if (!a) return go('#/astrologers');
  const favBtn = () => `<button class="ibtn dfav${isFav(id) ? ' on' : ''}" id="dfav" aria-pressed="${isFav(id)}" aria-label="${isFav(id) ? 'Remove from favourites' : 'Add to favourites'}">${IC.heart}</button>`;
  const v = setView(`${topbar(a.first_name, true, favBtn())}<div class="scroll">
    <div class="col" style="align-items:center;text-align:center">${av(a, 'xl')}<p class="h1">${esc(a.name)}</p><p class="mut">${esc(a.spec)}</p>
      <div class="wrap" style="justify-content:center"><span class="tag m">AI astrologer</span><span class="tag">★ ${esc(a.rating)}</span>${a.experience ? `<span class="tag g">${esc(a.experience)} experience</span>` : ''}${isBusy(a) ? '<span class="tag r">Busy now</span>' : '<span class="tag g">Online</span>'}</div></div>
    <div class="card"><p class="mut" style="font-style:italic">"${esc(a.quote)}"</p></div>
    <div class="card"><div class="kv"><span>Languages</span><span>${esc(a.langs)}</span></div><div class="kv"><span>Experience</span><span>${esc(a.experience || '—')}</span></div><div class="kv"><span>Chats</span><span>${Number(a.reviews || 0).toLocaleString('en-IN')}</span></div><div class="kv"><span>Price</span><span>${rupee(rateOf(a))}/min</span></div></div>
    ${(a.areas || []).length || a.short ? `<p class="sec">Topics</p><div class="wrap">${topicsOf(a).map(t => `<span class="dtopic">${esc(t)}</span>`).join('')}</div>` : ''}
    ${(a.asks || []).length ? `<p class="sec">People often ask</p><div class="wrap">${a.asks.map((q, i) => `<button class="chip" data-q="${i}">${esc(q)}</button>`).join('')}</div>` : ''}
    <p class="small" style="text-align:center">This is an AI astrologer trained on Vedic astrology, not a human. For guidance only, not medical, legal or financial advice.</p></div>
  <div class="dcta" id="dcta"></div>`);
  const live = !!liveChat() && S.live.astrologer_id === id, mode = chatMode(a);
  const label = live ? 'Return to chat' : isBusy(a) ? 'Busy · notify me' : { trial: `Start free chat · ${trialLabel()} free`, pass: `Chat · Zo Pass (${passMins()} min left)`, paid: `Chat · ${rupee(rateOf(a))}/min`, low: `Chat · ${rupee(rateOf(a))}/min` }[mode];
  $('#dcta', v).innerHTML = `<button class="btn${isBusy(a) && !live ? ' dmuted' : ''}" id="dstart">${esc(label)}</button>`;
  $('#dstart', v).onclick = () => live ? go('#/chat/' + id) : startSheet(id);
  v.querySelectorAll('[data-q]').forEach(b => b.onclick = () => startSheet(id, { question: a.asks[+b.dataset.q] }));
  $('#dfav', v).onclick = async () => {
    const was = isFav(id);
    S.favs = was ? S.favs.filter(x => x !== id) : [...(S.favs || []), id];
    const swap = () => { const b = $('#dfav'); if (b) { b.classList.toggle('on', isFav(id)); b.setAttribute('aria-pressed', isFav(id)); b.setAttribute('aria-label', isFav(id) ? 'Remove from favourites' : 'Add to favourites'); } };
    swap(); toast(was ? 'Removed from favourites' : `${a.first_name} added to favourites`);
    try { const r = await api('fav.toggle', { astrologer_id: id }); if (Array.isArray(r?.favs)) S.favs = r.favs; swap(); }
    catch (e) { if (e.code !== 'unknown_action') { S.favs = was ? [...S.favs, id] : S.favs.filter(x => x !== id); swap(); toast(errText(e)); } }
  };
};

// ---------- S13 horoscope ----------
const PERIODS = [['today', 'Today'], ['tomorrow', 'Tomorrow'], ['week', 'This week']];
const horoCache = new Map();
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {}
  try { const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; } catch { return false; }
}
R.horoscope = async (arg) => {
  const moon = Number.isFinite(+S.profile.chart?.moonS) ? +S.profile.chart.moonS : 0;
  const [sA, pA] = String(arg || '').split('/');
  let sign = sA !== '' && Number.isInteger(+sA) && +sA >= 0 && +sA < 12 ? +sA : moon;
  let period = PERIODS.some(p => p[0] === pA) ? pA : 'today';
  let cur = null;
  const v = setView(`${topbar('Horoscope', true, `<button class="ibtn" id="dshare" aria-label="Share horoscope">${IC.share}</button>`)}<div class="scroll">
    <div class="dmoon"><span class="dglyph sm">${GLYPH[moon]}</span><p class="small grow">Your Moon sign from your Kundli: <b>${esc(RASHI[moon])} · ${esc(RASHI_EN[moon])}</b></p></div>
    <div class="hs" id="signs">${RASHI.map((r, i) => `<button class="chip${i === sign ? ' on' : ''}" data-s="${i}">${GLYPH[i]} ${esc(r)}</button>`).join('')}</div>
    <div class="dtabs" role="tablist">${PERIODS.map(([k, l]) => `<button role="tab" aria-selected="${k === period}" class="${k === period ? 'on' : ''}" data-p="${k}">${l}</button>`).join('')}</div>
    <div id="hb" class="col"></div></div>`);
  const dayLabel = h => period === 'week' ? 'This week' : period === 'tomorrow' ? `Tomorrow · ${fmtD(new Date(Date.now() + 864e5).toISOString().slice(0, 10))}` : `Today · ${fmtD(h.day || new Date().toISOString().slice(0, 10))}`;
  const load = async () => {
    const hb = $('#hb', v); hb.innerHTML = '<div class="boot" style="padding:40px"><div class="spin"></div></div>';
    const key = sign + '|' + period;
    try {
      let h = horoMem.get(key) || horoCache.get(key) || horoCached(sign, period);
      if (h && !horoMem.has(key)) { const old = h; fetchHoro(sign, period).then(f => { if (f && f.text !== old.text && sign + '|' + period === key && v.isConnected) { horoCache.set(key, f); load(); } }).catch(() => {}); } // painted from cache: refresh quietly, repaint if it changed
      if (!h) h = await fetchHoro(sign, period);
      horoCache.set(key, h);
      if (sign + '|' + period !== key) return; // user switched tab/sign while loading
      cur = { h, sign, period };
      const sc = h.scores || {};
      hb.innerHTML = `<div class="zcard" style="cursor:default"><div class="gly">${GLYPH[sign]}</div><div class="grow"><p class="h2">${esc(RASHI[sign])} · ${esc(RASHI_EN[sign])}</p><p class="small" style="color:#E9DDFF">${esc(dayLabel(h))}${sign === moon ? ' · your rashi' : ''}</p></div></div>
        <div class="card col"><p>${esc(h.text)}</p></div>
        <div class="card"><div class="kv"><span>Love</span><span style="text-align:right">${esc(h.love)}</span></div><div class="kv"><span>Career</span><span style="text-align:right">${esc(h.career)}</span></div><div class="kv"><span>Money</span><span style="text-align:right">${esc(h.money)}</span></div></div>
        <div class="tiles" style="grid-template-columns:repeat(3,1fr)"><div class="tile"><span class="small">Lucky colour</span>${esc(h.lucky_color)}</div><div class="tile"><span class="small">Lucky number</span>${esc(h.lucky_number)}</div><div class="tile"><span class="small">Lucky time</span>${esc(h.lucky_time)}</div></div>
        <div class="card scores">${['love', 'career', 'money', 'health'].map(k => `<div><p class="small" style="text-transform:capitalize">${k}</p><div class="bar"><i style="width:${Math.max(1, Math.min(5, Number(sc[k]) || 3)) * 20}%"></i></div></div>`).join('')}</div>
        <button class="btn2" id="dshare2">${IC.share.replace('<svg', '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:8px"')}Share</button>
        <button class="btn dask" id="dask">Ask an astrologer</button>`;
      $('#dshare2', v).onclick = share;
      $('#dask', v).onclick = () => {
        const first = String(h.text || '').split('. ')[0].replace(/\.$/, '');
        const when = period === 'week' ? 'Is hafte' : period === 'tomorrow' ? 'Kal' : 'Aaj';
        const q = `${when} ka ${RASHI[sign]} horoscope padha: "${first}." Mere liye iska kya matlab hai?`.slice(0, MAXLEN);
        startSheet(recommendedAstro().id, { question: q });
      };
    } catch (e) { hb.innerHTML = `<p class="empty">${esc(errText(e))}</p><button class="btn3" id="dretry" style="align-self:center">Retry</button>`; $('#dretry', v).onclick = load; }
  };
  async function share() {
    if (!cur) return;
    const { h, sign: s, period: p } = cur;
    const text = `${RASHI[s]} (${RASHI_EN[s]}) horoscope · ${PERIODS.find(x => x[0] === p)[1]}\n${h.text}\nLucky colour: ${h.lucky_color} · Lucky number: ${h.lucky_number} · Lucky time: ${h.lucky_time}\n— Astro`;
    if (navigator.share) { try { await navigator.share({ title: 'Astro horoscope', text }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    toast((await copyText(text)) ? 'Horoscope copied. Paste it anywhere to share.' : 'Could not share on this device');
  }
  $('#dshare', v).onclick = share;
  const sync = () => history.replaceState(null, '', `#/horoscope/${sign}${period === 'today' ? '' : '/' + period}`);
  v.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { sign = +b.dataset.s; v.querySelectorAll('[data-s]').forEach(x => x.classList.toggle('on', x === b)); sync(); load(); });
  v.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { period = b.dataset.p; v.querySelectorAll('[data-p]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); }); sync(); load(); });
  const on = $('#signs .on', v); if (on) on.scrollIntoView({ inline: 'center', block: 'nearest' });
  load();
};

// ---------- S19 chats / S35 empty ----------
R.chats = async () => {
  const v = setView(`${topbar('Chats', false, walletPill())}<div class="scroll">
    ${liveCard()}
    <div id="inbox"><p class="small">Loading…</p></div></div>`);
  recheckLive(v);
  let data = [];
  try { const r = await sb.from('astro_messages').select('id,astrologer_id,content,role,created_at,meta').neq('role', 'system').order('id', { ascending: false }).limit(400); data = r.data || []; } catch {}
  const threads = new Map(); data.forEach(m => { if (!threads.has(m.astrologer_id) && S.astroMap[m.astrologer_id]) threads.set(m.astrologer_id, m); });
  S.chatted = new Set(data.map(m => m.astrologer_id));
  const seen = lsGet(SEEN_KEY, {});
  const box = $('#inbox', v); if (!box) return;
  if (!threads.size) {
    const a = recommendedAstro(), trial = trialOpen();
    box.innerHTML = `<div class="dempty"><div class="dempty-ic" aria-hidden="true">💬</div><p class="h2">Abhi tak koi chat nahi</p><p class="mut">Ask your first question. ${trial ? `Your first ${trialLabel()} are free.` : 'Pick an astrologer who knows your topic.'}</p></div>
      ${a ? `<div class="card col"><div class="row">${av(a, 'lg')}<div class="grow"><p class="small gold">Recommended for ${esc((S.profile?.interests || [])[0] || 'you')}</p><p class="h2">${esc(a.name)}</p><p class="small">${esc(a.spec)} · ★ ${esc(a.rating)}</p></div></div>
      <button class="btn" id="d35">${trial ? 'Start free chat' : `Chat · ${rupee(rateOf(a))}/min`}</button></div>` : ''}
      <a class="btn2" href="#/astrologers">Browse all astrologers</a>`;
    const b = $('#d35', box); if (b) b.onclick = () => startSheet(a.id);
    return;
  }
  box.innerHTML = `<div class="card dthreads">${[...threads.values()].map(m => {
    const a = S.astroMap[m.astrologer_id];
    const unread = m.role === 'assistant' && (!seen[m.astrologer_id] || Date.parse(m.created_at) > Date.parse(seen[m.astrologer_id]));
    const live = liveChat() && S.live.astrologer_id === m.astrologer_id;
    return `<a class="thr${unread ? ' unread' : ''}" href="#/chat/${esc(m.astrologer_id)}">${av(a, 'sm', live)}<div class="grow"><div class="row"><p class="h2 grow one" style="font-size:15px">${esc(a.name)}</p><span class="small">${esc(fmtDT(m.created_at))}</span></div>
      <div class="row"><p class="small one grow">${m.role === 'user' ? 'You: ' : ''}${esc(m.content)}</p>${unread ? '<span class="dbadge" aria-label="Unread">1</span>' : ''}</div></div></a>`;
  }).join('')}</div><a class="btn2" href="#/astrologers">Talk to another astrologer</a>`;
};

// ---------- S15 to S18 chat ----------
R.chat = async (arg) => {
  const [id, qs] = String(arg || '').split('?'); const a = S.astroMap[id]; if (!a) return go('#/chats');
  let preset = '';
  if (pending && pending.id === id) { preset = pending.q || ''; pending = null; }
  else if (qs && qs.startsWith('q=')) { try { preset = decodeURIComponent(qs.slice(2)); } catch { preset = qs.slice(2); } }
  let st = liveChat() && S.live.astrologer_id === id ? S.live : null;
  let cliffText = '';
  let stAt = Date.now(), sending = false, lastId = 0, endSummary = null, summaryShown = false, ending = false, endTried = false, lockAuto = null;
  markSeen(id);
  const v = setView(`<header class="chat-top">${'<button class="ibtn" data-back aria-label="Back">' + ICON.back + '</button>'}${av(a, 'sm', !!st)}<div class="grow"><p class="nm">${esc(a.name)}</p><p class="st" id="cst">${st ? 'AI astrologer · online' : 'AI astrologer · chat history'}</p></div><button class="btn3 dend" id="endB" ${st ? '' : 'hidden'}>End</button></header>
    <div class="bill" id="bill" ${st ? '' : 'hidden'}></div>
    <div class="dlow" id="dlow" hidden><span class="grow">Less than 1 minute of balance left. Add money to keep chatting.</span><button class="btn3" id="dlowAdd">Add</button></div>
    <div class="msgs" id="msgs" aria-live="polite"></div>
    <div class="qs" id="qs"></div>
    <div class="chatin" id="cin"><div class="grow dtxw"><textarea id="tx" rows="1" placeholder="Type your question…" maxlength="${MAXLEN}" aria-label="Message"></textarea><span class="dcount" id="dcount" hidden></span></div><button class="send" id="sendB" aria-label="Send">${ICON.send}</button></div>`);
  const box = $('#msgs', v), tx = $('#tx', v), cnt = $('#dcount', v);
  const scroll = () => { box.scrollTop = box.scrollHeight; };
  const addMsg = m => {
    if (m.id && m.id <= lastId) return; if (m.id) lastId = m.id;
    const el = document.createElement('div');
    if (m.role === 'system') { el.className = 'sysm'; el.textContent = m.content; }
    else {
      const cliff = m.role !== 'user' && m.meta?.cliffhanger;
      el.className = 'bub ' + (m.role === 'user' ? 'u' : 'a') + (cliff ? ' dcliff' : '');
      if (cliff) { const k = document.createElement('span'); k.className = 'dck'; k.textContent = '✦ Ek zaroori baat'; el.appendChild(k); }
      el.appendChild(document.createTextNode(m.content));
      const t = document.createElement('span'); t.className = 'meta'; t.textContent = fmtT(m.created_at || Date.now());
      if (m.meta?.offline) el.dataset.offline = '1'; // kept for debugging only, never shown
      if (cliff) cliffText = String(m.content || '');
      // Report stays available by long-press (no always-visible "···", which read as a stuck typing indicator).
      if (m.role === 'assistant' && m.id) { el.dataset.mid = m.id; el.setAttribute('aria-description', 'Long-press to report this message'); }
      el.appendChild(t);
    }
    box.appendChild(el);
  };
  const loadMsgs = async () => {
    try { const { data } = await sb.from('astro_messages').select('*').eq('astrologer_id', id).gt('id', lastId).order('id').limit(200); (data || []).forEach(addMsg); } catch {}
    scroll(); markSeen(id);
  };
  // Report: long-press on an astrologer bubble (a one-time hint explains it).
  let lp = null, lpXY = null;
  const lpCancel = () => { clearTimeout(lp); lp = null; };
  box.addEventListener('pointerdown', e => { const b = e.target.closest('.bub.a[data-mid]'); if (!b) return; lpXY = [e.clientX, e.clientY]; lpCancel(); lp = setTimeout(() => { lp = null; if (navigator.vibrate) try { navigator.vibrate(15); } catch {} reportSheet(Number(b.dataset.mid)); }, 550); });
  box.addEventListener('pointermove', e => { if (lp && lpXY && Math.hypot(e.clientX - lpXY[0], e.clientY - lpXY[1]) > 10) lpCancel(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => box.addEventListener(t, lpCancel));
  box.addEventListener('contextmenu', e => { if (e.target.closest('.bub.a[data-mid]')) e.preventDefault(); });

  await loadMsgs();
  if (!st) {
    const foot = document.createElement('div'); foot.className = 'dfoot';
    foot.innerHTML = `<button class="btn">${isBusy(a) ? `${esc(a.first_name)} is busy · notify me` : trialOpen() ? 'Start free chat' : `Start new chat · ${rupee(rateOf(a))}/min`}</button>`;
    $('#cin').replaceWith(foot); $('#qs').hidden = true; foot.querySelector('button').onclick = () => startSheet(id);
    if (!box.children.length) box.innerHTML = '<p class="empty">No messages yet.</p>';
    return;
  }
  const qbox = $('#qs');
  qbox.innerHTML = (a.asks || []).map((q, i) => `<button class="chip" data-q="${i}">${esc(q)}</button>`).join('');
  qbox.onclick = e => { const b = e.target.closest('[data-q]'); if (b) { tx.value = a.asks[+b.dataset.q]; send(); } };

  const renderBill = () => {
    if (!st) return;
    const el = $('#bill'); if (!el) return;
    const lag = (Date.now() - stAt) / 1000, rate = Number(st.rate) || rateOf(a), ms = Number(st.minute_seconds) || 60;
    let html = '';
    if (st.status === 'active' && st.mode === 'trial') html = `<span class="grow"><span class="tag g">FREE</span><span class="clock">${mmss(st.trial_left - lag)}</span> left</span><span class="small">then ${rupee(rate)}/min</span>`;
    else if (st.status === 'active' && st.mode === 'paid') {
      const total = (Number(st.minutes_billed) || 0) * ms, elapsed = Math.min(total, Math.max(0, total - (Number(st.minute_left) || 0) + lag));
      html = `<span class="grow"><span class="tag">PAID</span><span class="clock">${mmss(elapsed)}</span><span class="small">· ${rupee(rate)}/min</span></span><span class="small">Balance <b data-bal>${rupee(st.balance)}</b> left</span>`;
    }
    else if (st.status === 'active' && st.mode === 'pass') html = `<span class="grow"><span class="tag m">ZO PASS</span><b>${Number(st.pass_minutes) || 0} min</b> left</span><span class="small"><span class="clock">${mmss(st.minute_left - lag)}</span> in this minute</span>`;
    else if (st.status === 'awaiting_consent') html = `<span class="grow"><span class="tag g">TRIAL OVER</span> Continue only if you want</span><button class="btn3 dbillb" type="button" data-lock>Options</button>`;
    else if (st.status === 'locked') html = `<span class="grow"><span class="tag r">PAUSED</span> Low balance, nothing charged</span><button class="btn3 dbillb" type="button" data-lock>Options</button>`;
    else html = `<span class="grow"><span class="tag">ENDED</span></span>`;
    el.innerHTML = html;
    const low = st.status === 'active' && st.mode === 'paid' && Number(st.balance) < rate;
    const lb = $('#dlow'); if (lb) lb.hidden = !low;
    const blocked = st.status !== 'active';
    tx.disabled = blocked; const sb2 = $('#sendB'); if (sb2) sb2.disabled = blocked || sending;
    tx.placeholder = blocked ? (st.status === 'ended' ? 'Chat ended' : 'Chat paused') : 'Type your question…';
    if (st.status === 'active' && ((st.mode === 'trial' && st.trial_left - lag <= 0) || (st.mode !== 'trial' && st.minute_left - lag <= 0)) && !tick.busy) tick();
  };
  const setState = async (ns) => {
    if (!ns) return;
    const prev = st; st = ns; stAt = Date.now(); S.live = Z.isLive(ns) ? ns : null;
    if (!Z.isLive(ns) && ns.status !== 'ended') { st = ns = { ...ns, status: 'ended' }; }
    if (S.wallet) { if (ns.balance != null) S.wallet.balance = ns.balance; if (ns.pass_minutes != null) S.wallet.pass_minutes = ns.pass_minutes; }
    renderBill();
    if (!prev || prev.status !== ns.status || prev.minutes_billed !== ns.minutes_billed || (ns.cliffhanger_sent && !prev.cliffhanger_sent)) await loadMsgs();
    if (ns.status === 'ended') return showSummary(ns);
    // Never re-open the lock sheet over a confirm/summary sheet or while End is in flight.
    // Auto-open once per pause; after the user dismisses it, the bill bar's Options button brings it back.
    if (ns.status === 'active') lockAuto = null;
    if ((ns.status === 'awaiting_consent' || ns.status === 'locked') && lockAuto !== ns.status && !ending && !summaryShown && !$('#sheetRoot .sheet')) { lockAuto = ns.status; lockSheet(); }
  };
  async function tick() {
    if (!st || st.status === 'ended' || ending) return;
    tick.busy = true;
    try { const r = await api('chat.tick', { session_id: st.session_id }); if (ending) return; const c = $('#cst'); if (c && !sending) c.textContent = 'AI astrologer · online'; await setState(r.state); }
    catch (e) {
      if (e.code === 'network') { const c = $('#cst'); if (c) c.textContent = 'Reconnecting…'; }
      else if (!ending && !(await stillLive())) { endTried = true; await setState({ ...st, status: 'ended' }); }
    }
    finally { tick.busy = false; }
  }
  async function send() {
    const text = tx.value.trim().slice(0, MAXLEN); if (!text || sending || st.status !== 'active') return;
    sending = true; tx.value = ''; tx.style.height = ''; updCount();
    addMsg({ role: 'user', content: text, created_at: new Date().toISOString() });
    const ty = document.createElement('div'); ty.className = 'dtyping'; ty.innerHTML = '<div class="typing" aria-label="Typing"><i></i><i></i><i></i></div><span class="small dthink" hidden></span>'; box.appendChild(ty); scroll();
    const cst = $('#cst'); cst.textContent = `${a.first_name} is typing…`; renderBill();
    const slow = setTimeout(() => { const t = ty.querySelector('.dthink'); if (t) { t.textContent = thinking(a); t.hidden = false; } const c = $('#cst'); if (c) c.textContent = thinking(a); scroll(); }, 15000);
    try {
      const r = await api('chat.send', { session_id: st.session_id, text });
      ty.remove();
      if (r.blocked) toast('Chat is paused');
      const last = [...box.querySelectorAll('.bub.u')].pop(); if (last && !last.dataset.mid) last.remove(); // server copy replaces optimistic bubble
      await setState(r.state); await loadMsgs();
      reportHint();
    } catch (e) {
      ty.remove();
      const er = document.createElement('div'); er.className = 'sysm'; er.innerHTML = `Message not delivered: ${esc(errText(e))} <button class="link" style="padding:0 4px">Retry</button>`;
      er.querySelector('button').onclick = () => { er.remove(); const u = [...box.querySelectorAll('.bub.u')].pop(); if (u) u.remove(); tx.value = text; send(); };
      box.appendChild(er); scroll();
    } finally { clearTimeout(slow); sending = false; const c = $('#cst'); if (c) c.textContent = st && st.status !== 'ended' ? 'AI astrologer · online' : 'AI astrologer · chat ended'; renderBill(); }
  }
  function reportHint() {
    if (lsGet(HINT_KEY, 0)) return;
    const b = [...box.querySelectorAll('.bub.a[data-mid]')].pop(); if (!b) return;
    lsSet(HINT_KEY, 1);
    const h = document.createElement('div'); h.className = 'dhint'; h.textContent = 'Tip: kuch galat laga? Message ko dabaa kar rakhein aur Report karein.';
    b.after(h); scroll(); setTimeout(() => h.remove(), 9000);
  }
  const updCount = () => { const n = tx.value.length; cnt.hidden = n < MAXLEN - 100; cnt.textContent = `${n}/${MAXLEN}`; cnt.classList.toggle('max', n >= MAXLEN); };
  $('#sendB').onclick = send;
  tx.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  tx.oninput = () => { tx.style.height = 'auto'; tx.style.height = Math.min(120, tx.scrollHeight) + 'px'; updCount(); };
  // Server truth after a failed call: is this session still running?
  async function stillLive() {
    try { await Z.loadMe(); } catch { return true; }
    return !!(S.live && S.live.session_id === st.session_id);
  }
  const endBtn = (busy) => { const b = $('#endB'); if (b) { b.disabled = busy; b.textContent = busy ? 'Ending…' : 'End'; } };
  async function endChat() {
    if (ending || summaryShown || !st) return;
    ending = true; endBtn(true);
    const c = $('#cst'); if (c) c.textContent = 'Ending chat…';
    try {
      const r = await api('chat.end', { session_id: st.session_id });
      endSummary = r.summary || null; endTried = true;
      await setState(r.state && r.state.status ? (r.state.status === 'ended' ? r.state : { ...r.state, status: 'ended' }) : { ...st, status: 'ended' });
    } catch (e) {
      // Even if End failed, a session the server no longer runs must not stay "in progress".
      endTried = true;
      if (!(await stillLive())) await setState({ ...st, status: 'ended' });
      else { toast(errText(e)); if (c) c.textContent = 'AI astrologer · online'; }
    } finally { ending = false; if (!summaryShown) endBtn(false); }
  }
  $('#endB').onclick = async () => {
    if (ending || summaryShown) return;
    const paying = st && st.status === 'active' && st.mode !== 'trial';
    if (!(await ask('End this chat?', paying ? 'You will only be charged for minutes already used.' : 'Nothing more will be charged.', 'End chat', 'Keep chatting'))) return;
    endChat();
  };
  $('#bill').onclick = e => { if (e.target.closest('[data-lock]') && st && !ending && !summaryShown && (st.status === 'awaiting_consent' || st.status === 'locked')) lockSheet(); };
  $('#dlowAdd').onclick = () => Z.rechargeSheet({ need: Number(st.rate) || rateOf(a), rate: Number(st.rate) || rateOf(a), reason: 'Add money so your chat is not paused.', after: () => { refreshWallet().catch(() => {}); tick(); } });

  // Teaser of the cliffhanger the trial-over sheet would otherwise cover: first sentence clear, the rest blurred.
  function cliffTeaser() {
    const t = cliffText.replace(/\s+/g, ' ').trim(); if (!t) return '';
    const m = t.match(/^.{20,}?(?:\.\.\.|…|[.!?])(?=\s|$)/);
    let head = m ? m[0] : t.slice(0, 90);
    if (head.length > 110) head = head.slice(0, 110).replace(/\s+\S*$/, '') + '…';
    const tail = t.slice(head.replace(/…$/, '').length).trim().split(' ').slice(0, 9).join(' ');
    return `<div class="dteaser"><p class="dtk2">✦ ${esc(a.first_name)} was about to tell you…</p>
      <p class="dtq">"${esc(head)}${tail ? ` <span class="dtblur" aria-hidden="true">${esc(tail)}…</span>` : ''}"</p></div>`;
  }
  // After a top-up from this sheet: continue the chat straight away (no second Continue tap).
  async function autoContinue(paid) {
    const what = paid?.purpose === 'pass' ? 'Zo Pass active' : `${rupee(paid?.amount || 0)} added${Number(paid?.bonus) > 0 ? ` (+${rupee(paid.bonus)} bonus)` : ''}`;
    if (!st || st.status === 'ended' || summaryShown) return toast(what);
    try {
      const r = await api('chat.continue', { session_id: st.session_id });
      await setState(r.state);
      toast(`${what} · chat continued`);
      tx.focus();
    } catch (e) {
      if (e.code === 'need_recharge') { toast(`${what}, but the balance is still below ${rupee(Number(st.rate) || rateOf(a))}/min`); lockAuto = null; lockSheet(); }
      else if (!(await stillLive())) { endTried = true; await setState({ ...st, status: 'ended' }); }
      else { toast(`${what}. ${errText(e)}`); lockSheet(); }
    }
  }
  const topUp = (rate) => Z.rechargeSheet({ need: rate, rate, after: lockSheet, onPaid: autoContinue,
    reason: st.status === 'awaiting_consent' ? `Add money and your chat with ${a.first_name} continues right away.` : 'Add money and your chat resumes right away.' });
  function lockSheet() {
    if (!st || st.status === 'ended' || summaryShown) return;
    const w = S.wallet || {}, trialOver = st.status === 'awaiting_consent', pass = passMins() > 0, rate = Number(st.rate) || rateOf(a), can = pass || Number(w.balance) >= rate;
    const passPrice = Number(S.meta.pricing?.pass) || 199;
    const sh = openSheet(`${trialOver ? cliffTeaser() : ''}<p class="h2">${trialOver ? 'Your free trial is over' : 'Chat paused: balance is low'}</p>
      <p class="mut">${trialOver ? `Want to keep talking to ${esc(a.first_name)}? It's ${rupee(rate)}/min, billed one minute at a time. You can end anytime.` : `You need ${rupee(rate)} for the next minute. Nothing was charged for this minute.`}</p>
      <div class="card"><div class="kv"><span>Wallet balance</span><span data-bal>${rupee(w.balance)}</span></div>${pass ? `<div class="kv"><span>Zo Pass minutes</span><span>${passMins()}</span></div>` : ''}</div>
      ${can ? `<button class="btn" id="cont">${pass ? 'Continue with Zo Pass' : `Continue · ${rupee(rate)}/min`}</button>` : `<button class="btn" id="rch">Add money &amp; continue</button>`}
      ${!passOn() ? `<button class="btn2" id="pass">Get Zo Pass · ${rupee(passPrice)} / 30 days</button>` : ''}
      <button class="link" id="end" style="align-self:center">End chat</button>`);
    const cont = $('#cont', sh); if (cont) cont.onclick = async () => { cont.disabled = true; try { const r = await api('chat.continue', { session_id: st.session_id }); closeSheet(); await setState(r.state); } catch (e) { cont.disabled = false; if (e.code === 'need_recharge') { closeSheet(); topUp(rate); } else toast(errText(e)); } };
    const rch = $('#rch', sh); if (rch) rch.onclick = () => { closeSheet(); topUp(rate); };
    const ps = $('#pass', sh); if (ps) ps.onclick = () => { closeSheet(); Z.payFlow('pass', passPrice, lockSheet, { onPaid: autoContinue }); };
    $('#end', sh).onclick = () => { closeSheet(); endChat(); };
  }

  async function showSummary(s) {
    if (summaryShown) return; summaryShown = true;
    Z.clearTimers(); S.live = null;
    $('#endB').hidden = true; qbox.hidden = true; const lb = $('#dlow'); if (lb) lb.hidden = true;
    const cin = $('#cin'); if (cin) cin.hidden = true;
    $('#cst').textContent = 'AI astrologer · chat ended';
    if (!endSummary && !endTried) { endTried = true; try { const r = await api('chat.end', { session_id: s.session_id }); endSummary = r.summary || null; } catch {} }
    const sm = endSummary || {};
    const dur = sm.duration_s != null ? Number(sm.duration_s) : (s.started_at ? Math.max(0, (Date.now() - Date.parse(s.started_at)) / 1000) : null);
    const free = sm.free_s != null ? Number(sm.free_s) : null;
    const amount = sm.amount != null ? Number(sm.amount) : Number(s.amount_billed) || 0;
    const preds = Array.isArray(sm.predictions) ? sm.predictions.filter(Boolean) : [];
    const nf = sm.next_followup;
    const nfText = !nf ? '' : typeof nf === 'object' ? [nf.text || nf.note || '', nf.date || nf.at ? fmtD(nf.date || nf.at) : ''].filter(Boolean).join(' · ') : dateish(nf) ? fmtD(nf) : String(nf);
    const fmtDur = x => x == null ? '—' : x < 60 ? `${Math.round(x)} sec` : `${Math.floor(x / 60)} min ${Math.round(x % 60)} sec`;
    const PRAISE = ['Accurate', 'Caring', 'Clear guidance'], PROBLEM = ['Too generic', 'Contradicted', 'Wrong answer'];
    let rating = 0; const tags = new Set();
    const sh = openSheet(`<div class="col" style="align-items:center;text-align:center">${av(a, 'lg', false)}<p class="h2">Chat with ${esc(a.first_name)} ended</p>${s.end_reason === 'idle' ? '<p class="small">Ended after 2 minutes of no activity.</p>' : ''}</div>
      <div class="card"><div class="kv"><span>Duration</span><span>${esc(fmtDur(dur))}</span></div>
        ${free != null ? `<div class="kv"><span>Free minutes</span><span class="ok">${esc(fmtDur(free))}</span></div>` : s.mode === 'trial' ? '<div class="kv"><span>Free minutes</span><span class="ok">Free trial</span></div>' : ''}
        ${s.pass_minutes_used ? `<div class="kv"><span>Zo Pass minutes used</span><span>${Number(s.pass_minutes_used)}</span></div>` : ''}
        <div class="kv"><span>Amount charged</span><span>${rupee(amount)}</span></div><div class="kv"><span>Wallet balance</span><span>${rupee(s.balance ?? S.wallet?.balance)}</span></div></div>
      ${preds.length ? `<div class="card col dpreds"><p class="small gold">PREDICTIONS SAVED FROM THIS CHAT</p>${preds.map(p => `<div><p class="h2" style="font-size:15px">${esc(p.area || 'Prediction')}${p.window_from ? ` · ${esc(fmtD(p.window_from))} – ${esc(fmtD(p.window_to))}` : ''}</p><p class="small">${esc(p.text || '')}</p></div>`).join('')}<a class="link" href="#/predictions" data-go="#/predictions">See all predictions ›</a></div>` : ''}
      ${nfText ? `<div class="card row"><span class="tag m">NEXT</span><p class="small grow">Follow up: ${esc(nfText)}</p></div>` : ''}
      <p class="sec" style="justify-content:center">How was ${esc(a.first_name)}?</p>
      <div class="stars">${[1, 2, 3, 4, 5].map(i => `<button data-r="${i}" aria-label="${i} star${i > 1 ? 's' : ''}">★</button>`).join('')}</div>
      <div class="wrap" id="dtags" style="justify-content:center" hidden></div>
      <textarea id="dfb" class="inp dta" rows="3" maxlength="500" placeholder="What went wrong? Your feedback helps us improve." hidden></textarea>
      <button class="btn" id="drate" disabled>Submit rating</button>
      <a class="btn2" href="#/astrologers" data-go="#/astrologers">Talk to someone else</a>
      <button class="link" id="ddone" style="align-self:center">Done</button>`, () => finish('#/home'));
    function finish(dest) { closeSheet(); S.after = () => { try { Z.maybeAskNotif?.(); } catch (e) { console.error(e); } }; go(dest); }
    sh.querySelectorAll('[data-go]').forEach(x => x.onclick = e => { e.preventDefault(); finish(x.dataset.go); });
    sh.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
      rating = +b.dataset.r; sh.querySelectorAll('[data-r]').forEach(x => x.classList.toggle('on', +x.dataset.r <= rating));
      const set = rating >= 4 ? PRAISE : PROBLEM, box2 = $('#dtags', sh);
      [...tags].forEach(t => { if (!set.includes(t)) tags.delete(t); }); // a 5-star rating never carries "Wrong answer"
      box2.innerHTML = set.map(t => `<button type="button" class="chip${tags.has(t) ? ' on' : ''}" data-t="${esc(t)}">${esc(t)}</button>`).join('');
      box2.hidden = false; $('#dfb', sh).hidden = rating > 3; $('#drate', sh).disabled = false;
    });
    $('#dtags', sh).onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; const t = b.dataset.t; tags.has(t) ? tags.delete(t) : tags.add(t); b.classList.toggle('on', tags.has(t)); };
    $('#drate', sh).onclick = async () => {
      const b = $('#drate', sh); b.disabled = true; b.textContent = 'Sending…';
      try { await api('chat.rate', { session_id: s.session_id, rating, tags: [...tags], feedback: rating <= 3 ? $('#dfb', sh).value.trim().slice(0, 500) : '' }); toast('Thanks for your feedback'); finish('#/home'); }
      catch (e) { b.disabled = false; b.textContent = 'Submit rating'; toast(errText(e)); }
    };
    $('#ddone', sh).onclick = () => finish('#/home');
  }

  every(1000, renderBill);
  every(15000, () => { if (!document.hidden) tick(); });
  document.onvisibilitychange = () => { if (!document.hidden && S.route === 'chat' && st) tick(); };
  await tick();
  if (preset && st.status === 'active') { tx.value = preset.slice(0, MAXLEN); send(); }
  else if (st.status === 'active') tx.focus();
};

// Shared with other modules (e.g. onboarding S08 CTA can open the start sheet).
Object.assign(Z, { startChatSheet: startSheet, busySheet, rankAlternatives, isNotifyOn, reportSheet, quickQuestions, isBusy, recommendedAstro });
})();

/* Astro web client. Vanilla JS, hash router, Supabase for auth + reads, astro-api edge function for every write. */
(() => {
'use strict';
const CFG = window.ZO_CONFIG;
// supabase-js is vendored (web/vendor). If it or the config still failed to load, show the offline screen
// instead of throwing here and leaving the splash up forever. Mod scripts see no window.ZO and stay inert.
if (!CFG || !window.supabase || typeof window.supabase.createClient !== 'function') {
  const boot = () => {
    const v = document.getElementById('view'); if (!v) return;
    v.innerHTML = '<div class="boot"><img class="st-logo" src="img/icon-192.png" alt=""><p class="h2">Couldn\'t connect</p><p class="mut">Astro could not start. Check your internet and retry.</p><button class="btn3" id="retry">Retry</button></div>';
    document.getElementById('retry').onclick = () => location.reload();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
  return;
}
const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'zoastro-auth' } });
const FN = CFG.supabaseUrl + '/functions/v1/astro-api';
// Internal call sites go through the shared kit so feature modules can replace payFlow / rechargeSheet.
const Z = new Proxy({}, { get: (_, k) => (window.ZO && window.ZO[k]) || { payFlow, rechargeSheet }[k] });

const RASHI = ['Mesh','Vrishabh','Mithun','Kark','Simha','Kanya','Tula','Vrishchik','Dhanu','Makar','Kumbh','Meen'];
const RASHI_EN = ['Aries','Taurus','Gemini','Cancer','Leo','Virgo','Libra','Scorpio','Sagittarius','Capricorn','Aquarius','Pisces'];
const GLYPH = ['♈','♉','♊','♋','♌','♍','♎','♏','♐','♑','♒','♓'];
const INTERESTS = ['Love','Marriage timing','Breakup / Ex','Career','Job change','Money','Business','Family','Health','Studies','Foreign settlement'];
const CITIES = ['Delhi','Mumbai','Bengaluru','Kolkata','Chennai','Hyderabad','Pune','Ahmedabad','Jaipur','Lucknow','Patna','Bhopal','Indore','Chandigarh','Gurugram','Noida','Kanpur','Surat','Nagpur','Varanasi','Agra','Gorakhpur','Ranchi','Dehradun','Guwahati','Bhubaneswar','Kochi','Amritsar','Ludhiana','Meerut','Prayagraj','Ghaziabad','Faridabad','Vadodara','Rajkot','Coimbatore','Visakhapatnam','Thiruvananthapuram','Mysuru','Jodhpur','Udaipur','Raipur','Jammu','Srinagar','Shimla'];
const ERR = {
  invalid_phone: 'Enter a valid 10 digit Indian mobile number.', too_many_otps: 'Too many OTP requests. Try again later.',
  otp_wrong: 'Wrong OTP. Check and try again.', otp_expired: 'OTP expired. Request a new one.', otp_locked: 'Too many wrong attempts. Request a new OTP.',
  otp_not_requested: 'Request an OTP first.', astrologer_busy: 'This astrologer is in another chat right now.', unknown_action: 'This feature is not available yet. Please update the app.', empty_message: 'Type a message first.', name_required: 'Enter your name.', dob_invalid: 'Enter a valid date of birth.',
  tob_required: 'Enter your birth time, or tick "I don\'t know my birth time".', place_required: 'Enter your birth place.',
  need_recharge: 'Not enough balance.', not_signed_in: 'Please sign in again.', profile_required: 'Add your birth details first.',
  too_young: 'You need to be at least 13 to use Astro.', invalid_picks: 'Pick 3 different cards.', invalid_amount: 'Enter an amount between ₹50 and ₹10,000.',
  network: 'No connection. Check your internet and retry.', server_error: 'Something went wrong on our side. Please retry.',
};

// ---------- state ----------
const S = { user: null, profile: null, wallet: null, astros: [], astroMap: {}, meta: {}, live: null, route: '', timers: [], unread: 0, favs: [], busy: [], after: null };
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rupee = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const mmss = s => { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
// Dates read as "2 Dec 1966" on every device, whatever the WebView locale.
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmtD = d => { if (!d) return ''; const str = typeof d === 'string'; const x = str && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T00:00:00') : new Date(d); return isNaN(x) ? String(d) : `${x.getDate()} ${MON[x.getMonth()]} ${x.getFullYear()}`; };
// A chat session counts as live only while the server can still bill or resume it.
const LIVE_STATUS = ['active', 'awaiting_consent', 'locked'];
const isLive = s => !!s && LIVE_STATUS.includes(s.status) && !s.ended_at;
const fmtT = d => new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
const fmtDT = d => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const avatar = (id, cls = '', online = true) => `<div class="av ${cls}"><img src="img/${esc(id)}.jpg" alt="" loading="lazy">${online ? '<span class="dot"></span>' : ''}</div>`;
const ICON = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M3 20l18-8L3 4v6l12 2-12 2z"/></svg>',
  wallet: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M16 12h2M3 9h18"/></svg>',
};

function toast(t, ms = 2600) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, ms); }
function clearTimers() { S.timers.forEach(t => clearInterval(t)); S.timers = []; }
function every(ms, fn) { const t = setInterval(fn, ms); S.timers.push(t); return t; }

async function api(action, payload = {}) {
  const { data: { session } } = await sb.auth.getSession();
  let r;
  try {
    r = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + (session?.access_token || CFG.supabaseKey) }, body: JSON.stringify({ action, ...payload }) });
  } catch { const e = new Error('network'); e.code = 'network'; throw e; }
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok && j.error === 'profile_required') { closeSheet(); needBirth('chat'); }
  if (!r.ok) { const e = new Error(j.error || 'server_error'); e.code = j.error || 'server_error'; e.data = j; e.status = r.status; if (r.status === 401 && action !== 'otp.verify') { clearBootCache(); S.fromCache = false; await sb.auth.signOut(); go('#/login'); } throw e; }
  return j;
}
const errText = e => ERR[e.code] || e.message || ERR.server_error;

// ---------- boot cache: last `me` + astrologer list, so a signed-in cold start paints Home at once ----------
// Only used when the stored Supabase session belongs to the same user. Missing, old or corrupt -> normal path.
const BOOT_KEY = 'zo-boot-cache', BOOT_MAX_AGE = 7 * 864e5;
function storedUid() {
  try { const a = JSON.parse(localStorage.getItem('zoastro-auth') || 'null'); return (a && a.user && a.user.id) || (a && a.currentSession && a.currentSession.user && a.currentSession.user.id) || null; } catch { return null; }
}
function readBootCache() {
  try {
    const c = JSON.parse(localStorage.getItem(BOOT_KEY) || 'null');
    if (!c || c.v !== 1 || !c.uid || !c.me || typeof c.me.profile !== 'object' || !c.me.profile || !c.me.wallet) return null;
    if (!Array.isArray(c.astros) || !c.astros.length || !c.astros.every(a => a && typeof a.id === 'string')) return null;
    if (!(Date.now() - c.at < BOOT_MAX_AGE)) return null;
    if (c.uid !== storedUid()) return null;
    return c;
  } catch { return null; }
}
function writeBootCache() {
  try {
    const uid = storedUid() || S.profile?.user_id; if (!uid || !S.me || !S.astros.length) return;
    // The live chat is never cached: a stale "Chat in progress" is worse than one appearing a moment later.
    // Current wallet / profile, not only what the last `me` said: refreshWallet() and settings saves update S
    // directly, and a stale cached wallet (e.g. trial still unused) would paint a different Home than live data.
    const me = { ...S.me, profile: S.profile || S.me.profile, wallet: S.wallet || S.me.wallet, session: null };
    localStorage.setItem(BOOT_KEY, JSON.stringify({ v: 1, uid, at: Date.now(), me, astros: S.astros }));
  } catch {}
}
function clearBootCache() { try { localStorage.removeItem(BOOT_KEY); } catch {} }
function setAstros(data) { S.astros = data; S.astroMap = Object.fromEntries(data.map(a => [a.id, a])); }
function hydrateFromCache() {
  const c = readBootCache(); if (!c) return false;
  try { applyMe(c.me); setAstros(c.astros); S.meAt = 0; S.fromCache = true; return true; }
  catch { Object.assign(S, { profile: null, wallet: null, live: null, astros: [], astroMap: {}, fromCache: false }); clearBootCache(); return false; }
}
// After a cached paint: fetch fresh data and bring the screen up to date without making it jump.
// A route may define .sig() (a string of everything it shows that the refresh can change) and .patch()
// (in-place updates for small values such as the bell dot). Same signature -> patch in place, no re-render.
// Otherwise re-render (keeping the scroll position) only if the data changed and the user has not moved on.
const routeSig = r => { try { const f = routes[r] && routes[r].sig; return typeof f === 'function' ? String(f()) : null; } catch { return null; } };
async function refreshFromNetwork(route) {
  const before = JSON.stringify([{ ...S.me, session: null }, S.astros]);
  const view = routes[route], sig0 = S.route === route ? routeSig(route) : null;
  const [, astros] = await Promise.all([loadMe(), sb.from('astro_astrologers').select('*').order('sort').then(({ data, error }) => { if (error) throw error; return data; })]);
  if (Array.isArray(astros) && astros.length) setAstros(astros);
  S.fromCache = false; writeBootCache();
  const changed = JSON.stringify([{ ...S.me, session: null }, S.astros]) !== before || !!S.live;
  const busy = document.querySelector('#sheetRoot .sheet') || (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));
  if (!changed || S.route !== route || busy || navBusy) return changed;
  document.querySelectorAll('[data-bal]').forEach(e => e.textContent = rupee(S.wallet?.balance));
  if (sig0 !== null && routes[route] === view && routeSig(route) === sig0) { try { view.patch && view.patch(); } catch {} return changed; }
  const sc = document.querySelector('#view .scroll'), top = sc ? sc.scrollTop : 0;
  await render();
  const sc2 = document.querySelector('#view .scroll'); if (sc2 && top && S.route === route) sc2.scrollTop = top;
  return changed;
}

function applyMe(me) {
  S.profile = me.profile; S.wallet = me.wallet; S.live = isLive(me.session) ? me.session : null;
  S.meta = { ai: me.ai_live, payments: me.payments, pricing: me.pricing };
  // Newer `me` fields (may be missing on older backends).
  S.me = me; S.meAt = Date.now();
  S.unread = Number(me.unread) || 0;
  S.favs = Array.isArray(me.profile?.favs) ? me.profile.favs : (S.favs || []);
  S.busy = Array.isArray(me.busy) ? me.busy : [];
  S.firstRecharge = !!me.first_recharge_eligible;
  return me;
}
async function loadMe() {
  const me = applyMe(await api('me'));
  writeBootCache();
  return me;
}
async function loadAstros() {
  if (S.astros.length) return;
  const { data, error } = await sb.from('astro_astrologers').select('*').order('sort');
  if (error) throw error;
  setAstros(data); writeBootCache();
}
async function refreshWallet() {
  const { data } = await sb.from('astro_wallets').select('*').single();
  if (data) { S.wallet = data; if (S.me) S.me.wallet = data; writeBootCache(); }
  document.querySelectorAll('[data-bal]').forEach(e => e.textContent = rupee(S.wallet?.balance));
}
const passOn = () => S.wallet?.pass_until && new Date(S.wallet.pass_until) > new Date();

// ---------- birth details: skip and ask later ----------
const NEEDS_CHART = ['kundli', 'first', 'reading'];
const birthSkipped = () => { try { return localStorage.getItem('zo-birth-skipped') === '1'; } catch { return false; } };
function skipBirth() { try { localStorage.setItem('zo-birth-skipped', '1'); } catch {} go('#/home'); }
function needBirth(why) {
  if (!birthSkipped()) return go('#/onboard');
  const what = why === 'kundli' ? 'your Kundli' : why === 'chat' ? 'chatting with an astrologer' : 'this';
  setView(`${topbar('Birth details needed')}<div class="scroll"><div class="card col" style="text-align:center;gap:12px"><p class="h2">Add your birth details</p><p class="mut">You need these for ${esc(what)}. Astrologers read your Kundli to answer you. It takes 30 seconds.</p><a class="btn" href="#/onboard">Add birth details</a><a class="btn2" href="#/home">Not now</a></div></div>`);
}

// ---------- router ----------
const routes = {};
const TABBED = ['home', 'chats', 'kundli', 'tarot', 'profile'];
const routeOf = h => (String(h || '').match(/^#\/([^/?]*)/) || [, 'home'])[1] || 'home';
// Wraps a promise so a hung network call becomes a 'network' error (shows Retry instead of a stuck splash).
const netTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => { const e = new Error('network'); e.code = 'network'; rej(e); }, ms))]);
function go(h) { if (location.hash === h) render(); else location.hash = h; }

// In-app navigation stack of visited hash routes (the Android back button walks this, never the browser history).
// Home and login are roots; a tab root sits directly on Home; revisiting an entry truncates back to it.
const NAV = [];
function trackNav(h) {
  const name = routeOf(h);
  if (name === 'home' || name === 'login') { NAV.length = 0; NAV.push(h); return; }
  if (TABBED.includes(name)) { NAV.length = 0; NAV.push('#/home', h); return; }
  const i = NAV.lastIndexOf(h);
  if (i >= 0) NAV.length = i + 1; else NAV.push(h);
}
// navBusy: a back navigation was started and the render for its target has not finished yet (capped at 1.2 s).
let navBusy = false, navBusyT = 0, navGen = 0, refreshing = false;
function setNavBusy(on) { navBusy = on; clearTimeout(navBusyT); if (on) { navGen++; navBusyT = setTimeout(() => { navBusy = false; }, 1200); } }
// Go to the previous in-app screen (Home when there is none). Uses location.replace so the browser history never grows
// and nothing ever steps outside the app's own page.
function navBack() {
  const cur = location.hash || '#/home';
  if (NAV.length && NAV[NAV.length - 1] === cur) NAV.pop();
  const to = NAV[NAV.length - 1] || '#/home';
  setNavBusy(true);
  if (to === cur) { render(); return to; }
  location.replace(to);
  return to;
}

// Render tokens: every render gets a sequence number. A render that a newer navigation has overtaken is "stale":
// it may still be awaiting the network (e.g. Wallet's refreshWallet) when the user is already on Settings.
// setView() drops a stale paint, and a stale render never shows the fatal screen or runs S.after.
// Identity: paints made synchronously inside a route function are attributed exactly (paintOwner). A paint made
// after an await cannot be attributed, so it is treated as stale when an older render is still in flight and the
// newest render has already painted (or finished). Older renders count as in flight for at most 10 s.
let renderSeq = 0, paintOwner = 0, newestPainted = false;
const inflight = new Map(); // seq -> start time
const isNewest = seq => seq === renderSeq;
function staleInFlight() { const now = Date.now(); for (const [k, t] of inflight) { if (k < renderSeq && now - t < 10000) return true; } return false; }
async function render() {
  const my = ++renderSeq; newestPainted = false; inflight.set(my, Date.now());
  clearTimers(); closeSheet();
  const h = location.hash || '#/home';
  const [, name, arg] = h.match(/^#\/([^/]*)\/?(.*)$/) || [, 'home', ''];
  trackNav(h);
  const gen = navGen; // only a render that started after the back press may clear navBusy
  try { return await renderRoute(name, arg, my); }
  finally { inflight.delete(my); if (isNewest(my)) newestPainted = true; if (navBusy && gen === navGen) setNavBusy(false); }
}
async function renderRoute(name, arg, my) {
  const fatal = e => { if (isNewest(my)) renderFatal(e); };
  // Painted from the boot cache: trust the stored session for this paint, the background refresh re-checks it.
  let session;
  if (S.fromCache && S.profile) session = { cached: true };
  else {
    try { session = (await netTimeout(sb.auth.getSession(), 10000)).data.session; } catch (e) { return fatal(e); }
  }
  if (!isNewest(my)) return; // overtaken while checking the session
  if (!session && name !== 'login') return go('#/login');
  if (session && !S.profile && name !== 'login') {
    try { await netTimeout(Promise.all([loadMe(), loadAstros()]), 15000); } catch (e) { return fatal(e); }
    if (!isNewest(my)) return;
  }
  // Birth details can be skipped; they are asked for again before anything that needs a Kundli.
  if (session && S.profile && !S.profile.chart && !['onboard', 'login'].includes(name)) {
    if (!birthSkipped() || NEEDS_CHART.includes(name)) return needBirth(NEEDS_CHART.includes(name) ? name : '');
  }
  S.route = name;
  const tabbed = TABBED.includes(name);
  $('#tabs').hidden = !tabbed;
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === name));
  const fn = routes[name] || routes.home;
  let shown;
  paintOwner = my; // paints during the route's synchronous part belong to this render
  try { shown = Promise.resolve(fn(decodeURIComponent(arg || ''))); } catch (e) { shown = Promise.reject(e); } finally { paintOwner = 0; }
  if (S.fromCache && !refreshing && name !== 'login') {
    refreshing = true;
    refreshFromNetwork(name).catch(e => console.warn('background refresh', e && (e.code || e.message))).finally(() => { refreshing = false; });
  }
  try { await shown; } catch (e) { console.error(e); fatal(e); }
  if (!isNewest(my)) return;
  // One-shot hook for work that must run after the next screen has rendered (e.g. a sheet that render() would close).
  const after = S.after; S.after = null; if (typeof after === 'function') { try { after(); } catch (e) { console.error(e); } }
}
function renderFatal(e) {
  $('#tabs').hidden = true;
  $('#view').innerHTML = `<div class="boot"><img class="st-logo" src="img/icon-192.png" alt=""><p class="h2">Couldn't connect</p><p class="mut">${esc(errText(e))}</p><button class="btn3" id="retry">Retry</button></div>`;
  $('#retry').onclick = () => { S.profile = null; S.fromCache = false; render(); };
}
window.addEventListener('hashchange', render);
function setView(html) {
  const owner = paintOwner;
  const stale = owner ? !isNewest(owner) : (staleInFlight() && newestPainted);
  if (stale) {
    // Paint from an overtaken render: build it off-screen so the caller's own lookups still work, show nothing.
    console.warn('setView: dropped a paint from a stale navigation');
    const off = document.createElement('main'); off.className = 'view'; off.innerHTML = html; return off;
  }
  if (!owner || isNewest(owner)) newestPainted = newestPainted || !!owner || !staleInFlight();
  const v = $('#view'); v.innerHTML = html; return v;
}
const topbar = (title, back = true, right = '') => `<header class="top">${back ? `<button class="ibtn" data-back aria-label="Back">${ICON.back}</button>` : ''}<h1>${esc(title)}</h1>${right}</header>`;
const walletPill = () => `<a class="wpill" href="#/wallet" aria-label="Wallet">${ICON.wallet.replace('<svg', '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"')}<b data-bal>${rupee(S.wallet?.balance)}</b></a>`;
document.addEventListener('click', e => { if (e.target.closest('[data-back]')) navBack(); });

// ---------- Android hardware back (Capacitor @capacitor/app; no-op in a plain browser) ----------
// Sheet open -> close it (as a scrim tap, so its onClose runs). Tab root other than Home -> Home.
// Any other screen -> previous screen on the in-app stack (Home if empty). Home or login -> "Press back again
// to exit", and a second press within 2 s minimises the app. Presses within 350 ms of the last one, or while a
// back navigation has not rendered yet, are ignored. Never touches history.back(), so it cannot leave the page.
const TAB_ROOTS = ['chats', 'kundli', 'tarot', 'profile'];
const BACK_DEBOUNCE = 350, EXIT_WINDOW = 2000;
let lastBackAt = -1e9, exitArmedAt = -1e9;
function onHardwareBack() {
  const now = Date.now();
  if (now - lastBackAt < BACK_DEBOUNCE) return 'ignored';
  lastBackAt = now;
  if (navBusy) return 'busy';
  const scrim = document.querySelector('#sheetRoot .scrim');
  if (scrim) { scrim.click(); return 'sheet'; }
  if (document.querySelector('#sheetRoot .sheet')) { closeSheet(); return 'sheet'; }
  const name = routeOf(location.hash || '#/home');
  if (name === 'home' || name === 'login') {
    if (now - exitArmedAt > EXIT_WINDOW) { exitArmedAt = now; toast('Press back again to exit', EXIT_WINDOW); return 'arm'; }
    exitArmedAt = -1e9; $('#toast').hidden = true;
    const App = window.Capacitor?.Plugins?.App;
    if (App) { const p = App.minimizeApp ? App.minimizeApp() : App.exitApp && App.exitApp(); if (p && p.catch) p.catch(() => App.exitApp && App.exitApp()); }
    return 'exit';
  }
  if (TAB_ROOTS.includes(name)) { NAV.length = 0; setNavBusy(true); go('#/home'); return 'home'; }
  navBack();
  return 'back';
}
(function wireBack() {
  try {
    const cap = window.Capacitor, App = cap?.Plugins?.App;
    if (!App || !App.addListener || (cap.isNativePlatform && !cap.isNativePlatform())) return;
    App.addListener('backButton', () => { try { onHardwareBack(); } catch (e) { console.error(e); } });
  } catch (e) { console.error('back button', e); }
})();

// ---------- sheets ----------
function openSheet(html, onClose) {
  const root = $('#sheetRoot');
  root.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  root.onclick = e => { if (e.target.matches('[data-close]')) { closeSheet(); onClose && onClose(); } };
  return $('.sheet', root);
}
function closeSheet() { const r = $('#sheetRoot'); if (r) r.innerHTML = ''; }
// In-app confirm (native confirm() looks wrong in the Android WebView and blocks the UI thread).
function ask(title, body, yes = 'Yes', no = 'Cancel') {
  return new Promise(res => {
    const sh = openSheet(`<p class="h2">${esc(title)}</p>${body ? `<p class="mut">${esc(body)}</p>` : ''}<button class="btn" id="askY">${esc(yes)}</button><button class="btn2" id="askN">${esc(no)}</button>`, () => res(false));
    $('#askY', sh).onclick = () => { closeSheet(); res(true); };
    $('#askN', sh).onclick = () => { closeSheet(); res(false); };
  });
}

// ---------- login ----------
routes.login = async () => {
  const { data: { session } } = await sb.auth.getSession();
  if (session) return go('#/home');
  let phone = '';
  const v = setView(`<div class="scroll">
    <div class="hero"><img class="logo" src="img/icon-192.png" alt=""><div class="ttl">ASTRO</div><p class="mut">Talk to AI astrologers. Kundli, daily horoscope and Tarot.</p></div>
    <div id="step"></div>
    <p class="small" style="text-align:center">Demo build. Payments run in test mode and never move real money.</p></div>`);
  const step = $('#step', v);
  const phoneStep = () => {
    step.innerHTML = `<div class="col card"><p class="h2">Login with mobile</p>
      <div class="fld"><label for="ph">Mobile number</label><div class="phone-in"><span class="cc">+91</span><input id="ph" class="inp" inputmode="numeric" autocomplete="tel-national" maxlength="10" placeholder="98XXXXXXXX" value="${esc(phone)}"></div><p class="err-t" id="e" hidden></p></div>
      <button class="btn" id="go">Get OTP</button></div>`;
    const ph = $('#ph'); ph.focus();
    const submit = async () => {
      phone = ph.value.replace(/\D/g, ''); const b = $('#go'); b.disabled = true; b.textContent = 'Sending…';
      try { const r = await api('otp.request', { phone }); otpStep(r.demo_code); }
      catch (e) { const er = $('#e'); er.textContent = errText(e); er.hidden = false; ph.classList.add('err'); b.disabled = false; b.textContent = 'Get OTP'; }
    };
    $('#go').onclick = submit; ph.onkeydown = e => { if (e.key === 'Enter') submit(); };
  };
  const otpStep = demo => {
    step.innerHTML = `<div class="col card"><p class="h2">Enter OTP</p><p class="mut">Sent to +91 ${esc(phone)} · <button class="link" id="chg">Change</button></p>
      ${demo ? `<div class="demo"><span class="grow">Demo mode: no SMS is sent. Your OTP is</span><b>${esc(demo)}</b><button class="btn3" id="fill">Fill</button></div>` : ''}
      <div class="otp">${[0,1,2,3,4,5].map(i => `<input inputmode="numeric" maxlength="1" aria-label="Digit ${i + 1}" data-i="${i}">`).join('')}</div>
      <p class="err-t" id="e" hidden></p>
      <button class="btn" id="ver">Verify and continue</button>
      <button class="link" id="resend" disabled>Resend OTP in <span id="cd">30</span>s</button></div>`;
    const ins = [...step.querySelectorAll('.otp input')]; ins[0].focus();
    ins.forEach((inp, i) => {
      inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(-1); if (inp.value && ins[i + 1]) ins[i + 1].focus(); if (ins.every(x => x.value)) verify(); };
      inp.onkeydown = e => { if (e.key === 'Backspace' && !inp.value && ins[i - 1]) ins[i - 1].focus(); };
      inp.onpaste = e => { const t = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6); if (t.length === 6) { e.preventDefault(); t.split('').forEach((c, k) => ins[k].value = c); verify(); } };
    });
    if (demo) $('#fill').onclick = () => { demo.split('').forEach((c, k) => ins[k].value = c); verify(); };
    $('#chg').onclick = phoneStep;
    let cd = 30; const t = every(1000, () => { cd--; const c = $('#cd'); if (c) c.textContent = cd; if (cd <= 0) { clearInterval(t); const r = $('#resend'); if (r) { r.disabled = false; r.textContent = 'Resend OTP'; } } });
    $('#resend').onclick = async () => { try { const r = await api('otp.request', { phone }); otpStep(r.demo_code); toast('New OTP sent'); } catch (e) { toast(errText(e)); } };
    let busy = false;
    async function verify() {
      if (busy) return; busy = true; const b = $('#ver'); b.disabled = true; b.textContent = 'Verifying…';
      try {
        const r = await api('otp.verify', { phone, code: ins.map(x => x.value).join('') });
        await sb.auth.setSession({ access_token: r.session.access_token, refresh_token: r.session.refresh_token });
        S.profile = null; go(r.is_new ? '#/onboard' : '#/home');
      } catch (e) { const er = $('#e'); er.textContent = errText(e) + (e.data?.attempts_left != null ? ` ${e.data.attempts_left} attempts left.` : ''); er.hidden = false; ins.forEach(x => x.value = ''); ins[0].focus(); b.disabled = false; b.textContent = 'Verify and continue'; busy = false; }
    }
    $('#ver').onclick = verify;
  };
  phoneStep();
};

// ---------- onboarding / edit birth details ----------
routes.onboard = async (mode) => {
  const p = S.profile || {}; const editing = mode === 'edit';
  const sel = new Set(p.interests || []); let gender = p.gender || '';
  const v = setView(`${editing ? topbar('Birth details') : '<header class="top"><h1>Your birth details</h1></header>'}<div class="scroll">
    ${editing ? '' : '<p class="mut">Your Kundli is made from these. Astrologers use it to answer you. You can change them later.</p>'}
    <div class="fld"><label for="nm">Full name</label><input id="nm" class="inp" autocomplete="name" maxlength="40" value="${esc(p.name || '')}"></div>
    <div class="fld"><label>Gender</label><div class="seg">${['female', 'male', 'other'].map(g => `<button type="button" class="chip${gender === g ? ' on' : ''}" data-g="${g}">${g[0].toUpperCase() + g.slice(1)}</button>`).join('')}</div></div>
    <div class="fld"><label for="dob">Date of birth</label><input id="dob" class="inp" type="date" min="1920-01-01" max="${new Date().toISOString().slice(0, 10)}" value="${esc(p.dob || '')}"></div>
    <div class="fld"><label for="tob">Time of birth (optional)</label><input id="tob" class="inp" type="time" value="${esc((p.tob || '').slice(0, 5))}" ${p.tob_unknown ? 'disabled' : ''}>
      <label class="chk"><input type="checkbox" id="tu" ${p.tob_unknown ? 'checked' : ''}> I don't know my birth time</label></div>
    <div class="fld"><label for="pob">Place of birth</label><input id="pob" class="inp" list="cities" autocomplete="off" placeholder="City, e.g. Lucknow" value="${esc(p.place || '')}"><datalist id="cities">${CITIES.map(c => `<option value="${c}">`).join('')}</datalist></div>
    <div class="fld"><label>What's on your mind? (optional)</label><div class="wrap" id="ints">${INTERESTS.map(i => `<button type="button" class="chip${sel.has(i) ? ' on' : ''}" data-i="${esc(i)}">${esc(i)}</button>`).join('')}</div></div>
    <p class="err-t" id="e" hidden></p>
    <button class="btn" id="save">${editing ? 'Save and update Kundli' : 'Make my Kundli'}</button></div>`);
  v.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { gender = b.dataset.g; v.querySelectorAll('[data-g]').forEach(x => x.classList.toggle('on', x === b)); });
  v.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { const i = b.dataset.i; sel.has(i) ? sel.delete(i) : sel.add(i); b.classList.toggle('on'); });
  $('#tu').onchange = e => { $('#tob').disabled = e.target.checked; };
  $('#save').onclick = async () => {
    const b = $('#save'); b.disabled = true; b.textContent = 'Calculating…';
    try {
      const r = await api('profile.save', { name: $('#nm').value, gender, dob: $('#dob').value, tob: $('#tu').checked ? null : ($('#tob').value || null), tob_unknown: $('#tu').checked || !$('#tob').value, place: $('#pob').value, interests: [...sel], fast_timers: !!p.fast_timers });
      S.profile = r.profile; toast(editing ? 'Kundli updated' : `Namaste ${r.profile.name.split(' ')[0]}! Your Kundli is ready.`); go(editing ? '#/kundli' : '#/home');
    } catch (e) { const er = $('#e'); er.textContent = errText(e); er.hidden = false; b.disabled = false; b.textContent = editing ? 'Save and update Kundli' : 'Make my Kundli'; }
  };
};

// ---------- home ----------
function suggestedAstro() {
  const sid = S.me?.suggested_astrologer_id; if (sid && S.astroMap[sid]) return S.astroMap[sid];
  const it = S.profile?.interests || [];
  // Best specialist for the first chosen area (earlier position in their list wins), then the next areas.
  for (const area of it) {
    const c = S.astros.filter(a => (a.areas || []).includes(area) && !(S.busy || []).includes(a.id)).sort((x, y) => x.areas.indexOf(area) - y.areas.indexOf(area));
    if (c.length) return c[0];
  }
  return S.astroMap.aarohi || S.astros[0];
}
const pricingLine = a => !S.wallet?.trial_used ? `<span class="tag g">First chat ${S.profile?.fast_timers ? '30 sec' : '2 min'} free</span>` : passOn() && S.wallet.pass_minutes > 0 ? `<span class="tag m">Zo Pass · ${S.wallet.pass_minutes} min left</span>` : `<span class="tag">${rupee(a.rate)}/min</span>`;

routes.home = async () => {
  const c = S.profile.chart, first = (S.profile.name || '').split(' ')[0];
  const sug = suggestedAstro();
  const v = setView(`<header class="top"><div class="brand"><img src="img/icon-192.png" alt=""><span>ASTRO</span></div>${walletPill()}</header>
  <div class="scroll">
    ${S.live ? `<a class="card row" href="#/chat/${esc(S.live.astrologer_id)}" style="border-color:var(--orange)">${avatar(S.live.astrologer_id, 'sm')}<div class="grow"><p class="h2">Chat in progress</p><p class="small">Tap to return to ${esc(S.astroMap[S.live.astrologer_id]?.first_name)}</p></div><span class="btn3">Open</span></a>` : ''}
    <a class="zcard" href="#/horoscope/${c.moonS}"><div class="gly">${GLYPH[c.moonS]}</div><div class="grow"><p class="small" style="color:#E9DDFF">Namaste ${esc(first)} · ${esc(RASHI[c.moonS])} rashi</p><p class="h2" id="hT">Today's horoscope</p><p class="small" id="hL" style="color:#E9DDFF">Loading…</p></div></a>
    <div class="tiles">
      <a class="tile" href="#/chats"><span class="ic">💬</span>Chat</a>
      <a class="tile" href="#/kundli"><span class="ic">✦</span>Kundli</a>
      <a class="tile" href="#/tarot"><span class="ic">🂠</span>Tarot</a>
      <a class="tile" href="#/horoscope/${c.moonS}"><span class="ic">☾</span>Horoscope</a>
    </div>
    <div class="card col"><div class="row">${avatar(sug.id, 'lg')}<div class="grow"><p class="small gold">Recommended for you</p><p class="h2">${esc(sug.name)}</p><p class="small">${esc(sug.spec)} · ★ ${sug.rating}</p><div style="margin-top:6px">${pricingLine(sug)}</div></div></div>
      <p class="mut" style="font-style:italic">"${esc(sug.quote)}"</p><a class="btn" href="#/astro/${esc(sug.id)}">Chat with ${esc(sug.first_name)}</a></div>
    <p class="sec">AI astrologers online <a href="#/chats">See all</a></p>
    <div class="hs">${S.astros.map(a => `<a class="mini" href="#/astro/${esc(a.id)}">${avatar(a.id)}<span class="nm">${esc(a.first_name)}</span><span class="small">${esc(a.short)}</span></a>`).join('')}</div>
    ${passOn() ? `<a class="zp" href="#/wallet"><div class="grow"><p class="t">ZO PASS ACTIVE</p><p class="small" style="color:#FFE7BF">${S.wallet.pass_minutes} chat min · ${S.wallet.pass_tarot} Tarot left · till ${fmtD(S.wallet.pass_until)}</p></div></a>`
      : `<a class="zp" href="#/wallet?pass"><div class="grow"><p class="t">ZO PASS</p><p class="small" style="color:#FFE7BF">30 chat minutes, 3 Tarot readings, full Kundli for 30 days. One-time payment, no auto-renew.</p></div><div style="text-align:right"><p class="p">₹199</p><span class="small">/30 days</span></div></a>`}
  </div>`);
  try { const h = await api('horoscope', { sign: c.moonS }); const l = $('#hL', v); if (l) l.textContent = h.text.split('. ')[0] + '.'; }
  catch { const l = $('#hL', v); if (l) l.textContent = 'Tap to read today\'s horoscope.'; }
};

// ---------- chats tab ----------
routes.chats = async () => {
  const v = setView(`${topbar('Astro chats', false, walletPill())}<div class="scroll">
    <p class="sec">Talk to an astrologer</p><div class="col" id="list">${S.astros.map(a => `<a class="astro" href="#/astro/${esc(a.id)}">${avatar(a.id)}<div class="grow"><p class="nm">${esc(a.name)}</p><p class="small">${esc(a.spec)} · ${esc(a.langs)}</p><p class="small">★ ${a.rating} · ${Number(a.reviews).toLocaleString('en-IN')} chats · ${esc(a.experience || '')}</p></div><div class="col" style="align-items:flex-end;gap:6px">${pricingLine(a)}<span class="btn3">Chat</span></div></a>`).join('')}</div>
    <p class="sec">Your conversations</p><div class="card" id="inbox"><p class="small">Loading…</p></div></div>`);
  const { data } = await sb.from('astro_messages').select('astrologer_id,content,role,created_at').neq('role', 'system').order('id', { ascending: false }).limit(300);
  const seen = new Map(); (data || []).forEach(m => { if (!seen.has(m.astrologer_id)) seen.set(m.astrologer_id, m); });
  const box = $('#inbox', v);
  box.innerHTML = seen.size ? [...seen.values()].map(m => { const a = S.astroMap[m.astrologer_id] || {}; return `<a class="thr" href="#/chat/${esc(m.astrologer_id)}">${avatar(m.astrologer_id, 'sm', false)}<div class="grow"><div class="row"><p class="h2 grow" style="font-size:15px">${esc(a.name)}</p><span class="small">${fmtDT(m.created_at)}</span></div><p class="small one">${m.role === 'user' ? 'You: ' : ''}${esc(m.content)}</p></div></a>`; }).join('') : '<p class="empty">No chats yet. Your first chat is free.</p>';
};

// ---------- astrologer profile ----------
routes.astro = async (id) => {
  const a = S.astroMap[id]; if (!a) return go('#/chats');
  const v = setView(`${topbar(a.first_name, true, walletPill())}<div class="scroll">
    <div class="col" style="align-items:center;text-align:center">${avatar(a.id, 'lg')}<p class="h1">${esc(a.name)}</p><p class="mut">${esc(a.spec)}</p>
      <div class="wrap" style="justify-content:center"><span class="tag">★ ${a.rating}</span><span class="tag m">${Number(a.reviews).toLocaleString('en-IN')} chats</span><span class="tag g">${esc(a.experience || '')}</span><span class="tag">AI astrologer</span></div></div>
    <div class="card"><p class="mut" style="font-style:italic">"${esc(a.quote)}"</p></div>
    <div class="card"><div class="kv"><span>Languages</span><span>${esc(a.langs)}</span></div><div class="kv"><span>Expertise</span><span>${esc(a.short)}</span></div><div class="kv"><span>Price</span><span>${rupee(a.rate)}/min</span></div></div>
    <p class="sec">People often ask</p><div class="wrap">${(a.asks || []).map(q => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    <div id="cta"></div>
    <p class="small" style="text-align:center">AI astrologer trained on Vedic astrology. For guidance only, not medical, legal or financial advice.</p></div>`);
  const cta = $('#cta', v);
  const w = S.wallet, trial = !w.trial_used, pass = passOn() && w.pass_minutes > 0;
  const live = S.live && S.live.astrologer_id === id;
  const label = live ? 'Return to chat' : trial ? `Start free chat · ${S.profile.fast_timers ? '30 sec' : '2 min'}` : pass ? `Chat · uses Zo Pass minutes` : `Chat · ${rupee(a.rate)}/min`;
  cta.innerHTML = `<button class="btn" id="start">${label}</button><p class="small" style="text-align:center;margin-top:8px">${live ? '' : trial ? `Free trial, then you choose whether to continue at ${rupee(a.rate)}/min. Nothing is charged automatically.` : pass ? `${w.pass_minutes} Zo Pass minutes left.` : `Billed per minute from wallet (balance ${rupee(w.balance)}). End anytime.`}</p>`;
  const start = async (q) => {
    if (live) return go('#/chat/' + id + (q ? '?q=' + encodeURIComponent(q) : ''));
    if (S.live && S.live.astrologer_id !== id && !(await ask(`End your chat with ${S.astroMap[S.live.astrologer_id]?.first_name}?`, 'Only one chat can run at a time. Your current chat will end and you will see its summary in Chats.', 'End it and start new'))) return;
    const b = $('#start'); b.disabled = true; b.textContent = 'Connecting…';
    try { const r = await api('chat.start', { astrologer_id: id }); S.live = r.state; await refreshWallet(); go('#/chat/' + id + (q ? '?q=' + encodeURIComponent(q) : '')); }
    catch (e) {
      b.disabled = false; b.textContent = label;
      if (e.code === 'need_recharge') Z.rechargeSheet({ need: a.rate, rate: a.rate, reason: `You need at least ${rupee(a.rate)} to chat with ${a.first_name}.`, after: () => routes.astro(id) });
      else toast(errText(e));
    }
  };
  $('#start').onclick = () => start();
  v.querySelectorAll('[data-q]').forEach(b => b.onclick = () => start(b.dataset.q));
};

// ---------- chat ----------
routes.chat = async (arg) => {
  const [id, qs] = arg.split('?'); const a = S.astroMap[id]; if (!a) return go('#/chats');
  const preset = qs && qs.startsWith('q=') ? decodeURIComponent(qs.slice(2)) : '';
  let st = S.live && S.live.astrologer_id === id ? S.live : null;
  let stAt = Date.now(), sending = false, lastId = 0;
  const v = setView(`<header class="chat-top"><button class="ibtn" data-back aria-label="Back">${ICON.back}</button>${avatar(id, 'sm')}<div class="grow"><p class="nm">${esc(a.name)}</p><p class="st" id="cst">${st ? 'Online · AI astrologer' : 'Chat history'}</p></div><button class="btn3" id="endB" ${st ? '' : 'hidden'} style="background:#7A1F1F;border-color:#FF9C9C">End</button></header>
    <div class="bill" id="bill" ${st ? '' : 'hidden'}></div>
    <div class="msgs" id="msgs" aria-live="polite"></div>
    <div class="qs" id="qs"></div>
    <div class="chatin" id="cin"><textarea id="tx" rows="1" placeholder="Type your question…" maxlength="1000" aria-label="Message"></textarea><button class="send" id="sendB" aria-label="Send">${ICON.send}</button></div>`);
  const box = $('#msgs', v), tx = $('#tx', v);
  const scroll = () => { box.scrollTop = box.scrollHeight; };
  const addMsg = m => {
    if (m.id && m.id <= lastId) return; if (m.id) lastId = m.id;
    const el = document.createElement('div');
    if (m.role === 'system') { el.className = 'sysm'; el.textContent = m.content; }
    else { el.className = 'bub ' + (m.role === 'user' ? 'u' : 'a'); el.textContent = m.content; const t = document.createElement('span'); t.className = 'meta'; t.textContent = fmtT(m.created_at || Date.now()); if (m.meta?.offline) el.dataset.offline = '1'; el.appendChild(t); }
    box.appendChild(el);
  };
  const loadMsgs = async () => {
    const { data } = await sb.from('astro_messages').select('*').eq('astrologer_id', id).gt('id', lastId).order('id').limit(200);
    (data || []).forEach(addMsg); scroll();
  };
  await loadMsgs();
  if (!st) {
    const btn = document.createElement('div'); btn.style.cssText = 'padding:10px 12px calc(10px + var(--safe-b));background:#1A0A2E';
    btn.innerHTML = `<button class="btn">${!S.wallet.trial_used ? 'Start free chat' : `Start new chat · ${rupee(a.rate)}/min`}</button>`;
    $('#cin').replaceWith(btn); $('#qs').hidden = true; btn.querySelector('button').onclick = () => go('#/astro/' + id);
    if (!box.children.length) box.innerHTML = '<p class="empty">No messages yet.</p>';
    return;
  }
  // suggestions
  $('#qs').innerHTML = (a.asks || []).map(q => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join('');
  $('#qs').onclick = e => { const b = e.target.closest('[data-q]'); if (b) { tx.value = b.dataset.q; send(); } };

  const renderBill = () => {
    if (!st) return;
    const el = $('#bill'); const lag = (Date.now() - stAt) / 1000;
    let html = '';
    if (st.status === 'active' && st.mode === 'trial') html = `<span class="grow"><span class="tag g">FREE TRIAL</span><span class="clock">${mmss(st.trial_left - lag)}</span> left</span><span class="small">then ${rupee(st.rate)}/min</span>`;
    else if (st.status === 'active' && st.mode === 'paid') html = `<span class="grow"><span class="tag">${rupee(st.rate)}/min</span><span class="clock">${mmss(st.minute_left - lag)}</span> left in minute ${st.minutes_billed}</span><span class="small">Spent ${rupee(st.amount_billed)} · Bal <b data-bal>${rupee(st.balance)}</b></span>`;
    else if (st.status === 'active' && st.mode === 'pass') html = `<span class="grow"><span class="tag m">ZO PASS</span><span class="clock">${mmss(st.minute_left - lag)}</span> left in minute</span><span class="small">${st.pass_minutes} pass min left</span>`;
    else if (st.status === 'awaiting_consent') html = `<span class="grow"><span class="tag g">TRIAL OVER</span> Continue only if you want</span>`;
    else if (st.status === 'locked') html = `<span class="grow"><span class="tag r">PAUSED</span> Low balance, nothing charged</span>`;
    else html = `<span class="grow"><span class="tag">ENDED</span></span>`;
    el.innerHTML = html;
    const blocked = st.status !== 'active';
    tx.disabled = blocked; $('#sendB').disabled = blocked || sending;
    tx.placeholder = blocked ? (st.status === 'ended' ? 'Chat ended' : 'Chat paused') : 'Type your question…';
    // local countdown hit zero: ask the server (the clock of record)
    if (st.status === 'active' && ((st.mode === 'trial' && st.trial_left - lag <= 0) || (st.mode !== 'trial' && st.minute_left - lag <= 0)) && !tick.busy) tick();
  };
  const setState = async (ns) => {
    const prev = st; st = ns; stAt = Date.now(); S.live = ns.status === 'ended' ? null : ns;
    if (S.wallet) { S.wallet.balance = ns.balance; S.wallet.pass_minutes = ns.pass_minutes; }
    renderBill();
    if (!prev || prev.status !== ns.status || prev.minutes_billed !== ns.minutes_billed) await loadMsgs();
    if (ns.status === 'ended') return showSummary(ns);
    if ((ns.status === 'awaiting_consent' || ns.status === 'locked') && !$('#sheetRoot .sheet')) lockSheet();
  };
  async function tick() {
    tick.busy = true;
    try { const r = await api('chat.tick', { session_id: st.session_id }); await setState(r.state); }
    catch (e) { if (e.code === 'network') $('#cst').textContent = 'Reconnecting…'; }
    finally { tick.busy = false; }
  }
  async function send() {
    const text = tx.value.trim(); if (!text || sending || st.status !== 'active') return;
    sending = true; tx.value = ''; tx.style.height = '';
    addMsg({ role: 'user', content: text, created_at: new Date().toISOString() });
    const ty = document.createElement('div'); ty.className = 'typing'; ty.innerHTML = '<i></i><i></i><i></i>'; box.appendChild(ty); scroll();
    $('#cst').textContent = `${a.first_name} is typing…`; renderBill();
    try {
      const r = await api('chat.send', { session_id: st.session_id, text });
      ty.remove();
      if (r.blocked) { toast('Chat is paused'); }
      lastId = Math.max(lastId, 0); box.lastElementChild?.classList.contains('bub') && box.lastElementChild.remove(); // replace optimistic bubble with server copy
      await setState(r.state); await loadMsgs();
    } catch (e) {
      ty.remove();
      const er = document.createElement('div'); er.className = 'sysm'; er.innerHTML = `Message not delivered: ${esc(errText(e))} <button class="link" style="padding:0 4px">Retry</button>`;
      er.querySelector('button').onclick = () => { er.remove(); box.lastElementChild?.classList.contains('u') && box.lastElementChild.remove(); tx.value = text; send(); };
      box.appendChild(er); scroll();
    } finally { sending = false; $('#cst').textContent = 'Online · AI astrologer'; renderBill(); }
  }
  $('#sendB').onclick = send;
  tx.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  tx.oninput = () => { tx.style.height = 'auto'; tx.style.height = Math.min(120, tx.scrollHeight) + 'px'; };
  $('#endB').onclick = async () => { if (!(await ask('End this chat?', 'You will only be charged for minutes already used.', 'End chat', 'Keep chatting'))) return; try { const r = await api('chat.end', { session_id: st.session_id }); await setState(r.state); } catch (e) { toast(errText(e)); } };

  function lockSheet() {
    const w = S.wallet, trialOver = st.status === 'awaiting_consent', pass = passOn() && w.pass_minutes > 0, can = pass || w.balance >= st.rate;
    const sh = openSheet(`<p class="h2">${trialOver ? 'Your free trial is over' : 'Chat paused: balance is low'}</p>
      <p class="mut">${trialOver ? `Want to keep talking to ${esc(a.first_name)}? It's ${rupee(st.rate)}/min, billed one minute at a time. You can end anytime.` : `You need ${rupee(st.rate)} for the next minute. Nothing was charged for this minute.`}</p>
      <div class="card"><div class="kv"><span>Wallet balance</span><span data-bal>${rupee(w.balance)}</span></div>${pass ? `<div class="kv"><span>Zo Pass minutes</span><span>${w.pass_minutes}</span></div>` : ''}</div>
      ${can ? `<button class="btn" id="cont">${pass ? 'Continue with Zo Pass' : `Continue · ${rupee(st.rate)}/min`}</button>` : `<button class="btn" id="rch">Recharge wallet</button>`}
      ${!passOn() ? `<button class="btn2" id="pass">Get Zo Pass · ₹199 / 30 days</button>` : ''}
      <button class="link" id="end" style="align-self:center">End chat</button>`);
    const cont = $('#cont', sh); if (cont) cont.onclick = async () => { cont.disabled = true; try { const r = await api('chat.continue', { session_id: st.session_id }); closeSheet(); await setState(r.state); } catch (e) { cont.disabled = false; if (e.code === 'need_recharge') { closeSheet(); Z.rechargeSheet({ need: st.rate, rate: st.rate, after: lockSheet }); } else toast(errText(e)); } };
    const rch = $('#rch', sh); if (rch) rch.onclick = () => { closeSheet(); Z.rechargeSheet({ need: st.rate, rate: st.rate, after: lockSheet }); };
    const ps = $('#pass', sh); if (ps) ps.onclick = () => { closeSheet(); Z.payFlow('pass', 199, lockSheet); };
    $('#end', sh).onclick = async () => { closeSheet(); const r = await api('chat.end', { session_id: st.session_id }); await setState(r.state); };
  }
  function showSummary(s) {
    clearTimers();
    $('#endB').hidden = true; $('#qs').hidden = true;
    const mins = s.mode === 'trial' && !s.minutes_billed ? 'Free trial' : `${s.minutes_billed} min${s.pass_minutes_used ? ` (${s.pass_minutes_used} on Zo Pass)` : ''}`;
    let rating = 0;
    const sh = openSheet(`<div class="col" style="align-items:center;text-align:center">${avatar(id, 'lg', false)}<p class="h2">Chat with ${esc(a.first_name)} ended</p><p class="small">${s.end_reason === 'idle' ? 'Ended after 2 minutes of no activity.' : ''}</p></div>
      <div class="card"><div class="kv"><span>Duration billed</span><span>${mins}</span></div><div class="kv"><span>Charged</span><span>${rupee(s.amount_billed)}</span></div><div class="kv"><span>Wallet balance</span><span>${rupee(s.balance)}</span></div></div>
      <p class="sec" style="justify-content:center">Rate ${esc(a.first_name)}</p><div class="stars">${[1,2,3,4,5].map(i => `<button data-r="${i}" aria-label="${i} stars">★</button>`).join('')}</div>
      <a class="btn" href="#/home">Done</a><a class="btn2" href="#/chats">Talk to someone else</a>`, () => go('#/home'));
    sh.querySelectorAll('[data-r]').forEach(b => b.onclick = () => { rating = +b.dataset.r; sh.querySelectorAll('[data-r]').forEach(x => x.classList.toggle('on', +x.dataset.r <= rating)); api('chat.rate', { session_id: s.session_id, rating }).then(() => toast('Thanks for rating')).catch(() => {}); });
    const cin = $('#cin'); if (cin) cin.hidden = true;
  }

  every(1000, renderBill);
  every(15000, () => { if (!document.hidden) tick(); });   // heartbeat: server bills and detects idle
  document.onvisibilitychange = () => { if (!document.hidden && S.route === 'chat' && st) tick(); };
  await tick();
  if (preset && st.status === 'active') { tx.value = preset; send(); }
  else tx.focus();
};

// ---------- payments ----------
const minRate = () => Math.min(...S.astros.map(a => Number(a.rate)).filter(n => n > 0), Infinity) === Infinity ? 20 : Math.min(...S.astros.map(a => Number(a.rate)).filter(n => n > 0));
function rechargeSheet({ need = 0, reason = '', after, rate = 0 } = {}) {
  const r0 = rate > 0 ? rate : minRate();
  const packs = S.meta.pricing?.packs || [50, 100, 200, 500, 1000];
  const short = need > 0 ? Math.max(1, need - (Number(S.wallet?.balance) || 0)) : 100;
  let amt = packs.find(p => p >= short) || packs[packs.length - 1];
  const sh = openSheet(`<p class="h2">Add money to wallet</p>${reason ? `<p class="mut">${esc(reason)}</p>` : ''}
    <p class="small">Balance <b data-bal>${rupee(S.wallet.balance)}</b> · Chat ${rate > 0 ? '' : 'from '}${rupee(r0)}/min</p>
    <div class="packs">${packs.map(p => `<button class="pack${p === amt ? ' on' : ''}" data-p="${p}">${rupee(p)}<small>${rate > 0 ? '' : 'up to '}${Math.floor(p / r0)} min chat</small></button>`).join('')}</div>
    <button class="btn" id="pay">Add ${rupee(amt)}</button>
    <p class="small" style="text-align:center">Test mode. No real money moves.</p>`);
  sh.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { amt = +b.dataset.p; sh.querySelectorAll('[data-p]').forEach(x => x.classList.toggle('on', x === b)); $('#pay', sh).textContent = 'Add ' + rupee(amt); });
  $('#pay', sh).onclick = () => { closeSheet(); Z.payFlow('recharge', amt, after); };
}

async function payFlow(purpose, amount, after) {
  let order;
  try { order = await api('pay.create', { purpose, amount }); } catch (e) { return toast(errText(e)); }
  if (order.provider === 'razorpay' && window.Razorpay !== undefined) return razorpay(order, after);
  if (order.provider === 'razorpay') { await loadScript('https://checkout.razorpay.com/v1/checkout.js').catch(() => {}); if (window.Razorpay) return razorpay(order, after); }
  const label = purpose === 'pass' ? 'Zo Pass · 30 days' : 'Wallet recharge';
  const sh = openSheet(`<div class="row"><p class="h2 grow">Pay ${rupee(amount)}</p><span class="tag r">TEST MODE</span></div>
    <p class="mut">${esc(label)} · Astro</p>
    <div class="testpay">This is a test checkout. No money is taken. Pick an outcome to see how the app handles it.</div>
    <div class="upi">${['PhonePe', 'Google Pay', 'Paytm', 'Other UPI app'].map((u, i) => `<label><input type="radio" name="upi" ${i === 0 ? 'checked' : ''}><span class="grow">${u}</span></label>`).join('')}</div>
    ${purpose === 'pass' ? '<p class="small">One-time payment for 30 days. Auto-renew is off. We will remind you before it ends.</p>' : ''}
    <button class="btn" id="ok">Pay ${rupee(amount)} (test success)</button>
    <button class="btn2" id="no">Simulate failed payment</button>`);
  const settle = async (outcome) => {
    sh.innerHTML = '<div class="boot" style="padding:30px"><div class="spin"></div><p>Confirming payment…</p></div>';
    try {
      const r = await api('pay.confirm', { payment_id: order.payment_id, outcome, reason: outcome === 'success' ? null : 'Bank declined (test)' });
      await refreshWallet();
      if (r.status === 'paid') {
        sh.innerHTML = `<svg class="big-ok" viewBox="0 0 88 88" role="img" aria-label="Payment successful"><circle cx="44" cy="44" r="40" fill="#123A2A" stroke="#7EE2B0" stroke-width="3"/><path d="M28 45l11 11 21-23" fill="none" stroke="#7EE2B0" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <p class="h2" style="text-align:center">${purpose === 'pass' ? 'Zo Pass active' : rupee(amount) + ' added'}</p><p class="mut" style="text-align:center">${purpose === 'pass' ? `30 chat minutes and 3 Tarot readings till ${fmtD(r.pass_until)}.` : `New balance ${rupee(r.balance)}.`}</p>
          <button class="btn" id="done">Continue</button>`;
      } else {
        sh.innerHTML = `<svg class="big-ok" viewBox="0 0 88 88" role="img" aria-label="Payment failed"><circle cx="44" cy="44" r="40" fill="#3A1218" stroke="#FF7A8A" stroke-width="3"/><path d="M30 30l28 28M58 30L30 58" stroke="#FF7A8A" stroke-width="5" stroke-linecap="round"/></svg>
          <p class="h2" style="text-align:center">Payment failed</p><p class="mut" style="text-align:center">${esc(r.reason || 'Declined')}. No money was taken and nothing was added. It is listed in your transactions.</p>
          <button class="btn" id="retry">Try again</button><button class="link" id="done" style="align-self:center">Not now</button>`;
        $('#retry', sh).onclick = () => { closeSheet(); Z.payFlow(purpose, amount, after); };
      }
      $('#done', sh).onclick = () => { closeSheet(); after ? after() : render(); };
    } catch (e) { sh.innerHTML = `<p class="h2">Couldn't confirm payment</p><p class="mut">${esc(errText(e))}</p><button class="btn" id="done">Close</button>`; $('#done', sh).onclick = closeSheet; }
  };
  $('#ok', sh).onclick = () => settle('success');
  $('#no', sh).onclick = () => settle('failure');
}
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
function razorpay(order, after) {
  const rz = new window.Razorpay({
    key: order.key_id, order_id: order.order_id, amount: order.amount * 100, currency: 'INR', name: 'Astro',
    description: order.purpose === 'pass' ? 'Zo Pass · 30 days' : 'Wallet recharge', theme: { color: '#6E22B0' },
    prefill: { contact: S.profile?.phone ? '+91' + S.profile.phone : undefined },
    handler: async (resp) => { try { const r = await api('pay.confirm', { payment_id: order.payment_id, ...resp }); await refreshWallet(); toast(r.status === 'paid' ? 'Payment successful' : 'Payment failed'); } catch (e) { toast(errText(e)); } after ? after() : render(); },
    modal: { ondismiss: async () => { await api('pay.confirm', { payment_id: order.payment_id, reason: 'Checkout closed' }).catch(() => {}); toast('Payment cancelled. No money taken.'); } },
  });
  rz.on('payment.failed', async (r) => { await api('pay.confirm', { payment_id: order.payment_id, reason: r.error?.description || 'Payment failed' }).catch(() => {}); });
  rz.open();
}

// ---------- wallet ----------
routes.wallet = async (arg) => {
  await refreshWallet();
  const w = S.wallet;
  const v = setView(`${topbar('Wallet')}<div class="scroll">
    <div class="card col"><p class="small">Wallet balance</p><p class="bal" data-bal>${rupee(w.balance)}</p><p class="small">Chat from ${rupee(minRate())}/min</p><button class="btn" id="add">Add money</button></div>
    ${passOn() ? `<div class="zp"><div class="grow"><p class="t">ZO PASS ACTIVE</p><p class="small" style="color:#FFE7BF">${w.pass_minutes} chat min · ${w.pass_tarot} Tarot · till ${fmtD(w.pass_until)}. Auto-renew off.</p></div></div>`
      : `<div class="zp" id="pass"><div class="grow"><p class="t">ZO PASS</p><p class="small" style="color:#FFE7BF">30 chat minutes · 3 Tarot readings · full Kundli · 30 days</p><p class="small" style="color:#FFE7BF;margin-top:4px">One-time payment. No auto-renew, no hidden debits.</p></div><div style="text-align:right"><p class="p">₹199</p><span class="btn3" style="margin-top:6px">Buy</span></div></div>`}
    <p class="sec">Transactions</p><div class="card" id="tx"><p class="small">Loading…</p></div></div>`);
  $('#add', v).onclick = () => Z.rechargeSheet({ after: () => routes.wallet() });
  const p = $('#pass', v); if (p) p.onclick = () => Z.payFlow('pass', 199, () => routes.wallet());
  if (arg === '?pass' && p) p.click();
  const { data } = await sb.from('astro_transactions').select('*').order('created_at', { ascending: false }).limit(100);
  const sign = t => t.direction === 'credit' ? '+' : t.direction === 'debit' ? '−' : '';
  $('#tx', v).innerHTML = data?.length ? data.map(t => `<div class="txn"><div class="grow"><p>${esc(t.label)}</p><p class="small">${fmtDT(t.created_at)}${t.balance_after != null ? ' · bal ' + rupee(t.balance_after) : ''}</p></div><span class="amt ${t.direction === 'credit' ? 'ok' : t.direction === 'failed' ? 'bad' : ''}">${t.direction === 'failed' ? 'Failed' : t.kind === 'pass_minute' ? 'Pass' : sign(t) + rupee(t.amount)}</span></div>`).join('') : '<p class="empty">No transactions yet.</p>';
};

// ---------- kundli ----------
function chartSVG(c) {
  const pos = [[100, 56], [52, 30], [30, 52], [56, 100], [30, 148], [52, 172], [100, 150], [148, 172], [172, 148], [146, 100], [172, 52], [148, 30]];
  const nm = { Su: 'Su', Mo: 'Mo', Ra: 'Ra', Ke: 'Ke' };
  let t = ''; for (let h = 1; h <= 12; h++) { const sign = ((c.lagS + h - 1) % 12) + 1; const [x, y] = pos[h - 1]; const pl = (c.houses[h] || []).map(k => nm[k] || k).join(' ');
    t += `<text x="${x}" y="${y - 6}" fill="#B9ACD8" font-size="10" text-anchor="middle">${sign}</text>` + (pl ? `<text x="${x}" y="${y + 9}" fill="#F3EEFF" font-size="12" font-weight="700" text-anchor="middle">${pl}</text>` : '') + (h === 1 ? `<text x="${x}" y="${y + 22}" fill="#F5B53F" font-size="9" text-anchor="middle">Lagna</text>` : ''); }
  return `<svg class="kchart" viewBox="0 0 200 200" role="img" aria-label="North Indian lagna chart"><rect x="4" y="4" width="192" height="192" fill="#1B0C33" stroke="#53308A" stroke-width="2"/><path d="M4 4L196 196M196 4L4 196M100 4L196 100L100 196L4 100Z" fill="none" stroke="#F5B53F" stroke-width="1.6"/>${t}</svg>`;
}
routes.kundli = async () => {
  const p = S.profile, c = p.chart;
  setView(`${topbar('Kundli', false, `<a class="ibtn" href="#/onboard/edit" aria-label="Edit birth details"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></a>`)}<div class="scroll">
    <div class="card col"><div class="row"><div class="grow"><p class="h2">${esc(p.name)}</p><p class="small">${fmtD(p.dob)} · ${p.tob_unknown ? 'time unknown' : esc((p.tob || '').slice(0, 5))} · ${esc(p.place)}</p></div><span class="tag">${GLYPH[c.moonS]} ${esc(RASHI[c.moonS])}</span></div>
      ${chartSVG(c)}
      <p class="small" style="text-align:center">Su Sun · Mo Moon · Ra Rahu · Ke Ketu. Numbers are signs.</p></div>
    <div class="card"><div class="kv"><span>Lagna (ascendant)</span><span>${esc(c.lagna)}${c.tobKnown ? '' : ' (approx.)'}</span></div><div class="kv"><span>Rashi (moon sign)</span><span>${esc(c.rashi)} · ${esc(c.rashi_en)}</span></div><div class="kv"><span>Sun sign</span><span>${esc(c.sun)}</span></div><div class="kv"><span>Nakshatra</span><span>${esc(c.nak)} · pada ${c.pada}</span></div><div class="kv"><span>Current mahadasha</span><span class="gold">${esc(c.cur)} till ${fmtD(c.curTo)}</span></div></div>
    ${c.approxPlace ? '<p class="small">We did not recognise the birth place, so Delhi coordinates were used. Edit to a major city for better accuracy.</p>' : ''}
    <p class="sec">Vimshottari dasha</p><div class="card dasha">${c.dasha.map(d => `<div class="kv${d.lord === c.cur ? ' cur' : ''}"><span>${esc(d.lord)}</span><span>${fmtD(d.from)} – ${fmtD(d.to)}</span></div>`).join('')}</div>
    <div class="card col"><div class="row">${avatar('vishnu')}<div class="grow"><p class="h2">Ask Pandit ji about your Kundli</p><p class="small">Dosh, dasha effects and simple remedies</p></div></div><a class="btn" href="#/astro/vishnu">Chat with Pandit ji</a></div>
  </div>`);
};

// ---------- horoscope ----------
routes.horoscope = async (arg) => {
  let sign = Number.isFinite(+arg) && arg !== '' ? +arg : S.profile.chart.moonS;
  const v = setView(`${topbar('Daily horoscope')}<div class="scroll"><div class="hs" id="signs">${RASHI.map((r, i) => `<button class="chip${i === sign ? ' on' : ''}" data-s="${i}">${GLYPH[i]} ${r}</button>`).join('')}</div><div id="hb" class="col"></div></div>`);
  const load = async () => {
    const hb = $('#hb', v); hb.innerHTML = '<div class="boot" style="padding:40px"><div class="spin"></div></div>';
    try {
      const h = await api('horoscope', { sign });
      const sc = h.scores || {};
      hb.innerHTML = `<div class="zcard" style="cursor:default"><div class="gly">${GLYPH[sign]}</div><div class="grow"><p class="h2">${RASHI[sign]} · ${RASHI_EN[sign]}</p><p class="small" style="color:#E9DDFF">${fmtD(h.day)}${sign === S.profile.chart.moonS ? ' · your rashi' : ''}</p></div></div>
        <div class="card col"><p>${esc(h.text)}</p></div>
        <div class="card"><div class="kv"><span>Love</span><span style="text-align:right">${esc(h.love)}</span></div><div class="kv"><span>Career</span><span style="text-align:right">${esc(h.career)}</span></div><div class="kv"><span>Money</span><span style="text-align:right">${esc(h.money)}</span></div></div>
        <div class="tiles" style="grid-template-columns:repeat(3,1fr)"><div class="tile"><span class="small">Lucky colour</span>${esc(h.lucky_color)}</div><div class="tile"><span class="small">Lucky number</span>${esc(h.lucky_number)}</div><div class="tile"><span class="small">Lucky time</span>${esc(h.lucky_time)}</div></div>
        <div class="card scores">${['love', 'career', 'money', 'health'].map(k => `<div><p class="small" style="text-transform:capitalize">${k}</p><div class="bar"><i style="width:${(Number(sc[k]) || 3) * 20}%"></i></div></div>`).join('')}</div>
        <a class="btn" href="#/astro/${esc(suggestedAstro().id)}">Get a personal reading</a>`;
    } catch (e) { hb.innerHTML = `<p class="empty">${esc(errText(e))}</p>`; }
  };
  v.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { sign = +b.dataset.s; v.querySelectorAll('[data-s]').forEach(x => x.classList.toggle('on', x === b)); history.replaceState(null, '', '#/horoscope/' + sign); load(); });
  load();
};

// ---------- tarot ----------
routes.tarot = async () => {
  await refreshWallet();
  const w = S.wallet; let topic = 'Love', picks = [];
  const priceLabel = () => passOn() && w.pass_tarot > 0 ? `Free with Zo Pass (${w.pass_tarot} left)` : !w.free_tarot_used ? 'First reading free' : `₹${S.meta.pricing?.tarot || 49} from wallet`;
  const v = setView(`${topbar('Tarot', false, walletPill())}<div class="scroll">
    <div class="row">${avatar('rhea')}<div class="grow"><p class="h2">Tarot with Rhea</p><p class="small">Think of your question, then pick 3 cards.</p></div></div>
    <div class="wrap" id="topics">${['Love', 'Career', 'Money', 'Family', 'General'].map(t => `<button class="chip${t === topic ? ' on' : ''}" data-t="${t}">${t}</button>`).join('')}</div>
    <input id="q" class="inp" maxlength="300" placeholder="Your question (optional)">
    <div class="deck" id="deck">${[0,1,2,3,4,5].map(i => `<button class="tc" data-c="${i}" aria-label="Card ${i + 1}">✦</button>`).join('')}</div>
    <p class="small" id="pk" style="text-align:center">Pick 3 cards · 0 of 3</p>
    <button class="btn" id="rev" disabled>Reveal reading · ${esc(priceLabel())}</button>
    <p class="sec">Past readings</p><div class="col" id="past"><p class="small">Loading…</p></div></div>`);
  v.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { topic = b.dataset.t; v.querySelectorAll('[data-t]').forEach(x => x.classList.toggle('on', x === b)); });
  v.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { const i = +b.dataset.c; if (picks.includes(i)) picks = picks.filter(x => x !== i); else if (picks.length < 3) picks.push(i); v.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', picks.includes(+x.dataset.c))); $('#pk').textContent = `Pick 3 cards · ${picks.length} of 3`; $('#rev').disabled = picks.length < 3; });
  const showReading = r => {
    const sh = openSheet(`<p class="h2">Your reading · ${esc(r.topic || '')}</p>${r.question ? `<p class="mut">"${esc(r.question)}"</p>` : ''}
      ${r.cards.map(c => `<div class="tcard"><div class="tface${c.reversed ? ' rev' : ''}">${esc(c.name)}</div><div><p class="small gold">${esc(c.position)}${c.reversed ? ' · reversed' : ''}</p><p class="h2" style="font-size:15px">${esc(c.name)}</p></div></div>`).join('')}
      <div class="card"><p style="white-space:pre-wrap">${esc(r.reading)}</p></div>
      <a class="btn" href="#/astro/rhea">Ask Rhea a follow-up</a><button class="link" data-close style="align-self:center">Close</button>`);
    sh.querySelector('[data-close]').onclick = closeSheet;
  };
  $('#rev').onclick = async () => {
    const b = $('#rev'); b.disabled = true; b.textContent = 'Rhea is reading your cards…';
    try { const r = await api('tarot.draw', { topic, question: $('#q').value }); await refreshWallet(); showReading(r.reading); routes.tarot.past(v); picks = []; v.querySelectorAll('[data-c]').forEach(x => x.classList.remove('on')); b.textContent = 'Reveal reading · ' + priceLabel(); $('#pk').textContent = 'Pick 3 cards · 0 of 3'; }
    catch (e) { b.disabled = false; b.textContent = 'Reveal reading · ' + priceLabel(); if (e.code === 'need_recharge') Z.rechargeSheet({ need: 49, reason: 'A Tarot reading costs ₹49.', after: () => routes.tarot() }); else toast(errText(e)); }
  };
  routes.tarot.past = async (root) => {
    const { data } = await sb.from('astro_tarot').select('*').order('created_at', { ascending: false }).limit(10);
    const box = $('#past', root); if (!box) return;
    box.innerHTML = data?.length ? data.map((r, i) => `<button class="card row" data-r="${i}" style="text-align:left;cursor:pointer"><div class="grow"><p class="h2" style="font-size:15px">${esc(r.topic)} · ${r.cards.map(c => esc(c.name)).join(', ')}</p><p class="small">${fmtDT(r.created_at)} · ${r.paid_via === 'wallet' ? rupee(r.price) : r.paid_via === 'pass' ? 'Zo Pass' : 'Free'}</p></div></button>`).join('') : '<p class="small">No readings yet.</p>';
    box.querySelectorAll('[data-r]').forEach(b => b.onclick = () => showReading(data[+b.dataset.r]));
  };
  routes.tarot.past(v);
};

// ---------- profile ----------
routes.profile = async () => {
  const p = S.profile;
  const v = setView(`${topbar('Profile', false, walletPill())}<div class="scroll">
    <div class="card row"><div class="av lg" style="display:flex;align-items:center;justify-content:center;font-size:32px;font-weight:800">${esc((p.name || '?')[0])}</div><div class="grow"><p class="h2">${esc(p.name)}</p><p class="small">+91 ${esc(p.phone)}</p><p class="small">${GLYPH[p.chart.moonS]} ${esc(p.chart.rashi)} rashi · ${esc(p.chart.lagna)} lagna</p></div></div>
    <div class="card"><a class="kv" href="#/onboard/edit"><span>Birth details</span><span class="gold">Edit ›</span></a><a class="kv" href="#/wallet"><span>Wallet and transactions</span><span class="gold" data-bal>${rupee(S.wallet.balance)}</span></a><a class="kv" href="#/chats"><span>Chat history</span><span class="gold">›</span></a></div>
    <div class="card col"><label class="chk"><input type="checkbox" id="ft" ${p.fast_timers ? 'checked' : ''}> Fast demo timers</label><p class="small">For demos: 30 second free trial and 30 second billing minutes on new chats. Off for real users.</p></div>
    <div class="card"><div class="kv"><span>AI replies</span><span class="${S.meta.ai ? 'ok' : 'gold'}">${S.meta.ai ? 'Live (Claude)' : 'Built-in'}</span></div><div class="kv"><span>Payments</span><span class="gold">${S.meta.payments === 'razorpay_test' ? 'Razorpay test mode' : 'Built-in test mode'}</span></div><div class="kv"><span>Login</span><span class="gold">Phone OTP (demo, no SMS)</span></div></div>
    <button class="btn2" id="out">Log out</button>
    <p class="small" style="text-align:center">Astro demo · AI astrologers give guidance, not professional advice. Tele-MANAS helpline 14416.</p></div>`);
  $('#ft', v).onchange = async e => { try { const r = await api('settings.save', { fast_timers: e.target.checked }); S.profile = r.profile; toast(e.target.checked ? 'Fast timers on for new chats' : 'Fast timers off'); } catch (er) { toast(errText(er)); } };
  $('#out', v).onclick = async () => { clearBootCache(); await sb.auth.signOut(); Object.assign(S, { profile: null, wallet: null, live: null, fromCache: false }); go('#/login'); };
};

// ---------- boot ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') { S.profile = null; S.fromCache = false; clearBootCache(); } });
// Signed-in cold start with a valid cache: state is ready before the modules load, so the first render paints Home
// without waiting on the network (mod-onboard skips the S01 splash when S.fromCache is set).
hydrateFromCache();

// Shared kit for feature modules (web/mod-*.js). Modules register or override routes on ZO.routes
// and can add ERR messages. First render waits until every module script has loaded.
window.ZO = { CFG, sb, FN, S, routes, ERR, RASHI, RASHI_EN, GLYPH, INTERESTS, CITIES, ICON,
  $, esc, rupee, mmss, fmtD, fmtT, isLive, fmtDT, avatar, toast, clearTimers, every, api, errText, loadMe, loadAstros, refreshWallet, passOn,
  go, render, renderFatal, navBack, NAV, clearBootCache, skipBirth, birthSkipped, needBirth, setView, topbar, walletPill, openSheet, closeSheet, ask, suggestedAstro, pricingLine, rechargeSheet, payFlow, chartSVG, loadScript, onHardwareBack, _back: onHardwareBack };
// First render as soon as the document is parsed: the mod scripts after app.js are synchronous, so they have all
// registered their routes by DOMContentLoaded. No waiting for images or fonts (the old window 'load').
let started = false;
const start = () => { if (started) return; started = true; render(); };
window.ZO.start = start;
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();

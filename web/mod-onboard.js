/* mod-onboard.js: onboarding module (S01 splash, S02 language, S03/S04 login, S05 birth details,
   S06 life areas, S07 making Kundli, S08 first reading, S09 notification soft ask,
   S33 connection-lost banner, S36 update / maintenance). Uses window.ZO (see bottom of app.js). */
(() => {
'use strict';
const Z = window.ZO;
if (!Z) return;
const { $, esc } = Z;
const BOOT = Date.now();
const APP_VERSION = (Z.CFG && Z.CFG.appVersion) || '1.0.0';
const STORE_URL = 'https://play.google.com/store/apps/details?id=app.zoastro.demo';

Object.assign(Z.ERR, {
  too_young: 'Astro is for people aged 13 and above.',
  gender_required: 'Select your gender.',
  rate_limited: 'Too many attempts. Please wait a bit and try again.',
});

// ---------- small helpers ----------
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  json(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
};
const SS = {
  json(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { sessionStorage.removeItem(k); } catch {} },
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => { const e = new Error('timeout'); e.code = 'timeout'; throw e; })]);
const cmpVer = (a, b) => {
  const pa = String(a || '0').split('.').map(n => parseInt(n, 10) || 0), pb = String(b || '0').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
};
const unknownAction = e => e && (e.code === 'unknown_action' || e.status === 404);
async function session() { try { const { data } = await Z.sb.auth.getSession(); return data && data.session; } catch { return null; } }

// ---------- language (S02) ----------
const LANGS = [
  { id: 'hinglish', name: 'Hinglish', sub: 'Hindi + English mix · "Aapka din kaisa rahega"' },
  { id: 'hindi', name: 'हिन्दी', sub: 'Hindi in Devanagari' },
  { id: 'english', name: 'English', sub: 'Plain English' },
];
const TAG = { hinglish: 'Apne sitaron se baat karo', hindi: 'अपने सितारों से बात करें', english: 'Talk to the stars, get real answers' };
const getLang = () => LS.get('zo-lang') || (Z.S.profile && Z.S.profile.language) || 'hinglish';
const langChosen = () => !!LS.get('zo-lang');
function setLang(l) { LS.set('zo-lang', l); }
async function syncLangToProfile() {
  const l = LS.get('zo-lang'); if (!l) return;
  if (Z.S.profile && Z.S.profile.language === l) return;
  try { const r = await Z.api('settings.save', { language: l }); if (r && r.profile) Z.S.profile = r.profile; } catch {}
}
Z.getLang = getLang;

// ---------- S33 connection-lost banner ----------
// "Timer paused" only while a chat can actually bill; otherwise a plain note. While offline, <html> carries
// .zo-offline so every presence dot turns neutral (CSS), and they come back without a re-render.
let netDown = false, onlineAt = 0, probeT = 0;
// Android WebViews do not reliably fire window 'online'/'offline' (or keep navigator.onLine current), so in the
// APK the @capacitor/network plugin is the source of truth: nativeNet is its last 'connected' value (null = no
// plugin / no answer yet, then navigator.onLine is the fallback, as in the web build).
let nativeNet = null;
const osOffline = () => nativeNet === null ? navigator.onLine === false : !nativeNet;
const chatLive = () => { try { const l = Z.S && Z.S.live; return !!(Z.isLive ? Z.isLive(l) : l && l.status !== 'ended'); } catch { return false; } };
const netText = () => chatLive() ? 'No internet · timer paused · you won\'t be charged' : 'No internet. Showing saved data.';
function banner(show) {
  const app = $('#app'); if (!app) return;
  let b = $('#zoNet');
  if (show) {
    if (!b) {
      b = document.createElement('div'); b.id = 'zoNet'; b.className = 'ob-net'; b.setAttribute('role', 'alert');
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M12 19h.01M3 3l18 18"/></svg><span class="grow ob-net-t"></span><button class="ob-net-r" type="button">Retry</button>';
      app.insertBefore(b, app.firstChild);
      $('.ob-net-r', b).onclick = () => { probe(); if (!osOffline()) Z.render(); };
    }
    const t = $('.ob-net-t', b), txt = netText(); if (t.textContent !== txt) t.textContent = txt;
    b.hidden = false;
  } else if (b) b.hidden = true;
}
function setNet(down) {
  if (down === netDown) { if (down) banner(true); return; } // refresh the wording (a chat may have started or ended)
  netDown = down; banner(down);
  document.documentElement.classList.toggle('zo-offline', down);
  clearInterval(probeT); probeT = 0;
  if (down) probeT = setInterval(probe, 5000); // WebViews do not always fire 'online': check for ourselves
  else { onlineAt = Date.now(); Z.toast('Back online'); }
}
// Cheap public request; any HTTP answer at all means we are connected again.
function probe() {
  if (!netDown || !Z.FN || osOffline()) return;
  realFetch(Z.FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: Z.CFG.supabaseKey, Authorization: 'Bearer ' + Z.CFG.supabaseKey }, body: JSON.stringify({ action: 'config' }) })
    .then(() => setNet(false), () => {});
}
function onNetStatus(s) {
  if (!s || typeof s.connected !== 'boolean') return;
  nativeNet = s.connected;
  if (s.connected) { onlineAt = Date.now(); setNet(false); } else setNet(true);
}
// Window events are the fallback (web build); once the native plugin has answered they are ignored.
window.addEventListener('offline', () => { if (nativeNet === null) setNet(true); });
window.addEventListener('online', () => { if (nativeNet === null) { onlineAt = Date.now(); setNet(false); } });
window.addEventListener('hashchange', () => { if (netDown) setTimeout(() => banner(true), 0); });
if (navigator.onLine === false) setTimeout(() => { if (nativeNet === null) setNet(true); }, 0);
(function nativeNetwork() {
  let N = null;
  try { N = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Network; } catch {}
  if (!N) return;
  try { if (typeof N.addListener === 'function') Promise.resolve(N.addListener('networkStatusChange', onNetStatus)).catch(() => {}); } catch {}
  try { if (typeof N.getStatus === 'function') Promise.resolve(N.getStatus()).then(s => setTimeout(() => onNetStatus(s), 0), () => {}); } catch {}
})();
// Every astro-api / supabase call goes through window.fetch at call time; watch it for network failures.
// A request that was already in flight when the connection came back may still fail: that must not re-show the banner.
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  const ours = Z.CFG && url.startsWith(Z.CFG.supabaseUrl);
  const t0 = Date.now();
  try {
    const r = await realFetch(input, init);
    if (ours && netDown) setNet(false);
    return r;
  } catch (e) {
    if (ours && !(e && e.name === 'AbortError') && (t0 > onlineAt || osOffline())) setNet(true);
    throw e;
  }
};
Z.netBanner = () => { if (netDown) banner(true); };
Z.netDown = () => netDown;

// ---------- config + S36 ----------
let CONF = null;
async function appVersion() {
  try {
    const App = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (App && App.getInfo) { const i = await withTimeout(App.getInfo(), 500); if (i && i.version) return i.version; }
  } catch {}
  return APP_VERSION;
}
async function fetchConfig() {
  // Raw fetch (not Z.api): config is public and must never trigger the 401 sign-out path.
  const s = await session();
  const r = await window.fetch(Z.FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: Z.CFG.supabaseKey, Authorization: 'Bearer ' + ((s && s.access_token) || Z.CFG.supabaseKey) }, body: JSON.stringify({ action: 'config' }) });
  if (!r.ok) return null;
  const j = await r.json().catch(() => null);
  return j && typeof j === 'object' && !j.error ? j : null;
}
Z.config = () => CONF;
function gateState(conf, ver) {
  if (!conf) return null;
  if (conf.min_version && cmpVer(ver, conf.min_version) < 0) return 'update';
  const m = conf.maintenance;
  if (m && (!m.until || new Date(m.until) > new Date())) return 'maintenance';
  return null;
}
function showGate(kind, conf, ver) {
  const app = $('#app'); if (!app) return;
  let g = $('#zoGate');
  if (!g) { g = document.createElement('div'); g.id = 'zoGate'; g.className = 'ob-gate'; app.appendChild(g); }
  if (kind === 'update') {
    g.innerHTML = `<div class="ob-gate-in"><div class="ob-gate-ic">⬆</div><p class="h1">Update required</p>
      <p class="mut">This version of Astro (${esc(ver)}) is no longer supported. Please update to version ${esc(conf.latest_version || conf.min_version)} to keep chatting with your astrologers.</p>
      <a class="btn" href="${esc(STORE_URL)}" target="_blank" rel="noopener">Update now</a>
      <p class="small">Your wallet balance and chats are safe.</p></div>`;
  } else {
    const m = conf.maintenance || {};
    const until = m.until ? new Date(m.until) : null;
    const when = until && !isNaN(until) ? until.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
    g.innerHTML = `<div class="ob-gate-in"><div class="ob-gate-ic">☾</div><p class="h1">We'll be right back</p>
      <p class="mut">${esc(m.message || 'Astro is under scheduled maintenance. Running chats are paused and you will not be charged.')}</p>
      ${when ? `<div class="card ob-until"><span class="small">Back by</span><b class="gold">${esc(when)}</b></div>` : ''}
      <button class="btn2" id="gateRetry">Try again</button></div>`;
    $('#gateRetry', g).onclick = async () => {
      const b = $('#gateRetry', g); b.disabled = true; b.textContent = 'Checking…';
      const c = await fetchConfig().catch(() => null);
      if (c) CONF = c;
      if (!gateState(CONF, ver)) { g.remove(); Z.render(); } else { b.disabled = false; b.textContent = 'Try again'; Z.toast('Still under maintenance'); }
    };
  }
}

// ---------- S01 splash (overlay over the router's first render) ----------
// index.html already paints an identical boot splash inside #view, so this overlay lands on the same pixels
// (no logo pop replay, shimmer phase synced). When app.js painted Home from the boot cache (S.fromCache), skip it.
const SHIM_MS = 1600;
const syncShim = root => root.querySelectorAll('.ob-shim').forEach(x => { x.style.animationDelay = -(performance.now() % SHIM_MS) + 'ms'; });
function splash() {
  const app = $('#app'); if (!app) return;
  const t0 = Date.now();
  let ver = APP_VERSION;
  const cfgP = (async () => { ver = await appVersion(); return fetchConfig(); })().catch(() => null);
  // A late config answer can still raise the gate.
  cfgP.then(c => { if (c && !CONF) { CONF = c; const g = gateState(c, ver); if (g) showGate(g, c, ver); } });
  if (Z.S.fromCache) return; // cached Home paints right away; the gate check above still runs
  const boot = document.querySelector('#view .st-boot');
  if (boot) syncShim(boot);
  const el = document.createElement('div'); el.id = 'zoSplash'; el.className = 'ob-splash' + (boot ? ' ob-cont' : '');
  el.innerHTML = `<img class="ob-logo" src="img/icon-192.png" alt=""><div class="ob-ttl">ASTRO</div><p class="ob-tag">${esc(TAG[getLang()] || TAG.hinglish)}</p><div class="ob-shim" aria-hidden="true"></div><div class="ob-stars" aria-hidden="true"></div>`;
  app.appendChild(el); syncShim(el);
  const hide = () => { el.classList.add('out'); setTimeout(() => el.remove(), 260); };
  // Max 1.5 s on screen, min 0.6 s so the brand registers.
  withTimeout(cfgP, 1500).catch(() => null).then(async c => {
    if (c) CONF = c;
    // The boot splash has been on screen since first paint, so count the minimum from page start in that case.
    const left = 600 - (boot ? performance.now() : Date.now() - t0); if (left > 0) await sleep(left);
    const g = gateState(CONF, ver); if (g) showGate(g, CONF, ver);
    hide();
  });
}
splash();

// ---------- S02 / S03 / S04 login ----------
const prevLogin = Z.routes.login;
Z.routes.login = async (arg) => {
  if (await session()) return Z.go('#/home');
  if (arg === 'language' || !langChosen()) return languageScreen();
  const v = Z.setView(`<div class="scroll">
    <div class="hero ob-hero"><img class="logo" src="img/icon-192.png" alt=""><div class="ttl">ASTRO</div><p class="mut">Talk to AI astrologers. Kundli, daily horoscope and Tarot.</p></div>
    <div id="step"></div>
    <p class="small" style="text-align:center">Demo build. Payments run in test mode and never move real money.</p></div>`);
  const step = $('#step', v);
  let phone = SS.json('zo-phone') || '';
  const phoneStep = (err) => {
    step.innerHTML = `<div class="col card"><p class="h2">Login with mobile</p>
      <div class="fld"><label for="ph">Mobile number</label><div class="phone-in"><span class="cc">🇮🇳 +91</span><input id="ph" class="inp" inputmode="numeric" autocomplete="tel-national" maxlength="10" placeholder="98XXXXXXXX" value="${esc(phone)}"></div><p class="err-t" id="e" hidden></p></div>
      <button class="btn" id="go" disabled>Get OTP</button>
      <p class="small ob-terms">By continuing you agree to our <button type="button" class="ob-inl" id="tos">Terms</button> and <button type="button" class="ob-inl" id="pp">Privacy Policy</button>. Astrology readings are for guidance and entertainment only.</p>
      <button class="link ob-lang" id="lg">Language: ${esc((LANGS.find(l => l.id === getLang()) || LANGS[0]).name)} · Change</button></div>`;
    const ph = $('#ph', step), go = $('#go', step), er = $('#e', step);
    const showErr = t => { er.textContent = t; er.hidden = !t; ph.classList.toggle('err', !!t); };
    const valid = () => /^[6-9]\d{9}$/.test(ph.value);
    ph.oninput = () => { ph.value = ph.value.replace(/\D/g, '').slice(0, 10); go.disabled = ph.value.length !== 10; if (ph.value.length === 10 && !valid()) showErr('Indian mobile numbers start with 6, 7, 8 or 9.'); else showErr(''); };
    ph.oninput();
    if (err) showErr(err);
    ph.focus();
    $('#tos', step).onclick = $('#pp', step).onclick = () => { Z.openSheet(`<p class="h2">Terms and privacy (demo)</p><p class="mut">Astro is a demo app. AI astrologers give guidance and entertainment, not medical, legal or financial advice. Payments run in test mode only. We store your phone number and birth details to make your Kundli; you can delete your account any time from Settings.</p><button class="btn2" data-close>Close</button>`); };
    $('#lg', step).onclick = () => Z.go('#/login/language');
    const submit = async () => {
      phone = ph.value.replace(/\D/g, '');
      if (!valid()) return showErr(Z.ERR.invalid_phone);
      SS.set('zo-phone', phone);
      go.disabled = true; go.textContent = 'Sending…';
      try { const r = await Z.api('otp.request', { phone }); otpStep(r.demo_code || '123456'); }
      catch (e) {
        let t = Z.errText(e);
        if (e.code === 'too_many_otps' || e.status === 429) { const m = e.data && (e.data.retry_after_min || (e.data.retry_after && Math.ceil(e.data.retry_after / 60))); t = Z.ERR.too_many_otps + (m ? ` Try again in ${m} min.` : ''); }
        showErr(t); go.disabled = false; go.textContent = 'Get OTP';
      }
    };
    go.onclick = submit; ph.onkeydown = e => { if (e.key === 'Enter') submit(); };
  };
  const otpStep = demo => {
    step.innerHTML = `<div class="col card"><p class="h2">Enter OTP</p><p class="mut">Sent to +91 ${esc(phone)} · <button class="link" id="chg">Change</button></p>
      <div class="demo"><span class="grow">Demo mode: no SMS is sent. Your OTP is</span><b>${esc(demo)}</b><button class="btn3" id="fill">Fill</button></div>
      <div class="otp">${[0,1,2,3,4,5].map(i => `<input inputmode="numeric" maxlength="1" autocomplete="${i ? 'off' : 'one-time-code'}" aria-label="Digit ${i + 1}" data-i="${i}">`).join('')}</div>
      <p class="err-t" id="e" hidden></p>
      <button class="btn" id="ver" disabled>Verify and continue</button>
      <button class="link" id="resend" disabled>Resend OTP in <span id="cd">30</span>s</button></div>`;
    const ins = [...step.querySelectorAll('.otp input')], ver = $('#ver', step), er = $('#e', step);
    const code = () => ins.map(x => x.value).join('');
    const showErr = (t, bad) => { er.textContent = t; er.hidden = !t; ins.forEach(x => x.classList.toggle('err', !!bad)); };
    ins[0].focus();
    ins.forEach((inp, i) => {
      inp.oninput = () => {
        const d = inp.value.replace(/\D/g, '');
        if (d.length > 1) { d.slice(0, 6 - i).split('').forEach((c, k) => { if (ins[i + k]) ins[i + k].value = c; }); }
        else inp.value = d;
        const nx = ins.find(x => !x.value); (nx || ins[5]).focus();
        ver.disabled = code().length !== 6; showErr('');
        if (code().length === 6) verify();
      };
      inp.onkeydown = e => { if (e.key === 'Backspace' && !inp.value && ins[i - 1]) { ins[i - 1].value = ''; ins[i - 1].focus(); } };
      inp.onpaste = e => { const t = ((e.clipboardData && e.clipboardData.getData('text')) || '').replace(/\D/g, '').slice(0, 6); if (t.length === 6) { e.preventDefault(); t.split('').forEach((c, k) => ins[k].value = c); ver.disabled = false; verify(); } };
    });
    $('#fill', step).onclick = () => { String(demo).slice(0, 6).split('').forEach((c, k) => ins[k].value = c); ver.disabled = false; verify(); };
    $('#chg', step).onclick = () => phoneStep();
    const startCountdown = () => {
      let cd = 30; const r = $('#resend', step); r.disabled = true; r.innerHTML = 'Resend OTP in <span id="cd">30</span>s';
      const t = Z.every(1000, () => { cd--; const c = $('#cd', step); if (c) c.textContent = cd; if (cd <= 0) { clearInterval(t); const rb = $('#resend', step); if (rb) { rb.disabled = false; rb.textContent = 'Resend OTP'; } } });
    };
    startCountdown();
    const resend = async () => {
      const r = $('#resend', step); r.disabled = true; r.textContent = 'Sending…';
      try { const x = await Z.api('otp.request', { phone }); demo = x.demo_code || demo; const b = step.querySelector('.demo b'); if (b) b.textContent = demo; ins.forEach(i => i.value = ''); ins[0].focus(); showErr(''); Z.toast('New OTP sent'); startCountdown(); }
      catch (e) { r.disabled = false; r.textContent = 'Resend OTP'; showErr(e.code === 'too_many_otps' ? Z.ERR.too_many_otps : Z.errText(e)); }
    };
    $('#resend', step).onclick = resend;
    let busy = false;
    async function verify() {
      if (busy || code().length !== 6) return; busy = true; ver.disabled = true; ver.textContent = 'Verifying…';
      try {
        const r = await Z.api('otp.verify', { phone, code: code() });
        await Z.sb.auth.setSession({ access_token: r.session.access_token, refresh_token: r.session.refresh_token });
        SS.del('zo-phone');
        Z.S.profile = null;
        // Persist the pre-login language choice to the profile (best effort, ignores unknown_action).
        Z.api('settings.save', { language: getLang() }).then(x => { if (x && x.profile && Z.S.profile) Z.S.profile.language = x.profile.language; }).catch(() => {});
        Z.go(r.is_new ? '#/onboard' : '#/home');
      } catch (e) {
        busy = false; ver.textContent = 'Verify and continue';
        const left = e.data && e.data.attempts_left;
        if (e.code === 'otp_expired' || e.code === 'otp_locked' || e.code === 'otp_not_requested') {
          showErr(Z.errText(e), true); ins.forEach(x => x.value = ''); ver.disabled = true;
          const rb = $('#resend', step); if (rb) { Z.clearTimers(); rb.disabled = false; rb.textContent = 'Resend OTP'; }
        } else if (e.code === 'otp_wrong') {
          showErr(Z.ERR.otp_wrong + (left != null ? ` ${left} attempt${left === 1 ? '' : 's'} left.` : ''), true);
          ins.forEach(x => x.value = ''); ins[0].focus(); ver.disabled = true;
        } else {
          showErr(e.code === 'network' ? Z.ERR.network : Z.errText(e)); ver.disabled = false;
        }
      }
    }
    ver.onclick = verify;
  };
  phoneStep();
};
Z.routes.login.prev = prevLogin;

function languageScreen() {
  let cur = getLang();
  const v = Z.setView(`<div class="scroll ob-lang-s">
    <div class="hero ob-hero"><img class="logo" src="img/icon-192.png" alt=""><p class="h1">Choose your language</p><p class="mut">Bhasha chuniye · भाषा चुनें</p></div>
    <div class="col" id="langs">${LANGS.map(l => `<button type="button" class="ob-opt${l.id === cur ? ' on' : ''}" data-l="${esc(l.id)}"><span class="grow"><b>${esc(l.name)}</b><span class="small">${esc(l.sub)}</span></span><span class="ob-radio"></span></button>`).join('')}</div>
    <p class="small">Astrologers reply in this language. You can change it later in Settings.</p>
    <button class="btn" id="cont">Continue</button></div>`);
  v.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { cur = b.dataset.l; v.querySelectorAll('[data-l]').forEach(x => x.classList.toggle('on', x === b)); });
  $('#cont', v).onclick = () => { setLang(cur); Z.go('#/login'); };
}

// ---------- S05 / S06 / S07 onboarding ----------
const DRAFT_KEY = 'zo-ob-draft';
let draft = SS.json(DRAFT_KEY) || {};
const saveDraft = () => SS.set(DRAFT_KEY, draft);
const today = () => new Date().toISOString().slice(0, 10);
function ageOn(dob) { const d = new Date(dob + 'T00:00:00'), n = new Date(); let a = n.getFullYear() - d.getFullYear(); const m = n.getMonth() - d.getMonth(); if (m < 0 || (m === 0 && n.getDate() < d.getDate())) a--; return a; }
const FIELD_OF = { name_required: 'nm', gender_required: 'g', dob_invalid: 'dob', too_young: 'dob', tob_required: 'tob', place_required: 'pob' };
const prevOnboard = Z.routes.onboard;

Z.routes.onboard = async (mode) => {
  const editing = mode === 'edit';
  if (mode === 'areas') return areasStep();
  if (mode === 'making') return makingStep();
  const p = Z.S.profile || {};
  if (editing) draft = { name: p.name, gender: p.gender, dob: p.dob, tob: (p.tob || '').slice(0, 5), tob_unknown: !!p.tob_unknown, place: p.place, interests: p.interests || [] };
  else if (!draft.name && p.name) draft = { name: p.name, gender: p.gender, dob: p.dob, tob: (p.tob || '').slice(0, 5), tob_unknown: !!p.tob_unknown, place: p.place, interests: p.interests || [] };
  const d = draft;
  const v = Z.setView(`${editing ? Z.topbar('Birth details') : '<header class="top"><h1>Your birth details</h1><span class="ob-stepn">1 / 2</span></header>'}<div class="scroll">
    ${editing ? '<p class="mut">Changing these will regenerate your Kundli and dasha.</p>' : '<div class="ob-prog"><i style="width:33%"></i></div><p class="mut">Your Kundli is made from these. Astrologers use it to answer you. You can change them later.</p>'}
    <div class="fld" data-f="nm"><label for="nm">Full name</label><input id="nm" class="inp" autocomplete="name" maxlength="40" placeholder="e.g. Priya Sharma" value="${esc(d.name || '')}"><p class="err-t" hidden></p></div>
    <div class="fld" data-f="g"><label>Gender</label><div class="seg">${['female', 'male', 'other'].map(g => `<button type="button" class="chip${d.gender === g ? ' on' : ''}" data-g="${g}">${g[0].toUpperCase() + g.slice(1)}</button>`).join('')}</div><p class="err-t" hidden></p></div>
    <div class="fld" data-f="dob"><label for="dob">Date of birth</label><div class="ob-date"><input id="dob" class="inp${d.dob ? ' has' : ''}" type="date" min="1920-01-01" max="${today()}" value="${esc(d.dob || '')}" aria-describedby="dobv"><span class="ob-datev${d.dob ? '' : ' ph'}" id="dobv" aria-hidden="true">${esc(d.dob ? Z.fmtD(d.dob) : 'Select date')}</span></div><p class="err-t" hidden></p></div>
    <div class="fld" data-f="tob"><label for="tob">Time of birth <span class="ob-opt-l">optional</span></label><input id="tob" class="inp" type="time" value="${esc(d.tob || '')}" ${d.tob_unknown ? 'disabled' : ''}>
      <label class="chk"><input type="checkbox" id="tu" ${d.tob_unknown ? 'checked' : ''}> I don't know my birth time</label><p class="small" id="tuh"></p><p class="err-t" hidden></p></div>
    <div class="fld ob-ac" data-f="pob"><label for="pob">Place of birth</label><input id="pob" class="inp" autocomplete="off" placeholder="City, e.g. Lucknow" value="${esc(d.place || '')}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="acl"><div class="ob-acl" id="acl" role="listbox" hidden></div><p class="err-t" hidden></p></div>
    ${editing ? `<div class="fld"><label>Life areas (up to 3)</label><div class="wrap" id="ints">${Z.INTERESTS.map(i => `<button type="button" class="chip${(d.interests || []).includes(i) ? ' on' : ''}" data-i="${esc(i)}">${esc(i)}</button>`).join('')}</div></div>` : ''}
    <p class="err-t" id="e" hidden></p>
    <button class="btn" id="save">${editing ? 'Save and update Kundli' : 'Next'}</button>
    ${editing ? '' : '<button class="link ob-skip" id="skipB" type="button">Skip for now</button><p class="small" style="text-align:center">You can browse the app now. We\'ll ask for these before your Kundli or first chat.</p>'}</div>`);
  const skipB = $('#skipB', v); if (skipB) skipB.onclick = () => Z.skipBirth();
  const fieldErr = (f, t) => { const box = v.querySelector(`[data-f="${f}"]`); if (!box) return; const e = box.querySelector('.err-t'); e.textContent = t || ''; e.hidden = !t; box.querySelectorAll('.inp').forEach(i => i.classList.toggle('err', !!t)); };
  const clearErrs = () => v.querySelectorAll('[data-f]').forEach(b => fieldErr(b.dataset.f, ''));
  // gender
  v.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { d.gender = b.dataset.g; v.querySelectorAll('[data-g]').forEach(x => x.classList.toggle('on', x === b)); fieldErr('g', ''); saveDraft(); });
  // interests (edit mode only)
  v.querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
    const s = new Set(d.interests || []), i = b.dataset.i;
    if (s.has(i)) s.delete(i); else { if (s.size >= 3) return Z.toast('Max 3'); s.add(i); }
    d.interests = [...s]; b.classList.toggle('on', s.has(i));
  });
  const nm = $('#nm', v), dob = $('#dob', v), tob = $('#tob', v), tu = $('#tu', v), pob = $('#pob', v), acl = $('#acl', v);
  nm.oninput = () => { d.name = nm.value; fieldErr('nm', ''); saveDraft(); };
  // DOB: the picker opens at 1995 instead of today. The seeded value is never treated as a real answer
  // until the user picks a date (an input/change event; setting .value fires none), so a fake DOB is never saved.
  let seeded = false;
  const dobVal = () => (seeded ? '' : dob.value);
  const dobV = $('#dobv', v);
  const showDob = () => { const val = dobVal(); dobV.textContent = val ? Z.fmtD(val) : 'Select date'; dobV.classList.toggle('ph', !val); dob.classList.toggle('has', true); };
  const seed = () => { if (!dob.value && !d.dob) { dob.value = '1995-01-01'; seeded = true; showDob(); } };
  dob.addEventListener('pointerdown', seed); dob.addEventListener('focus', seed); dob.addEventListener('keydown', seed);
  dob.onchange = dob.oninput = () => {
    seeded = false; d.dob = dob.value; fieldErr('dob', ''); showDob();
    if (dob.value && ageOn(dob.value) < 13 && ageOn(dob.value) >= 0) fieldErr('dob', 'You need to be 13 or older to use Astro.');
    saveDraft();
  };
  if (dob.value) showDob(); else { dob.classList.add('has'); }
  // Time of birth is optional: empty means unknown (noon is used and lagna is approximate).
  const tobHint = () => { const h = $('#tuh', v); h.textContent = tu.checked ? 'No problem. We\'ll use 12:00 noon; lagna will be approximate.' : !tob.value ? 'Not sure? Leave it empty. We\'ll use 12:00 noon, so your lagna may be less accurate.' : ''; h.hidden = !h.textContent; };
  tobHint();
  tob.oninput = tob.onchange = () => { d.tob = tob.value; fieldErr('tob', ''); tobHint(); saveDraft(); };
  tu.onchange = () => { d.tob_unknown = tu.checked; tob.disabled = tu.checked; if (tu.checked) { tob.value = ''; d.tob = ''; } fieldErr('tob', ''); tobHint(); saveDraft(); };
  // place autocomplete from Z.CITIES; free text allowed
  let hi = -1;
  const acItems = () => [...acl.querySelectorAll('[data-c]')];
  const closeAc = () => { acl.hidden = true; pob.setAttribute('aria-expanded', 'false'); hi = -1; };
  const pick = c => { pob.value = c; d.place = c; saveDraft(); closeAc(); fieldErr('pob', ''); };
  const openAc = () => {
    const q = pob.value.trim().toLowerCase();
    if (!q) return closeAc();
    const m = Z.CITIES.filter(c => c.toLowerCase().startsWith(q)).concat(Z.CITIES.filter(c => !c.toLowerCase().startsWith(q) && c.toLowerCase().includes(q))).slice(0, 6);
    const exact = m.some(c => c.toLowerCase() === q);
    if (!m.length || (exact && m.length === 1)) return closeAc();
    acl.innerHTML = m.map((c, k) => `<button type="button" role="option" data-c="${esc(c)}" id="ac${k}">${esc(c)}<span class="small">India</span></button>`).join('');
    acl.hidden = false; pob.setAttribute('aria-expanded', 'true'); hi = -1;
    acItems().forEach(b => b.onmousedown = e => { e.preventDefault(); pick(b.dataset.c); });
  };
  pob.oninput = () => { d.place = pob.value; fieldErr('pob', ''); saveDraft(); openAc(); };
  pob.onfocus = openAc;
  pob.onblur = () => setTimeout(closeAc, 120);
  pob.onkeydown = e => {
    const it = acItems(); if (acl.hidden || !it.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hi = (hi + (e.key === 'ArrowDown' ? 1 : -1) + it.length) % it.length; it.forEach((b, k) => b.classList.toggle('hi', k === hi)); }
    else if (e.key === 'Enter' && hi >= 0) { e.preventDefault(); pick(it[hi].dataset.c); }
    else if (e.key === 'Escape') closeAc();
  };
  const validate = () => {
    clearErrs(); let first = null; const bad = (f, t) => { fieldErr(f, t); first = first || f; };
    const name = nm.value.trim();
    if (name.length < 2) bad('nm', name ? 'Name looks too short.' : 'Enter your name.');
    else if (!/^[\p{L}\p{M} .'-]+$/u.test(name)) bad('nm', 'Use letters only.');
    if (!d.gender) bad('g', 'Select your gender.');
    const dv = dobVal();
    if (!dv) bad('dob', 'Enter your date of birth.');
    else if (dv > today() || dv < '1920-01-01') bad('dob', 'Enter a valid date of birth.');
    else if (ageOn(dv) < 13) bad('dob', 'You need to be 13 or older to use Astro.');
    if (!pob.value.trim()) bad('pob', 'Enter your birth place.');
    if (first) { const box = v.querySelector(`[data-f="${first}"]`); box.scrollIntoView({ block: 'center', behavior: 'smooth' }); const i = box.querySelector('input'); if (i && first !== 'g') i.focus({ preventScroll: true }); }
    return !first;
  };
  $('#save', v).onclick = async () => {
    Object.assign(d, { name: nm.value.trim(), dob: dobVal(), tob: tu.checked ? '' : tob.value, tob_unknown: tu.checked, place: pob.value.trim() });
    saveDraft();
    if (!validate()) return;
    if (!editing) return Z.go('#/onboard/areas');
    const b = $('#save', v); b.disabled = true; b.textContent = 'Calculating…';
    try {
      const r = await Z.api('profile.save', payload());
      Z.S.profile = r.profile; SS.del(DRAFT_KEY); draft = {};
      Z.toast('Kundli updated'); Z.go('#/kundli');
    } catch (e) {
      const f = FIELD_OF[e.code]; if (f) fieldErr(f, Z.errText(e));
      else { const er = $('#e', v); er.textContent = Z.errText(e); er.hidden = false; }
      b.disabled = false; b.textContent = 'Save and update Kundli';
    }
  };
};
Z.routes.onboard.prev = prevOnboard;

function payload() {
  const d = draft, p = Z.S.profile || {};
  return { name: d.name, gender: d.gender, dob: d.dob, tob: d.tob_unknown || !d.tob ? null : d.tob, tob_unknown: !!d.tob_unknown || !d.tob, place: d.place, interests: d.interests || [], fast_timers: !!p.fast_timers };
}
const draftComplete = () => draft.name && draft.dob && draft.place && draft.gender;

function areasStep() {
  if (!draftComplete()) return Z.go('#/onboard');
  const sel = new Set((draft.interests || []).slice(0, 3));
  const v = Z.setView(`<header class="top"><button class="ibtn" data-back aria-label="Back">${Z.ICON.back}</button><h1>What's on your mind?</h1><span class="ob-stepn">2 / 2</span></header><div class="scroll">
    <div class="ob-prog"><i style="width:66%"></i></div>
    <p class="h1">Kis baare mein jaanna hai?</p>
    <p class="mut">Pick 1 to 3 life areas. Your first reading and astrologer match are based on these.</p>
    <div class="wrap ob-chips" id="ints">${Z.INTERESTS.map(i => `<button type="button" class="chip${sel.has(i) ? ' on' : ''}" data-i="${esc(i)}" aria-pressed="${sel.has(i)}">${esc(i)}</button>`).join('')}</div>
    <p class="small" id="cnt"></p>
    <div class="grow"></div>
    <button class="btn" id="go">Make my Kundli</button>
    <button class="link ob-skip" id="skipA" type="button">Skip for now</button></div>`);
  $('#skipA', v).onclick = () => Z.skipBirth();
  const upd = () => { $('#cnt', v).textContent = `${sel.size} of 3 selected`; $('#go', v).disabled = sel.size < 1; draft.interests = [...sel]; saveDraft(); };
  v.querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
    const i = b.dataset.i;
    if (sel.has(i)) sel.delete(i); else { if (sel.size >= 3) { b.classList.add('ob-shake'); setTimeout(() => b.classList.remove('ob-shake'), 400); return Z.toast('Max 3'); } sel.add(i); }
    b.classList.toggle('on', sel.has(i)); b.setAttribute('aria-pressed', sel.has(i)); upd();
  });
  upd();
  $('#go', v).onclick = () => { if (sel.size) Z.go('#/onboard/making'); };
}

let FIRST = null; // { reading } | { fallback: true }
function makingStep() {
  if (!draftComplete() && !(Z.S.profile && Z.S.profile.chart)) return Z.go('#/onboard');
  const steps = ['Calculating planets', 'Building your chart', 'Writing your first insight'];
  const v = Z.setView(`<div class="scroll ob-making">
    <div class="ob-orbit" aria-hidden="true"><div class="ob-ring"></div><div class="ob-ring r2"></div><img src="img/icon-192.png" alt=""></div>
    <p class="h1" style="text-align:center">Making your Kundli</p>
    <div class="card col ob-steps">${steps.map((s, i) => `<div class="ob-st" data-s="${i}"><span class="ob-ck"></span><span>${esc(s)}…</span></div>`).join('')}</div>
    <p class="err-t" id="e" hidden style="text-align:center"></p>
    <button class="btn" id="retry" hidden>Retry</button></div>`);
  let shown = 0, alive = true;
  const mark = n => { v.querySelectorAll('.ob-st').forEach((el, i) => { el.classList.toggle('done', i < n); el.classList.toggle('on', i === n); }); };
  mark(0);
  const tick = Z.every(900, () => { if (shown < 2) mark(++shown); });
  const run = async () => {
    const t0 = Date.now();
    $('#e', v).hidden = true; $('#retry', v).hidden = true;
    // Step 1: profile.save (skip if a chart already exists and no draft, e.g. on a retry after save succeeded)
    try {
      if (draftComplete() && !(Z.S.profile && Z.S.profile.chart && draft.saved)) {
        const r = await withTimeout(Z.api('profile.save', payload()), 10000);
        Z.S.profile = r.profile; draft.saved = true; saveDraft();
      }
    } catch (e) {
      if (!alive) return;
      clearInterval(tick);
      const f = FIELD_OF[e.code];
      const er = $('#e', v); er.textContent = e.code === 'timeout' ? 'This is taking too long. Check your connection and retry.' : Z.errText(e) + (f ? ' Go back to fix it.' : ''); er.hidden = false;
      const rb = $('#retry', v); rb.hidden = false;
      if (f) { rb.textContent = 'Fix birth details'; rb.onclick = () => Z.go('#/onboard'); }
      else { rb.textContent = 'Retry'; rb.onclick = () => makingStep(); }
      return;
    }
    // Step 2: reading.first within the remaining 10 s budget
    const left = Math.max(1500, 10000 - (Date.now() - t0));
    try { const r = await withTimeout(Z.api('reading.first'), left); FIRST = r && r.insight ? { reading: r } : { fallback: true }; }
    catch { FIRST = { fallback: true }; }
    if (!alive) return;
    const minShow = 2700 - (Date.now() - t0); if (minShow > 0) await sleep(minShow);
    if (!alive) return;
    mark(3); await sleep(350);
    SS.del(DRAFT_KEY); draft = {};
    Z.go('#/first');
  };
  window.addEventListener('hashchange', () => { alive = false; }, { once: true });
  run();
}

// ---------- S08 first reading ----------
const fmtWin = (a, b) => { const o = { day: 'numeric', month: 'short' }; const x = new Date(a), y = new Date(b); if (isNaN(x)) return ''; return isNaN(y) ? x.toLocaleDateString('en-IN', o) : `${x.toLocaleDateString('en-IN', o)} – ${y.toLocaleDateString('en-IN', { ...o, year: 'numeric' })}`; };
Z.routes.first = async () => {
  const p = Z.S.profile; if (!p || !p.chart) return Z.go('#/onboard');
  const c = p.chart;
  let data = FIRST;
  if (!data) {
    Z.setView('<div class="boot"><div class="spin"></div><p>Loading your reading…</p></div>');
    try { const r = await withTimeout(Z.api('reading.first'), 8000); data = r && r.insight ? { reading: r } : { fallback: true }; }
    catch { data = { fallback: true }; }
    FIRST = data;
  }
  const r = data.reading || {};
  const a = (r.astrologer_id && Z.S.astroMap[r.astrologer_id]) || (Z.suggestedAstro && Z.suggestedAstro()) || Z.S.astros[0] || { id: 'aarohi', first_name: 'Aarohi', name: 'Aarohi', rate: 20 };
  const trialUsed = r.trial_used != null ? r.trial_used : !!(Z.S.wallet && Z.S.wallet.trial_used);
  const secs = r.trial_seconds || (Z.config() && Z.config().trial_seconds) || (p.fast_timers ? 30 : 120);
  const trialLbl = secs < 60 ? `${secs} sec` : `${Math.round(secs / 60)} min`;
  const cta = trialUsed ? `Chat with ${a.first_name} · ${Z.rupee(a.rate)}/min` : `Start free chat · ${trialLbl}`;
  const ins = r.insight;
  const first = (p.name || '').split(' ')[0];
  Z.setView(`<header class="top"><h1>Your first reading</h1><a class="link ob-skip" href="#/home">Skip</a></header><div class="scroll">
    <p class="h1">Namaste ${esc(first)} ✨</p>
    <div class="card ob-chart">
      <div class="ob-thumb">${Z.chartSVG(c)}</div>
      <div class="col ob-facts">
        <div><span class="small">Lagna</span><b>${esc(c.lagna)}${c.tobKnown === false ? ' <span class="small">(approx.)</span>' : ''}</b></div>
        <div><span class="small">Rashi</span><b>${Z.GLYPH[c.moonS] || ''} ${esc(c.rashi)}</b></div>
        <div><span class="small">Current dasha</span><b class="gold">${esc(c.cur)}</b><span class="small">till ${esc(Z.fmtD(c.curTo))}</span></div>
      </div>
    </div>
    ${ins ? `<div class="card col ob-insight">
      <div class="row"><span class="tag m">${esc(ins.area || 'Insight')}</span><span class="tag">${esc(fmtWin(ins.window_from, ins.window_to))}</span></div>
      <p class="h2">${esc(ins.text)}</p>
      ${ins.reason ? `<p class="small"><b class="gold">Why:</b> ${esc(ins.reason)}</p>` : ''}
    </div>
    ${r.cliffhanger ? `<div class="card ob-cliff"><p class="ob-blur" aria-hidden="true">${esc(r.cliffhanger)}</p><div class="ob-lock"><span>🔒</span><p class="h2">One more thing in your chart…</p><p class="small">${esc(a.first_name)} will tell you in chat</p></div></div>` : ''}`
    : `<div class="card col ob-insight"><p class="h2">Your chart is ready</p><p class="mut">${esc(a.first_name)} will explain in chat what your ${esc(c.cur)} dasha means for ${esc(((p.interests || [])[0] || 'you').toLowerCase())}.</p></div>`}
    <div class="card col ob-match">
      <div class="row">${Z.avatar(a.id)}<div class="grow"><p class="small">Matched for ${esc(((r.matched_for && r.matched_for.length ? r.matched_for : p.interests) || []).slice(0, 3).join(', ') || 'you')}</p><p class="h2">${esc(a.name || a.first_name)}</p><p class="small">${esc(a.spec || a.short || '')}</p></div></div>
      <a class="btn" href="#/astro/${esc(a.id)}">${esc(cta)}</a>
      <a class="link" href="#/home" style="text-align:center">Explore the app</a>
    </div>
    <p class="small" style="text-align:center">For guidance and entertainment only.</p></div>`);
  LS.set('zo-first-seen', '1');
};

// ---------- S09 notification soft ask ----------
Z.maybeAskNotif = async () => {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission !== 'default') return false;
    const p = Z.S.profile || {};
    const loc = LS.json('zo-notif-ask') || {};
    const srv = p.notif_ask || {};
    const st = (srv.count || 0) >= (loc.count || 0) ? srv : loc;
    const count = st.count || 0;
    if (st.answer === 'yes' || count >= 2) return false;
    if (count >= 1 && st.last && new Date(st.last).getTime() >= BOOT) return false; // re-ask only in a later app session
    if ($('#sheetRoot .sheet')) await new Promise(res => { let n = 0; const t = setInterval(() => { if (!$('#sheetRoot .sheet') || ++n > 600) { clearInterval(t); res(); } }, 500); });
    const save = answer => {
      const v = { count: count + 1, last: new Date().toISOString(), answer };
      LS.set('zo-notif-ask', JSON.stringify(v));
      if (Z.S.profile) Z.S.profile.notif_ask = v;
      Z.api('settings.save', { notif_ask: v }).then(r => { if (r && r.profile) Z.S.profile = r.profile; }).catch(() => {});
    };
    return await new Promise(res => {
      const sh = Z.openSheet(`<div class="col ob-notif"><div class="ob-bell">🔔</div><p class="h2">Jab aapka time aaye, batayein?</p>
        <p class="mut">We'll ping you when a predicted window opens, when your astrologer replies, and for your daily horoscope. No spam.</p>
        <button class="btn" id="nY">Haan, batana</button><button class="btn2" id="nN">Abhi nahi</button></div>`, () => { save('no'); res(false); });
      $('#nY', sh).onclick = async () => {
        Z.closeSheet(); save('yes');
        try { if (typeof Notification !== 'undefined' && Notification.requestPermission) await Notification.requestPermission(); } catch {}
        Z.toast('Done! We\'ll keep you posted.'); res(true);
      };
      $('#nN', sh).onclick = () => { Z.closeSheet(); save('no'); res(false); };
    });
  } catch { return false; }
};

// When signed in and the server profile already knows the language but this device doesn't, adopt it; otherwise push local choice.
window.addEventListener('hashchange', () => { if (Z.S.profile) { if (!LS.get('zo-lang') && Z.S.profile.language) setLang(Z.S.profile.language); else if (!syncLangToProfile.done) { syncLangToProfile.done = true; syncLangToProfile(); } } });
})();

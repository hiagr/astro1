/* mod-account.js: predictions (S20), notifications (S21), profile (S29), birth profiles (S30), favourites,
   settings (S31), help (S32). Uses window.ZO (see bottom of app.js). */
(() => {
'use strict';
const Z = window.ZO;
if (!Z) return;
const { S, $, esc, rupee, fmtD, fmtDT, avatar, toast, api, errText, openSheet, closeSheet, setView, topbar, walletPill } = Z;
const APP_VERSION = '1.0.0';
// Real build version from the Android package (CI sets 1.0.<run>); falls back to APP_VERSION on the web build.
let appVer = APP_VERSION;
(async () => { try { const A = window.Capacitor?.Plugins?.App; const i = A?.getInfo && await A.getInfo(); if (i?.version) { appVer = i.version; document.querySelectorAll('[data-appver]').forEach(e => e.textContent = appVer); } } catch {} })();
const passOn = () => Z.passOn();
const meX = (f) => (Z.meX ? Z.meX(f) : Promise.resolve({}));
const chev = '<span class="gold">›</span>';
const astroName = id => S.astroMap?.[id]?.name || (id ? id[0].toUpperCase() + id.slice(1) : 'Astrologer');
const ago = d => { const s = (Date.now() - new Date(d).getTime()) / 1000; if (!isFinite(s)) return ''; if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; if (s < 7 * 86400) return Math.floor(s / 86400) + ' d ago'; return fmtD(d); };
const signOut = async () => { try { await Z.sb.auth.signOut(); } catch {} Object.assign(S, { profile: null, wallet: null, live: null, meX: null }); Z.go('#/login'); };
const browseHref = () => Z.routes.astrologers ? '#/astrologers' : '#/chats';

// ---------- S20 Predictions ----------
const PTABS = [['upcoming', 'Upcoming'], ['active', 'Active'], ['past', 'Past']];
const phase = p => { const now = Date.now(), f = new Date(p.window_from + (String(p.window_from).length === 10 ? 'T00:00:00' : '')).getTime(), t = new Date(p.window_to + (String(p.window_to).length === 10 ? 'T23:59:59' : '')).getTime(); return t < now ? 'past' : f > now ? 'upcoming' : 'active'; };
Z.routes.predictions = async (arg) => {
  let tab = PTABS.some(t => t[0] === arg) ? arg : null;
  const v = setView(`${topbar('My predictions')}<div class="zm-tabs" id="pt"></div><div class="scroll" id="pb"><div class="boot" style="padding:40px"><div class="spin"></div></div></div>`);
  let list = [], unavailable = false;
  try { list = (await api('predictions.list')).predictions || []; } catch (e) { unavailable = e.code === 'unknown_action'; if (!unavailable) { $('#pb', v).innerHTML = `<p class="empty">${esc(errText(e))}</p>`; return; } }
  const groups = { upcoming: [], active: [], past: [] };
  list.forEach(p => groups[phase(p)].push(p));
  groups.upcoming.sort((a, b) => String(a.window_from).localeCompare(b.window_from));
  groups.active.sort((a, b) => String(a.window_to).localeCompare(b.window_to));
  groups.past.sort((a, b) => String(b.window_to).localeCompare(a.window_to));
  // #/predictions/p-<id> (from a notification): open the tab holding that prediction and highlight it.
  const focusId = /^p-/.test(arg || '') ? String(arg).slice(2) : null;
  if (!tab && focusId) { const fp = list.find(x => x.id === focusId); if (fp) tab = phase(fp); }
  if (!tab) tab = groups.active.length ? 'active' : groups.upcoming.length ? 'upcoming' : groups.past.length ? 'past' : 'upcoming';
  const card = p => `<div class="card col zp-card" data-id="${esc(p.id)}">
      <div class="row"><span class="tag m">${esc(p.area || 'General')}</span><span class="small grow" style="text-align:right">${esc(fmtD(p.window_from))} – ${esc(fmtD(p.window_to))}</span></div>
      <p>${esc(p.text)}</p>
      <div class="row">${avatar(p.astrologer_id || 'aarohi', 'sm', false)}<div class="grow"><p class="small"><b>${esc(astroName(p.astrologer_id))}</b></p><p class="small">Said on ${esc(fmtD(p.said_at))}</p></div>${phase(p) === 'active' ? '<span class="tag g">Window open</span>' : ''}</div>
      ${phase(p) === 'past' ? (p.outcome ? `<p class="small">${p.outcome === 'happened' ? '<span class="tag g">It happened</span>' : '<span class="tag r">Did not happen</span>'} <button class="link" data-undo="${esc(p.id)}" style="padding:0 6px">Change</button></p>`
        : `<div class="zp-ask"><p class="h2" style="font-size:15px">Did it happen?</p><div class="seg"><button class="chip" data-m="happened">Haan hua</button><button class="chip" data-m="not_happened">Nahi hua</button></div></div>`) : ''}
    </div>`;
  const draw = () => {
    $('#pt', v).innerHTML = PTABS.map(([k, l]) => `<button data-k="${k}" class="${k === tab ? 'on' : ''}">${l}${groups[k].length ? ` (${groups[k].length})` : ''}</button>`).join('');
    v.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { tab = b.dataset.k; history.replaceState(null, '', '#/predictions/' + tab); draw(); });
    const g = groups[tab], sug = Z.suggestedAstro ? Z.suggestedAstro() : S.astros[0];
    $('#pb', v).innerHTML = g.length ? g.map(card).join('') : `<div class="card col" style="text-align:center;align-items:center">
        <p style="font-size:34px;line-height:1">🔮</p><p class="h2">${list.length ? `No ${tab} predictions` : 'No predictions yet'}</p>
        <p class="mut">When an astrologer gives you a time window, like "15 Jan se 28 Feb ke beech", we save it here. You'll see it go from Upcoming to Active, and later you can tell us if it came true.</p>
        ${unavailable ? '<p class="small">Predictions will appear here soon.</p>' : ''}
        ${sug ? `<a class="btn" href="#/astro/${esc(sug.id)}">Ask ${esc(sug.first_name)} a question</a>` : ''}</div>`;
    $('#pb', v).querySelectorAll('[data-m]').forEach(b => b.onclick = () => mark(b.closest('[data-id]').dataset.id, b.dataset.m));
    $('#pb', v).querySelectorAll('[data-undo]').forEach(b => b.onclick = () => { const p = list.find(x => x.id === b.dataset.undo); if (p) { p.outcome = null; draw(); } });
  };
  const mark = async (id, outcome) => {
    const p = list.find(x => x.id === id); if (!p) return; const prev = p.outcome;
    p.outcome = outcome; draw();
    try { const r = await api('predictions.mark', { id, outcome }); if (r.prediction) Object.assign(p, r.prediction); toast(outcome === 'happened' ? 'Noted. Glad it came true!' : 'Thanks, noted.'); }
    catch (e) { p.outcome = prev; draw(); toast(errText(e)); }
  };
  draw();
  if (focusId) { const el = [...v.querySelectorAll('.zp-card')].find(x => x.dataset.id === focusId); if (el) { el.classList.add('zp-focus'); try { el.scrollIntoView({ block: 'center' }); } catch {} } }
};

// ---------- S21 Notifications ----------
const NICON = { welcome: '🙏', payment: '₹', payment_success: '₹', payment_failure: '!', pass: 'Z', prediction: '🔮', prediction_window: '⏳', window: '⏳', horoscope: '☾', chat: '💬', offer: '★', support: '?' };
Z.routes.notifications = async () => {
  const v = setView(`${topbar('Notifications', true, '<button class="btn3" id="all" hidden>Mark all read</button>')}<div class="scroll" id="nb"><div class="boot" style="padding:40px"><div class="spin"></div></div></div>`);
  let items = [];
  try { items = (await api('notif.list')).items || []; }
  catch (e) { if (e.code !== 'unknown_action') { $('#nb', v).innerHTML = `<p class="empty">${esc(errText(e))}</p>`; return; } }
  const draw = () => {
    const unread = items.filter(n => !n.read).length;
    $('#all', v).hidden = !unread;
    $('#nb', v).innerHTML = items.length ? `<div class="card" style="padding:4px 12px">${items.map(n => `<button class="za-n${n.read ? '' : ' unread'}" data-id="${esc(n.id)}"><span class="za-ni">${esc(NICON[n.kind] || NICON[String(n.kind || '').split('_')[0]] || '•')}</span><div class="grow"><p class="za-nt">${esc(n.title)}</p>${n.body ? `<p class="small">${esc(n.body)}</p>` : ''}<p class="small za-when">${esc(ago(n.created_at))}</p></div>${n.read ? '' : '<span class="za-dot" aria-label="Unread"></span>'}</button>`).join('')}</div><p class="small" style="text-align:center">Showing the last 30 days.</p>`
      : '<div class="card col" style="text-align:center;align-items:center"><p style="font-size:34px;line-height:1">🔔</p><p class="h2">No notifications yet</p><p class="mut">Payment updates, prediction reminders and your daily horoscope will show up here.</p></div>';
    $('#nb', v).querySelectorAll('[data-id]').forEach(b => b.onclick = () => open(items.find(n => n.id === b.dataset.id)));
  };
  const open = n => {
    if (!n) return;
    if (!n.read) { n.read = true; api('notif.read', { id: n.id }).then(r => { if (S.meX && r?.unread != null) S.meX.unread = r.unread; }).catch(() => {}); }
    const link = String(n.link || '');
    if (/^#\/[\w\-/?=&%.]*$/.test(link)) Z.go(link); else draw();
  };
  $('#all', v).onclick = async () => {
    const prev = items.map(n => n.read); items.forEach(n => n.read = true); draw();
    try { const r = await api('notif.read', {}); if (S.meX) S.meX.unread = r?.unread ?? 0; toast('All caught up'); }
    catch (e) { items.forEach((n, i) => n.read = prev[i]); draw(); toast(errText(e)); }
  };
  draw();
};

// ---------- S29 Profile ----------
Z.routes.profile = async () => {
  const p = S.profile, c = p.chart || {}, w = S.wallet || {};
  const item = (href, icon, label, right = chev, id = '') => `<a class="za-li" href="${href}"${id ? ` id="${id}"` : ''}><span class="za-lic">${icon}</span><span class="grow">${label}</span>${right}</a>`;
  const v = setView(`${topbar('Profile', false, walletPill())}<div class="scroll">
    <div class="card row"><div class="av lg za-ini">${esc((p.name || '?')[0].toUpperCase())}</div><div class="grow"><p class="h2">${esc(p.name)}</p><p class="small">+91 ${esc(p.phone)}</p><p class="small">${Z.GLYPH[c.moonS] || ''} ${esc(c.rashi)} rashi${c.lagna ? ' · ' + esc(c.lagna) + ' lagna' : ''}</p></div></div>
    <div class="za-short">
      <a class="card za-sc" href="#/wallet"><span class="small">Wallet</span><b class="gold" data-bal>${rupee(w.balance)}</b><span class="small">Add money ›</span></a>
      ${passOn() ? `<a class="card za-sc za-pass on" href="#/pass"><span class="small">Zo Pass</span><b class="gold">Active till ${esc(fmtD(w.pass_until))}</b><span class="small">${esc(Number(w.pass_minutes) || 0)} min · ${esc(Number(w.pass_tarot) || 0)} Tarot left ›</span></a>`
        : `<a class="card za-sc za-pass" href="#/pass"><span class="small">Zo Pass</span><b class="gold">Get Zo Pass</b><span class="small">${rupee(S.meta?.pricing?.pass || 199)} · 30 days ›</span></a>`}
    </div>
    <div class="card za-list">
      ${item('#/birth', '✦', 'Birth profiles')}
      ${item('#/predictions', '🔮', 'My predictions')}
      ${item('#/favourites', '♥', 'Favourite astrologers')}
      ${item('#/wallet', '₹', 'Transactions')}
      ${item('#/notifications', '🔔', 'Notifications', `<span class="za-badge" id="unr" hidden></span>${chev}`)}
    </div>
    <div class="card za-list">
      ${item('#/settings', '⚙', 'Settings')}
      ${item('#/help', '?', 'Help and support')}
      <button class="za-li" id="terms"><span class="za-lic">§</span><span class="grow">Terms of use</span>${chev}</button>
      <button class="za-li" id="priv"><span class="za-lic">🔒</span><span class="grow">Privacy policy</span>${chev}</button>
    </div>
    <button class="btn2" id="out">Log out</button>
    <p class="small" style="text-align:center">Astro v<span data-appver>${esc(appVer)}</span> · demo build<br>AI astrologers give guidance, not professional advice. Tele-MANAS helpline 14416.</p></div>`);
  $('#out', v).onclick = async () => { if (await Z.ask('Log out?', 'You can log back in with your mobile number anytime.', 'Log out', 'Cancel')) signOut(); };
  $('#terms', v).onclick = () => legal('Terms of use', ['Astro is a demo app. Astrologers in the app are AI and give guidance for entertainment and reflection, not medical, legal or financial advice.', 'Payments run in test mode and never move real money. Wallet balance has no cash value and cannot be withdrawn.', 'Zo Pass is a one-time 30-day purchase. It never renews automatically.', 'You must be 13 or older to use the app.']);
  $('#priv', v).onclick = () => legal('Privacy policy', ['We store your phone number, birth details, chats and transactions to run the app.', 'We never sell your data. Chats are used only to reply to you.', 'You can clear chat history or delete your account from Settings. Deleted accounts are removed after a 7-day grace period.']);
  meX(true).then(m => { const b = $('#unr', v); if (b && m?.unread > 0) { b.textContent = m.unread > 99 ? '99+' : m.unread; b.hidden = false; } });
};
function legal(title, paras) {
  const sh = openSheet(`<p class="h2">${esc(title)}</p>${paras.map(t => `<p class="mut">${esc(t)}</p>`).join('')}<button class="btn2" id="ok">Close</button>`);
  $('#ok', sh).onclick = closeSheet;
}

// ---------- S30 Birth profiles ----------
Z.routes.birth = async () => {
  const p = S.profile, c = p.chart || {};
  const g = p.gender ? p.gender[0].toUpperCase() + p.gender.slice(1) : '-';
  const v = setView(`${topbar('Birth profiles')}<div class="scroll">
    <p class="sec">Your birth details</p>
    <div class="card"><div class="row" style="margin-bottom:6px"><div class="av za-ini">${esc((p.name || '?')[0].toUpperCase())}</div><div class="grow"><p class="h2">${esc(p.name)}</p><p class="small">Self · ${Z.GLYPH[c.moonS] || ''} ${esc(c.rashi)} rashi</p></div></div>
      <div class="kv"><span>Gender</span><span>${esc(g)}</span></div>
      <div class="kv"><span>Date of birth</span><span>${esc(fmtD(p.dob))}</span></div>
      <div class="kv"><span>Time of birth</span><span>${p.tob_unknown ? 'Not known' : esc((p.tob || '').slice(0, 5))}</span></div>
      <div class="kv"><span>Place of birth</span><span>${esc(p.place)}</span></div>
      <div class="kv"><span>Lagna</span><span>${esc(c.lagna)}${p.tob_unknown ? ' (approx.)' : ''}</span></div>
      <div class="kv"><span>Nakshatra</span><span>${esc(c.nak)}</span></div></div>
    <button class="btn" id="edit">Edit birth details</button>
    <div class="card row za-soon"><span class="za-lic">+</span><div class="grow"><p class="h2" style="font-size:15px">Add family profiles</p><p class="small">Make Kundlis for your partner, parents or kids.</p></div><span class="tag">Coming soon</span></div></div>`);
  $('#edit', v).onclick = () => Z.editBirth ? Z.editBirth() : Z.go('#/onboard/edit');
};

// ---------- Favourites ----------
Z.routes.favourites = async () => {
  const v = setView(`${topbar('Favourites')}<div class="scroll" id="fb"><div class="boot" style="padding:40px"><div class="spin"></div></div></div>`);
  let favs = S.profile?.favs;
  if (!Array.isArray(favs)) { const m = await meX(true); favs = m?.favs || S.profile?.favs || []; }
  const draw = () => {
    const list = favs.map(id => S.astroMap[id]).filter(Boolean);
    $('#fb', v).innerHTML = list.length ? list.map(a => `<div class="astro" data-a="${esc(a.id)}">${avatar(a.id)}<div class="grow"><p class="nm">${esc(a.name)}</p><p class="small">${esc(a.spec)}</p><p class="small">★ ${esc(a.rating)} · ${rupee(a.rate)}/min</p></div><div class="col" style="align-items:flex-end;gap:6px"><button class="za-heart on" data-un="${esc(a.id)}" aria-label="Remove from favourites">♥</button><a class="btn3" href="#/astro/${esc(a.id)}">Chat</a></div></div>`).join('')
      : `<div class="card col" style="text-align:center;align-items:center"><p style="font-size:34px;line-height:1">♡</p><p class="h2">No favourites yet</p><p class="mut">Tap the heart on an astrologer's profile to keep them here.</p><a class="btn" href="${browseHref()}">Browse astrologers</a></div>`;
    $('#fb', v).querySelectorAll('[data-a]').forEach(el => el.onclick = e => { if (!e.target.closest('button,a')) Z.go('#/astro/' + el.dataset.a); });
    $('#fb', v).querySelectorAll('[data-un]').forEach(b => b.onclick = async () => {
      const id = b.dataset.un, prev = favs.slice(); favs = favs.filter(x => x !== id); draw();
      try { const r = await api('fav.toggle', { astrologer_id: id }); if (Array.isArray(r.favs)) favs = r.favs; S.profile.favs = favs; draw(); toast('Removed from favourites'); }
      catch (e) { favs = prev; draw(); toast(errText(e)); }
    });
  };
  draw();
};

// ---------- S31 Settings ----------
const LANGS = [['hinglish', 'Hinglish'], ['hindi', 'हिंदी'], ['english', 'English']];
const NOTIF = [['astro', 'Astrologer replies and chat updates'], ['horoscope', 'Daily horoscope'], ['offers', 'Offers and discounts'], ['whatsapp', 'WhatsApp updates']];
Z.routes.settings = async () => {
  const p = S.profile;
  const notif = { astro: false, horoscope: false, offers: false, whatsapp: false, ...(p.notif || {}) };
  const seg = (key, opts, cur) => `<div class="seg" data-seg="${key}">${opts.map(([k, l]) => `<button class="chip${cur === k ? ' on' : ''}" data-v="${k}">${esc(l)}</button>`).join('')}</div>`;
  const sw = (id, on, label, sub = '') => `<label class="za-sw"><span class="grow"><span>${esc(label)}</span>${sub ? `<span class="small" style="display:block">${esc(sub)}</span>` : ''}</span><input type="checkbox" role="switch" id="${id}" ${on ? 'checked' : ''}><i></i></label>`;
  const v = setView(`${topbar('Settings')}<div class="scroll">
    <p class="sec">Language</p>
    <div class="card col"><p class="small">App language</p>${seg('language', LANGS, p.language || 'hinglish')}
      <p class="small" style="margin-top:6px">Astrologer reply language</p>${seg('reply_language', LANGS, p.reply_language || p.language || 'hinglish')}</div>
    <p class="sec">Notifications</p>
    <div class="card col">${NOTIF.map(([k, l]) => sw('n_' + k, notif[k], l)).join('')}</div>
    <p class="sec">Kundli</p>
    <div class="card col"><p class="small">Chart style</p>${seg('chart_style', [['north', 'North Indian'], ['south', 'South Indian']], p.chart_style === 'south' ? 'south' : 'north')}</div>
    <p class="sec">Demo</p>
    <div class="card col">${sw('ft', p.fast_timers, 'Fast demo timers', 'For demos: 30 second free trial and 30 second billing minutes on new chats. Off for real users.')}
      <div><div class="kv"><span>AI replies</span><span class="${S.meta?.ai ? 'ok' : 'gold'}">${S.meta?.ai ? 'Live (Claude)' : 'Built-in'}</span></div><div class="kv"><span>Payments</span><span class="gold">${S.meta?.payments === 'razorpay_test' ? 'Razorpay test mode' : 'Built-in test mode'}</span></div><div class="kv"><span>Login</span><span class="gold">Phone OTP (demo, no SMS)</span></div></div></div>
    <p class="sec">Privacy and account</p>
    <div class="card za-list">
      <button class="za-li" id="clr"><span class="za-lic">🗑</span><span class="grow">Clear chat history</span>${chev}</button>
      <button class="za-li" id="out"><span class="za-lic">⎋</span><span class="grow">Log out</span>${chev}</button>
      <button class="za-li bad" id="del"><span class="za-lic">✕</span><span class="grow">Delete account</span>${chev}</button>
    </div>
    <p class="small" style="text-align:center">Astro v<span data-appver>${esc(appVer)}</span></p></div>`);
  const save = async (patch, revert, msg) => {
    try { const r = await api('settings.save', patch); if (r?.profile) S.profile = { ...S.profile, ...r.profile }; else Object.assign(S.profile, patch); if (msg) toast(msg); }
    catch (e) { revert(); toast(e.code === 'unknown_action' ? 'This setting can\'t be saved yet.' : errText(e)); }
  };
  v.querySelectorAll('[data-seg]').forEach(g => g.querySelectorAll('[data-v]').forEach(b => b.onclick = () => {
    const key = g.dataset.seg, val = b.dataset.v, prevEl = g.querySelector('.on');
    if (prevEl === b) return;
    g.querySelectorAll('[data-v]').forEach(x => x.classList.toggle('on', x === b));
    if (key === 'language') { try { localStorage.setItem('zoastro-lang', val); } catch {} }
    save({ [key]: val }, () => g.querySelectorAll('[data-v]').forEach(x => x.classList.toggle('on', x === prevEl)), 'Saved');
  }));
  NOTIF.forEach(([k]) => { const el = $('#n_' + k, v); el.onchange = () => { const prev = notif[k]; notif[k] = el.checked; save({ notif: { ...notif } }, () => { notif[k] = prev; el.checked = prev; }); }; });
  const ft = $('#ft', v); ft.onchange = () => save({ fast_timers: ft.checked }, () => { ft.checked = !ft.checked; }, ft.checked ? 'Fast timers on for new chats' : 'Fast timers off');
  $('#clr', v).onclick = async () => {
    if (!(await Z.ask('Clear chat history?', 'This deletes messages from your ended chats. Your wallet, transactions and predictions are not affected. This cannot be undone.', 'Clear history', 'Cancel'))) return;
    try { await api('chat.clear_history'); toast('Chat history cleared'); } catch (e) { toast(errText(e)); }
  };
  $('#out', v).onclick = async () => { if (await Z.ask('Log out?', 'You can log back in with your mobile number anytime.', 'Log out', 'Cancel')) signOut(); };
  $('#del', v).onclick = async () => {
    const w = S.wallet || {};
    const lose = [w.balance > 0 ? `your wallet balance of ${rupee(w.balance)}` : '', passOn() ? 'your active Zo Pass' : ''].filter(Boolean).join(' and ');
    if (!(await Z.ask('Delete your account?', `${lose ? `You will lose ${lose}. It is not refunded. ` : ''}Your profile, Kundli, chats and predictions will be deleted after 7 days. Log in again within 7 days to restore your account.`, 'Delete my account', 'Keep my account'))) return;
    try { await api('account.delete'); toast('Account scheduled for deletion'); await signOut(); }
    catch (e) { toast(errText(e)); }
  };
};

// ---------- S32 Help ----------
const ISSUES = ['Payment', 'Chat', 'Tarot', 'Kundli', 'Account', 'Other'];
const TSTATUS = { open: ['Open', ''], resolved: ['Resolved', 'g'], refunded: ['Refunded', 'g'] };
Z.routes.help = async () => {
  let type = '', txId = '';
  const v = setView(`${topbar('Help and support')}<div class="scroll">
    <p class="sec">What do you need help with?</p>
    <div class="wrap" id="it">${ISSUES.map(t => `<button class="chip" data-t="${t}">${t}</button>`).join('')}</div>
    <div class="fld" id="txw" hidden><label for="txs">Transaction (optional)</label><select id="txs" class="inp"><option value="">Loading…</option></select></div>
    <div class="fld"><label for="desc">Describe the issue</label><textarea id="desc" class="inp zm-ta" rows="4" maxlength="1000" placeholder="Tell us what happened"></textarea><p class="small" id="dc" style="text-align:right">0/1000</p></div>
    <p class="err-t" id="e" hidden></p>
    <button class="btn" id="sub" disabled>Submit</button>
    <p class="sec">My tickets</p><div class="col" id="tk"><p class="small">Loading…</p></div>
    <p class="small" style="text-align:center">We usually reply within 24 hours. Payment issues are checked first.</p></div>`);
  const desc = $('#desc', v);
  const ready = () => { $('#sub', v).disabled = !type || desc.value.trim().length < 10; };
  let txLoaded = false;
  const loadTx = async () => {
    if (txLoaded) return; txLoaded = true;
    const { data } = await Z.sb.from('astro_transactions').select('id,label,amount,direction,kind,created_at').order('created_at', { ascending: false }).limit(20);
    const sel = $('#txs', v); if (!sel) return;
    sel.innerHTML = `<option value="">None</option>` + (data || []).map(t => `<option value="${esc(t.id)}">${esc(fmtDT(t.created_at))} · ${esc(Z.txCancelled && Z.txCancelled(t) ? 'Cancelled' : t.direction === 'failed' ? 'Failed' : rupee(t.amount))} · ${esc(String(t.label).slice(0, 40))}</option>`).join('');
  };
  v.querySelectorAll('[data-t]').forEach(b => b.onclick = () => {
    type = b.dataset.t; v.querySelectorAll('[data-t]').forEach(x => x.classList.toggle('on', x === b));
    const showTx = type === 'Payment' || type === 'Chat' || type === 'Tarot'; $('#txw', v).hidden = !showTx; if (showTx) loadTx(); ready();
  });
  $('#txs', v).onchange = e => { txId = e.target.value; };
  desc.oninput = () => { $('#dc', v).textContent = `${desc.value.length}/1000`; ready(); };
  const loadTickets = async () => {
    const box = $('#tk', v); if (!box) return;
    try {
      const { tickets = [] } = await api('ticket.list');
      box.innerHTML = tickets.length ? tickets.map(t => { const [l, c] = TSTATUS[t.status] || [t.status || 'Open', '']; return `<div class="card col"><div class="row"><p class="h2 grow" style="font-size:15px">${esc(t.type)}</p><span class="tag ${c}">${esc(l)}</span></div><p class="small">${esc(fmtDT(t.created_at))} · #${esc(String(t.id).slice(0, 8).toUpperCase())}</p><p class="mut">${esc(t.description)}</p>${t.reply ? `<div class="za-reply"><p class="small gold">Astro support</p><p>${esc(t.reply)}</p></div>` : ''}</div>`; }).join('') : '<p class="small">No tickets yet.</p>';
    } catch (e) { box.innerHTML = `<p class="small">${e.code === 'unknown_action' ? 'Ticket history is not available yet.' : esc(errText(e))}</p>`; }
  };
  $('#sub', v).onclick = async () => {
    const b = $('#sub', v), er = $('#e', v); b.disabled = true; b.textContent = 'Submitting…'; er.hidden = true;
    try {
      await api('ticket.create', { type, description: desc.value.trim(), ...(txId ? { tx_id: txId } : {}) });
      toast('Ticket submitted. We will get back to you.');
      desc.value = ''; $('#dc', v).textContent = '0/1000'; type = ''; txId = ''; v.querySelectorAll('[data-t]').forEach(x => x.classList.remove('on')); $('#txw', v).hidden = true; $('#txs', v).value = '';
      await loadTickets();
      if (S.route === 'help') setTimeout(() => { if (S.route === 'help') loadTickets(); }, 3000); // demo: payment tickets auto-resolve
    } catch (e) { er.textContent = errText(e); er.hidden = false; }
    finally { b.textContent = 'Submit'; ready(); }
  };
  loadTickets();
};
})();

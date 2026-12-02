/* mod-money.js: Kundli (S22), Tarot (S23, S24), wallet (S25), add money (S26), payment result (S27), Zo Pass (S28).
   Replaces Z.payFlow and Z.rechargeSheet. Uses window.ZO (see bottom of app.js). */
(() => {
'use strict';
const Z = window.ZO;
if (!Z) return;
const { S, $, esc, rupee, fmtD, fmtDT, avatar, toast, api, errText, openSheet, closeSheet, setView, topbar, walletPill } = Z;

Object.assign(Z.ERR, {
  invalid_amount: 'Pick an amount between ₹50 and ₹10,000.', unknown_action: 'This feature is not available yet. Please update the app or try later.',
  gateway_error: 'The payment gateway did not respond. No money was taken. Please retry.', not_found: 'We could not find that item.',
});

// ---------- shared helpers ----------
const DEF = { rate: 20, tarot: 49, pass: 199, packs: [50, 100, 200, 500, 1000], custom_min: 50, custom_max: 10000, first_recharge_bonus: { pct: 20, cap: 200 } };
// Per-astrologer chat rates (astro_astrologers.rate) as [lowest, highest]; falls back to the configured rate.
const rateRange = () => { const r = (S.astros || []).filter(a => a.active !== false).map(a => Number(a.rate)).filter(n => n > 0); return r.length ? [Math.min(...r), Math.max(...r)] : [price('rate'), price('rate')]; };
const rateRangeTxt = () => { const [lo, hi] = rateRange(); return lo === hi ? `${rupee(lo)}/min` : `${rupee(lo)}–${hi}/min`; };
Z.rateRange = rateRange;
let cfgP = null;
// Public config with safe defaults when the action is not deployed yet.
const cfg = () => (cfgP = cfgP || api('config').then(c => ({ ...DEF, ...(c || {}) })).catch(() => ({ ...DEF })));
Z.moneyCfg = cfg;
const price = k => (S.meta?.pricing && S.meta.pricing[k]) || DEF[k];

// Extra `me` fields that app.js's loadMe does not keep (first_recharge_eligible, unread, favs).
let meP = null;
Z.meX = (force = false) => {
  if (!force && meP) return meP;
  meP = api('me').then(me => {
    if (me.profile) S.profile = { ...S.profile, ...me.profile };
    if (me.wallet) S.wallet = me.wallet;
    S.meX = { first_recharge_eligible: me.first_recharge_eligible, unread: me.unread, favs: me.profile?.favs || me.favs, busy: me.busy };
    return S.meX;
  }).catch(() => { meP = null; return S.meX || {}; });
  return meP;
};
const bonusFor = (amt, c, elig) => elig && c.first_recharge_bonus ? Math.min(c.first_recharge_bonus.cap || 200, Math.floor(amt * (c.first_recharge_bonus.pct || 20) / 100)) : 0;
const passOn = () => Z.passOn();
const shortId = id => String(id || '').replace(/-/g, '').slice(0, 10).toUpperCase();
const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const lockBox = (what, inner, sub = '') => `<div class="zm-lock"><div class="zm-blur" aria-hidden="true">${inner}</div><div class="zm-lockcta">${LOCK}<p class="h2">${esc(what)}</p><p class="small">${esc(sub || `Included with Zo Pass · 30 days, no auto-renew`)}</p><a class="btn" href="#/pass">Unlock with Zo Pass ${rupee(price('pass'))}</a></div></div>`;

// ---------- S22 Kundli ----------
const PL_NAME = { Su: 'Sun', Mo: 'Moon', Ma: 'Mars', Me: 'Mercury', Ju: 'Jupiter', Ve: 'Venus', Sa: 'Saturn', Ra: 'Rahu', Ke: 'Ketu' };
function housesOf(c) {
  if (Array.isArray(c.planets) && c.planets.length) {
    const h = {}; c.planets.forEach(p => { const n = +p.house; if (n >= 1 && n <= 12) (h[n] = h[n] || []).push(p.key + (p.retro ? '*' : '')); }); return h;
  }
  return c.houses || {};
}
function northSVG(c) {
  const pos = [[100, 56], [52, 30], [30, 52], [56, 100], [30, 148], [52, 172], [100, 150], [148, 172], [172, 148], [146, 100], [172, 52], [148, 30]];
  const H = housesOf(c); let t = '';
  for (let h = 1; h <= 12; h++) {
    const sign = ((c.lagS + h - 1) % 12) + 1; const [x, y] = pos[h - 1]; const pl = H[h] || [];
    t += `<text x="${x}" y="${y - 8}" fill="#B9ACD8" font-size="9" text-anchor="middle">${sign}</text>`;
    pl.forEach((k, i) => { const row = Math.floor(i / 2), n = Math.min(2, pl.length - row * 2), col = i % 2; t += `<text x="${x + (n === 2 ? (col ? 11 : -11) : 0)}" y="${y + 5 + row * 11}" fill="#F3EEFF" font-size="10" font-weight="700" text-anchor="middle">${esc(k)}</text>`; });
    if (h === 1) t += `<text x="${x}" y="${y + 29}" fill="#F5B53F" font-size="8" text-anchor="middle">Lagna</text>`;
  }
  return `<svg class="kchart" viewBox="0 0 200 200" role="img" aria-label="North Indian lagna chart"><rect x="4" y="4" width="192" height="192" fill="#1B0C33" stroke="#53308A" stroke-width="2"/><path d="M4 4L196 196M196 4L4 196M100 4L196 100L100 196L4 100Z" fill="none" stroke="#F5B53F" stroke-width="1.6"/>${t}</svg>`;
}
function southSVG(c) {
  // Fixed signs: Pisces top-left, clockwise. [col,row] for sign index 0 (Mesh) .. 11 (Meen).
  const cell = [[1, 0], [2, 0], [3, 0], [3, 1], [3, 2], [3, 3], [2, 3], [1, 3], [0, 3], [0, 2], [0, 1], [0, 0]];
  const H = housesOf(c); const bySign = {};
  Object.entries(H).forEach(([h, arr]) => { bySign[(c.lagS + +h - 1) % 12] = arr; });
  let t = '';
  for (let s = 0; s < 12; s++) {
    const [cx, cy] = cell[s], x = 4 + cx * 48, y = 4 + cy * 48, pl = bySign[s] || [];
    t += `<rect x="${x}" y="${y}" width="48" height="48" fill="${s === c.lagS ? '#2E1352' : '#1B0C33'}" stroke="#F5B53F" stroke-width="1.2"/>`;
    t += `<text x="${x + 4}" y="${y + 11}" fill="#B9ACD8" font-size="8">${esc(Z.RASHI[s].slice(0, 4))}</text>`;
    if (s === c.lagS) t += `<text x="${x + 44}" y="${y + 11}" fill="#F5B53F" font-size="7" text-anchor="end">Asc</text>`;
    pl.forEach((k, i) => { t += `<text x="${x + (i % 2 ? 35 : 13)}" y="${y + 26 + Math.floor(i / 2) * 11}" fill="#F3EEFF" font-size="10" font-weight="700" text-anchor="middle">${esc(k)}</text>`; });
  }
  return `<svg class="kchart" viewBox="0 0 200 200" role="img" aria-label="South Indian rashi chart"><rect x="52" y="52" width="96" height="96" fill="#140826"/><text x="100" y="96" fill="#F5B53F" font-size="11" font-weight="700" text-anchor="middle">Rashi chart</text><text x="100" y="112" fill="#8C7FB0" font-size="8" text-anchor="middle">South Indian</text>${t}</svg>`;
}
Z.chartSVGStyle = (c, style) => style === 'south' ? southSVG(c) : northSVG(c);

const KTABS = [['chart', 'Chart'], ['planets', 'Planets'], ['dasha', 'Dasha'], ['dosh', 'Dosh']];
Z.routes.kundli = async (arg) => {
  const p = S.profile, c = p.chart || {};
  let tab = KTABS.some(t => t[0] === arg) ? arg : 'chart';
  let style = p.chart_style === 'south' ? 'south' : 'north';
  const tobUnknown = p.tob_unknown || c.tobKnown === false;
  const v = setView(`${topbar('Kundli', false, `<button class="ibtn" id="kEdit" aria-label="Edit birth details"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>`)}
    <div class="zm-tabs" role="tablist">${KTABS.map(([k, l]) => `<button role="tab" data-k="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="scroll" id="kb"></div>`);
  $('#kEdit', v).onclick = () => Z.editBirth();
  const head = `<div class="card row"><div class="grow"><p class="h2">${esc(p.name)}</p><p class="small">${esc(fmtD(p.dob))} · ${tobUnknown ? 'time unknown' : esc((p.tob || '').slice(0, 5))} · ${esc(p.place)}</p></div><span class="tag">${Z.GLYPH[c.moonS] || ''} ${esc(Z.RASHI[c.moonS] || c.rashi)}</span></div>
    ${tobUnknown ? `<div class="zm-warn"><b>Lagna may be inaccurate</b><span>Your birth time is unknown, so Lagna and houses are approximate. <button class="link" id="kAdd">Add birth time</button></span></div>` : ''}`;
  const pandit = `<div class="card col"><div class="row">${avatar('vishnu')}<div class="grow"><p class="h2">Ask Pandit ji about your Kundli</p><p class="small">Dosh, dasha effects and simple remedies</p></div></div><a class="btn" href="#/astro/vishnu">Chat with Pandit ji</a></div>`;
  const lagDeg = c.lagna_deg != null && isFinite(c.lagna_deg) ? ` ${Number(c.lagna_deg).toFixed(1)}°` : '';
  const body = {
    chart: () => `<div class="card col">
        <div class="seg zm-style"><button class="chip${style === 'north' ? ' on' : ''}" data-st="north">North Indian</button><button class="chip${style === 'south' ? ' on' : ''}" data-st="south">South Indian</button></div>
        ${Z.chartSVGStyle(c, style)}
        <p class="small" style="text-align:center">${Object.entries(PL_NAME).filter(([k]) => JSON.stringify(housesOf(c)).includes('"' + k)).map(([k, n]) => `${k} ${n}`).join(' · ')}${style === 'north' ? '. Numbers are signs.' : ''}${(c.planets || []).some(x => x.retro) ? ' * retrograde.' : ''}</p></div>
      <div class="card"><div class="kv"><span>Lagna (ascendant)</span><span>${esc(c.lagna)}${esc(lagDeg)}${tobUnknown ? ' (approx.)' : ''}</span></div><div class="kv"><span>Rashi (moon sign)</span><span>${esc(c.rashi)} · ${esc(c.rashi_en)}</span></div><div class="kv"><span>Nakshatra</span><span>${esc(c.nak)}${c.pada ? ' · pada ' + esc(c.pada) : ''}</span></div><div class="kv"><span>Sun sign</span><span>${esc(c.sun)}</span></div></div>
      ${c.approxPlace ? '<p class="small">We did not recognise the birth place, so Delhi coordinates were used. Edit to a major city for better accuracy.</p>' : ''}
      ${passOn() ? '' : `<a class="card row zm-upsell" href="#/pass">${LOCK}<div class="grow"><p class="h2" style="font-size:15px">Full dasha timeline and dosh details</p><p class="small">Planets are free. Unlock the rest with Zo Pass</p></div><span class="btn3">${rupee(price('pass'))}</span></a>`}`,
    planets: () => {
      const pl = Array.isArray(c.planets) ? c.planets : null;
      const table = rows => `<div class="card zm-table"><div class="zm-tr zm-th"><span>Planet</span><span>Sign</span><span>House</span><span>Degree</span></div>${rows.map(x => `<div class="zm-tr"><span><b>${esc(x.name || PL_NAME[x.key] || x.key)}</b>${x.retro ? ' <span class="tag r">R</span>' : ''}</span><span>${esc(x.sign_name || (Number.isInteger(x.sign) ? Z.RASHI[x.sign] : x.sign) || '')}</span><span>${esc(x.house ?? '')}</span><span>${x.deg != null ? esc(Number(x.deg).toFixed(1)) + '°' : ''}</span></div>`).join('')}</div>`;
      if (!pl || !pl.length) return `<div class="card empty">Planet positions are being calculated for your chart. Check back in a little while.</div>${pandit}`;
      return table(pl) + `<p class="small">R = retrograde (vakri). Degrees are within the sign, sidereal (Lahiri).</p>${pandit}`;
    },
    dasha: () => {
      const d = Array.isArray(c.dasha) ? c.dasha : [];
      const list = `<div class="card dasha">${d.map(x => `<div class="kv${x.lord === c.cur ? ' cur' : ''}"><span>${esc(x.lord)}${x.lord === c.cur ? ' · now' : ''}</span><span>${esc(fmtD(x.from))} – ${esc(fmtD(x.to))}</span></div>`).join('')}</div>`;
      const now = c.cur ? `<div class="card col zm-dnow"><p class="small gold">CURRENT MAHADASHA</p><p class="h2">${esc(c.cur)} mahadasha</p>${c.curTo ? `<p class="small">Chal rahi hai ${esc(fmtD(c.curTo))} tak</p>` : ''}</div>` : '';
      if (!passOn()) {
        const next = d.find(x => x.from && c.curTo && String(x.from).slice(0, 10) >= String(c.curTo).slice(0, 10));
        return now + lockBox('Full dasha timeline and what comes next', list || '<div class="card dasha"></div>', `${next ? 'Next dasha, its dates' : 'Every dasha with dates'} and when your next change starts`) + pandit;
      }
      return `${now}<p class="sec">Vimshottari dasha</p>${list}${pandit}`;
    },
    dosh: () => {
      const D = c.dosh;
      const items = [['mangal', 'Mangal dosh'], ['kaal_sarp', 'Kaal Sarp dosh'], ['sade_sati', 'Shani Sade Sati']];
      // Mangal dosh is read from Lagna houses, so with an unknown birth time it is only "Possible", never certain.
      const unsure = k => k === 'mangal' && tobUnknown;
      const caveat = '<p class="small zm-dcav">Birth time unknown, so this is approximate. <button class="link" data-addtob>Add birth time</button> for a sure answer.</p>';
      const tagOf = (k, x) => !x.present ? '<span class="tag g">Not found</span>' : unsure(k) ? '<span class="tag zm-maybe">Possible</span>' : '<span class="tag r">Found</span>';
      const cards = (src, notes = true) => items.map(([k, l]) => { const x = (src || {})[k] || {}; return `<div class="card col"><div class="row"><p class="h2 grow">${l}</p>${tagOf(k, x)}</div>${x.phase ? `<p class="small gold">Phase: ${esc(x.phase)}</p>` : ''}${unsure(k) ? caveat : ''}${notes && !(unsure(k) && x.present) ? `<p class="mut">${esc(x.note || '')}</p>` : ''}</div>`; }).join('');
      if (!passOn() && D) {
        const found = items.filter(([k]) => D[k]?.present).map(([k, l]) => unsure(k) ? `possible ${l}` : l);
        const fake = '<div class="card col"><p class="h2">What it means for you</p><p class="mut">Asar, kab tak rahega, aur kin cheezon par dhyan dena hai.</p></div><div class="card col"><p class="h2">Simple remedies</p><p class="mut">Ghar par kiye ja sakne wale aasaan upay. No paid pujas.</p></div>';
        return cards(D, false) + lockBox(found.length ? `What ${found.length === 1 && /^possible /.test(found[0]) ? 'a ' : ''}${found.join(' and ')} means for you` : 'Detailed effects and remedies', fake, 'Effects, timing and simple remedies for your chart') + pandit;
      }
      if (!D) return `<div class="card empty">Dosh analysis is being prepared for your chart. Ask Pandit ji meanwhile.</div>${pandit}`;
      return cards(D) + `<p class="small">A dosh is not a curse. Pandit ji can explain what it means for you, with simple remedies. No paid pujas.</p>${pandit}`;
    },
  };
  const draw = () => {
    const kb = $('#kb', v); kb.innerHTML = head + body[tab]() + (tab === 'chart' ? pandit : '');
    kb.querySelectorAll('#kAdd, [data-addtob]').forEach(b => b.onclick = () => Z.editBirth());
    kb.querySelectorAll('[data-st]').forEach(b => b.onclick = async () => {
      const ns = b.dataset.st; if (ns === style) return; style = ns; draw();
      try { const r = await api('settings.save', { chart_style: ns }); if (r?.profile) S.profile = { ...S.profile, ...r.profile }; else S.profile.chart_style = ns; }
      catch { S.profile.chart_style = ns; }
    });
  };
  v.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { tab = b.dataset.k; v.querySelectorAll('[data-k]').forEach(x => x.classList.toggle('on', x === b)); history.replaceState(null, '', '#/kundli/' + tab); draw(); });
  draw();
};

// Shared with mod-account (S30): warn that editing regenerates the Kundli.
Z.editBirth = async () => {
  if (await Z.ask('Edit birth details?', 'Changing your birth details will regenerate your Kundli: chart, planets, dasha and dosh. Old chats and predictions stay as they are.', 'Edit details', 'Cancel')) Z.go('#/onboard/edit');
};

// ---------- S23 Tarot pick ----------
const TOPICS = ['Love', 'Career', 'Money', 'Marriage', 'Family', 'Health', 'General'];
let draft = { topic: 'Love', q: '', picks: [] };
const readings = {}; // id -> reading (cache)
const tarotPrice = () => price('tarot');
const tarotCost = () => {
  const w = S.wallet || {};
  if (passOn() && w.pass_tarot > 0) return { label: `Free (${w.pass_tarot} left)`, via: 'pass' };
  if (!w.free_tarot_used) return { label: 'First reading free', via: 'free' };
  return { label: rupee(tarotPrice()), via: 'wallet' };
};
async function loadReadings() {
  try { const r = await api('tarot.list'); const list = r.readings || []; list.forEach(x => readings[x.id] = { ...readings[x.id], ...x }); return list; }
  catch {
    const { data } = await Z.sb.from('astro_tarot').select('*').order('created_at', { ascending: false }).limit(20);
    (data || []).forEach(x => readings[x.id] = { ...x, ...readings[x.id] }); return data || [];
  }
}
Z.routes.tarot = async () => {
  await Z.refreshWallet();
  const v = setView(`${topbar('Tarot', false, walletPill())}<div class="scroll">
    <div class="row">${avatar('rhea')}<div class="grow"><p class="h2">Tarot with Rhea</p><p class="small">Pick a topic, think of your question, then pick 3 cards.</p></div></div>
    <div class="wrap" id="topics" role="group" aria-label="Topic">${TOPICS.map(t => `<button class="chip${t === draft.topic ? ' on' : ''}" data-t="${t}">${t}</button>`).join('')}</div>
    <div class="fld"><label for="q">Your question (optional)</label><textarea id="q" class="inp zm-ta" maxlength="200" rows="2" placeholder="e.g. Kya is saal shaadi ka yog hai?">${esc(draft.q)}</textarea><p class="small" id="qc" style="text-align:right">${draft.q.length}/200</p></div>
    <div class="deck zm-deck" id="deck">${[0, 1, 2, 3, 4, 5].map(i => `<button class="tc" data-c="${i}" aria-label="Card ${i + 1}" aria-pressed="false">${cardBack()}<i class="zm-n"></i></button>`).join('')}</div>
    <p class="small" id="pk" style="text-align:center"></p>
    <button class="btn" id="rev" disabled></button>
    <p class="small" style="text-align:center" id="pnote"></p>
    <p class="sec">Past readings</p><div class="col" id="past"><p class="small">Loading…</p></div></div>`);
  const sync = () => {
    v.querySelectorAll('[data-c]').forEach(x => { const k = draft.picks.indexOf(+x.dataset.c); x.classList.toggle('on', k >= 0); x.setAttribute('aria-pressed', k >= 0); x.querySelector('.zm-n').textContent = k >= 0 ? k + 1 : ''; });
    const cost = tarotCost();
    $('#pk', v).textContent = draft.picks.length < 3 ? `Pick ${3 - draft.picks.length} more card${draft.picks.length === 2 ? '' : 's'} · ${draft.picks.length} of 3` : 'Ready. Rhea will read Past, Present and Future.';
    const b = $('#rev', v); b.disabled = draft.picks.length < 3; b.textContent = `Reveal · ${cost.label}`;
    $('#pnote', v).textContent = cost.via === 'wallet' ? `${rupee(tarotPrice())} from wallet (balance ${rupee(S.wallet?.balance)}).` : cost.via === 'pass' ? 'Uses 1 Zo Pass Tarot credit.' : 'Your first Tarot reading is on us.';
  };
  v.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { draft.topic = b.dataset.t; v.querySelectorAll('[data-t]').forEach(x => x.classList.toggle('on', x === b)); });
  const q = $('#q', v); q.oninput = () => { draft.q = q.value.slice(0, 200); $('#qc', v).textContent = `${draft.q.length}/200`; };
  v.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { const i = +b.dataset.c; if (draft.picks.includes(i)) draft.picks = draft.picks.filter(x => x !== i); else if (draft.picks.length < 3) draft.picks.push(i); sync(); });
  const needRecharge = () => Z.rechargeSheet({ need: tarotPrice(), reason: `A Tarot reading costs ${rupee(tarotPrice())}. Add money and come back to your cards.`, after: () => Z.go('#/tarot') });
  $('#rev', v).onclick = async () => {
    const cost = tarotCost();
    if (cost.via === 'wallet' && (S.wallet?.balance || 0) < tarotPrice()) return needRecharge();
    const b = $('#rev', v); b.disabled = true; b.textContent = 'Shuffling your cards…';
    try {
      const r = await api('tarot.draw', { topic: draft.topic, question: draft.q.trim(), picks: draft.picks.slice() });
      const rd = { ...r.reading, followup_until: r.followup_until ?? r.reading?.followup_until ?? null, _fresh: true };
      readings[rd.id] = rd; draft = { topic: draft.topic, q: '', picks: [] };
      await Z.refreshWallet();
      Z.go('#/reading/' + rd.id);
    } catch (e) { sync(); if (e.code === 'need_recharge') needRecharge(); else toast(errText(e)); }
  };
  sync();
  const list = await loadReadings();
  const box = $('#past', v); if (!box) return;
  box.innerHTML = list.length ? list.map(r => `<a class="card row zm-past" href="#/reading/${esc(r.id)}"><div class="zm-mini">${(r.cards || []).slice(0, 3).map(() => '<i></i>').join('')}</div><div class="grow"><p class="h2 one" style="font-size:15px">${esc(r.topic || 'General')} · ${(r.cards || []).map(c => esc(c.name)).join(', ')}</p><p class="small">${esc(fmtDT(r.created_at))} · ${r.paid_via === 'wallet' ? esc(rupee(r.price)) : r.paid_via === 'pass' ? 'Zo Pass' : 'Free'}${(r.followups || r.messages || []).length ? ` · ${(r.followups || r.messages).length} follow-ups` : ''}</p></div><span class="gold">›</span></a>`).join('') : '<p class="small">No readings yet. Your first one is free.</p>';
};

// ---------- S24 Tarot reading ----------
// Tarot card art: one inline-SVG generator for faces and backs (no image files).
const MAJORS = ['The Fool', 'The Magician', 'The High Priestess', 'The Empress', 'The Emperor', 'The Hierophant', 'The Lovers', 'The Chariot', 'Strength', 'The Hermit', 'Wheel of Fortune', 'Justice', 'The Hanged Man', 'Death', 'Temperance', 'The Devil', 'The Tower', 'The Star', 'The Moon', 'The Sun', 'Judgement', 'The World'];
const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX', 'XXI'];
const RANKS = { Ace: 'A', Two: '2', Three: '3', Four: '4', Five: '5', Six: '6', Seven: '7', Eight: '8', Nine: '9', Ten: '10', Page: 'P', Knight: 'Kn', Queen: 'Q', King: 'K' };
const SUITS = { Wands: ['#3A1530', '#E8873A'], Cups: ['#152447', '#6FC3E8'], Swords: ['#241A45', '#C9C3F0'], Pentacles: ['#1E2B1C', '#F5B53F'] };
let svgN = 0;
const star = (cx, cy, r, n = 5, k = 0.45) => { let d = ''; for (let i = 0; i < n * 2; i++) { const a = Math.PI * i / n - Math.PI / 2, rr = i % 2 ? r * k : r; d += (i ? 'L' : 'M') + (cx + rr * Math.cos(a)).toFixed(1) + ' ' + (cy + rr * Math.sin(a)).toFixed(1); } return d + 'Z'; };
const MOTIF = {
  sun: c => `<circle cx="50" cy="68" r="15" fill="${c}"/>${Array.from({ length: 12 }, (_, i) => { const a = i * Math.PI / 6; return `<path d="M${(50 + 19 * Math.cos(a)).toFixed(1)} ${(68 + 19 * Math.sin(a)).toFixed(1)}L${(50 + 27 * Math.cos(a)).toFixed(1)} ${(68 + 27 * Math.sin(a)).toFixed(1)}" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>`; }).join('')}<circle cx="50" cy="68" r="9" fill="none" stroke="#2A0B4D" stroke-width="1.2" opacity=".5"/>`,
  moon: c => `<circle cx="50" cy="68" r="24" fill="none" stroke="${c}" stroke-width="1" opacity=".45"/><path d="M57 46a22 22 0 1 0 0 44a28 28 0 0 1 0-44z" fill="${c}"/><path d="${star(68, 54, 4)}" fill="${c}"/><path d="${star(70, 82, 2.6)}" fill="${c}"/>`,
  star: c => `<path d="${star(50, 68, 24, 8, 0.42)}" fill="${c}"/><path d="${star(50, 68, 11, 8, 0.5)}" fill="#2A0B4D" opacity=".35"/><path d="${star(28, 48, 3)}" fill="${c}"/><path d="${star(73, 90, 3)}" fill="${c}"/><path d="${star(74, 46, 2.2)}" fill="${c}"/>`,
  eye: c => `<path d="M24 68Q50 44 76 68Q50 92 24 68z" fill="none" stroke="${c}" stroke-width="2.4"/><circle cx="50" cy="68" r="8" fill="${c}"/><path d="M50 36v8M50 92v8M30 44l5 5M70 44l-5 5" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`,
};
const SUIT_ART = {
  Wands: c => `<g transform="rotate(-20 50 68)"><rect x="47" y="40" width="6" height="56" rx="3" fill="${c}"/><path d="M53 50q9-4 10-12q-9 2-10 12zM47 62q-9-4-10-12q9 2 10 12zM53 76q9-4 10-12q-9 2-10 12z" fill="${c}" opacity=".85"/></g>`,
  Cups: c => `<path d="M33 46h34q0 24-17 28q-17-4-17-28z" fill="${c}"/><rect x="47.5" y="74" width="5" height="12" fill="${c}"/><path d="M38 92q12-8 24 0z" fill="${c}"/><path d="M38 50h24" stroke="#2A0B4D" stroke-width="1.5" opacity=".4"/>`,
  Swords: c => `<path d="M50 34l5 10v34h-10v-34z" fill="${c}"/><rect x="36" y="78" width="28" height="5" rx="2.5" fill="${c}"/><rect x="47.5" y="83" width="5" height="11" fill="${c}"/><circle cx="50" cy="97" r="3.5" fill="${c}"/><path d="M50 40v36" stroke="#2A0B4D" stroke-width="1" opacity=".4"/>`,
  Pentacles: c => `<circle cx="50" cy="68" r="22" fill="none" stroke="${c}" stroke-width="3"/><circle cx="50" cy="68" r="17" fill="none" stroke="${c}" stroke-width="1"/><path d="${star(50, 68, 16, 5, 0.382)}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`,
};
function tarotSVG(name, idx = 0) {
  const id = 'zt' + (++svgN), n = String(name || 'Tarot');
  if (n === '__back') {
    return `<svg viewBox="0 0 100 150" aria-hidden="true" class="zm-svg"><defs><pattern id="${id}p" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="12" height="12" fill="#24104A"/><path d="M0 0h12v12" fill="none" stroke="#4A2A86" stroke-width="1"/><circle cx="6" cy="6" r="1" fill="#F5B53F" opacity=".55"/></pattern></defs>
      <rect x="1" y="1" width="98" height="148" rx="9" fill="#1A0930" stroke="#F5B53F" stroke-width="2"/><rect x="7" y="7" width="86" height="136" rx="5" fill="url(#${id}p)" stroke="#F5B53F" stroke-width=".8"/>
      <circle cx="50" cy="75" r="21" fill="#1A0930" stroke="#F5B53F" stroke-width="1.4"/><circle cx="50" cy="75" r="16" fill="none" stroke="#F5B53F" stroke-width=".6"/><path d="M55 62a13 13 0 1 0 0 26a17 17 0 0 1 0-26z" fill="#F5B53F"/><path d="${star(57, 70, 3.2)}" fill="#F5B53F"/>
      ${[[16, 18], [84, 18], [16, 132], [84, 132]].map(([x, y]) => `<path d="${star(x, y, 4.5, 4, 0.35)}" fill="#F5B53F"/>`).join('')}</svg>`;
  }
  const mi = MAJORS.findIndex(m => n.toLowerCase() === m.toLowerCase());
  const suit = Object.keys(SUITS).find(k => n.endsWith(k));
  const [bg, fg] = suit ? SUITS[suit] : ['#3D1468', '#F5B53F'];
  let art, top;
  if (suit) {
    const rank = n.split(' ')[0];
    top = RANKS[rank] || '';
    art = SUIT_ART[suit](fg) + (/Queen|King/.test(rank) ? `<path d="M38 30l4 6l8-8l8 8l4-6v8h-24z" fill="${fg}"/>` : '');
  } else {
    const k = mi >= 0 ? mi : Math.abs(idx);
    const m = /sun/i.test(n) ? 'sun' : /moon/i.test(n) ? 'moon' : /star/i.test(n) ? 'star' : ['star', 'sun', 'moon', 'eye'][k % 4];
    top = mi >= 0 ? ROMAN[mi] : '';
    art = MOTIF[m](fg);
  }
  const fs = n.length > 16 ? 7 : n.length > 12 ? 8 : 9;
  return `<svg viewBox="0 0 100 150" role="img" aria-label="${esc(n)}" class="zm-svg"><defs><linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="#12061F"/></linearGradient><radialGradient id="${id}r" cx=".5" cy=".45" r=".5"><stop offset="0" stop-color="${fg}" stop-opacity=".28"/><stop offset="1" stop-color="${fg}" stop-opacity="0"/></radialGradient></defs>
    <rect x="1" y="1" width="98" height="148" rx="9" fill="url(#${id}g)" stroke="#F5B53F" stroke-width="2"/><rect x="6" y="6" width="88" height="138" rx="5" fill="none" stroke="#F5B53F" stroke-width=".7" opacity=".8"/>
    <circle cx="50" cy="68" r="38" fill="url(#${id}r)"/>
    ${top ? `<text x="50" y="22" text-anchor="middle" font-family="Saira,sans-serif" font-size="10" font-weight="700" fill="#F5B53F">${esc(top)}</text>` : ''}
    <path d="${star(14, 14, 3, 4, 0.35)}M${star(86, 14, 3, 4, 0.35).slice(1)}" fill="#F5B53F" opacity=".8"/>
    ${art}
    <rect x="10" y="114" width="80" height="22" rx="4" fill="#12061F" opacity=".75" stroke="#F5B53F" stroke-width=".6"/>
    <text x="50" y="128.5" text-anchor="middle" font-family="Saira,sans-serif" font-size="${fs}" font-weight="700" fill="#F3EEFF">${esc(n)}</text></svg>`;
}
const cardBack = () => tarotSVG('__back');
Z.tarotSVG = tarotSVG;
Z.routes.reading = async (id) => {
  let r = readings[id];
  if (!r || !r.cards) { await loadReadings(); r = readings[id]; }
  if (!r) { toast('Reading not found'); return Z.go('#/tarot'); }
  const fresh = !!r._fresh; r._fresh = false;
  let until = r.followup_until ? new Date(r.followup_until).getTime() : null;
  const msgs = (r.followups || r.messages || r.follow_ups || []).map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.text ?? m.content ?? '', at: m.at ?? m.created_at }));
  const v = setView(`${topbar('Your reading', true, walletPill())}<div class="scroll" id="rs">
    <div class="row">${avatar('rhea', 'sm')}<div class="grow"><p class="h2" style="font-size:15px">${esc(r.topic || 'General')} reading</p><p class="small zm-wrap">${r.question ? '"' + esc(r.question) + '"' : 'No specific question'} · ${esc(fmtDT(r.created_at))}</p></div></div>
    <div class="zm-spread">${(r.cards || []).map((c, i) => `<div class="zm-slot"><p class="small gold">${esc(c.position || ['Past', 'Present', 'Future'][i])}</p>
      <div class="zm-flip${fresh ? '' : ' on'}" data-f="${i}"><div class="zm-in"><div class="zm-back">${cardBack()}</div><div class="zm-face${c.reversed ? ' rev' : ''}">${tarotSVG(c.name, i)}</div></div></div>
      <p class="small zm-cn" ${fresh ? 'hidden' : ''}>${esc(c.name)}${c.reversed ? ' · reversed' : ''}</p></div>`).join('')}</div>
    <div class="card col zm-interp" id="interp" ${fresh ? 'hidden' : ''}><div class="row">${avatar('rhea', 'sm', false)}<p class="h2 grow" style="font-size:15px">Rhea says</p></div><p style="white-space:pre-wrap">${esc(r.reading)}</p></div>
    <div class="col" id="fu" ${fresh ? 'hidden' : ''}>
      <p class="sec">Ask Rhea a follow-up</p>
      <div class="zm-fstat" id="fst"></div>
      <div class="col" id="fmsgs"></div>
      <div class="zm-fin"><textarea id="ftx" class="inp zm-ta" rows="2" maxlength="500" placeholder="Ask about these cards…" aria-label="Follow-up question"></textarea><button class="send" id="fsend" aria-label="Send">${Z.ICON.send}</button></div>
      <a class="btn2" href="#/tarot">New reading</a>
    </div></div>`);
  const fm = $('#fmsgs', v);
  const bubble = m => { const d = document.createElement('div'); d.className = 'bub ' + (m.role === 'user' ? 'u' : 'a'); d.textContent = m.text; fm.appendChild(d); return d; };
  msgs.forEach(bubble);
  const winOpen = () => until && until > Date.now();
  const status = () => {
    const el = $('#fst', v); if (!el) return;
    const w = S.wallet || {};
    if (!until) el.innerHTML = `<span class="tag g">FREE</span> Your first follow-up starts a free 10-minute window.`;
    else if (winOpen()) el.innerHTML = `<span class="tag g">FREE</span> Free follow-ups for <b class="clock">${Z.mmss((until - Date.now()) / 1000)}</b>`;
    else el.innerHTML = `<span class="tag">${passOn() && w.pass_tarot > 0 ? 'ZO PASS' : rupee(tarotPrice())}</span> Free window over. ${passOn() && w.pass_tarot > 0 ? `Each question uses 1 Zo Pass Tarot credit (${w.pass_tarot} left).` : `Each question costs ${rupee(tarotPrice())}.`}`;
  };
  status(); Z.every(1000, status);
  if (fresh) {
    v.querySelectorAll('[data-f]').forEach((el, i) => setTimeout(() => { el.classList.add('on'); el.parentElement.querySelector('.zm-cn').hidden = false; }, 400 + i * 700));
    setTimeout(() => { const a = $('#interp', v), b = $('#fu', v); if (a) a.hidden = false; if (b) b.hidden = false; }, 400 + 3 * 700);
  }
  let sending = false;
  const tx = $('#ftx', v);
  const send = async () => {
    const text = tx.value.trim(); if (!text || sending) return;
    const w = S.wallet || {}, paid = until && !winOpen(), usePass = passOn() && w.pass_tarot > 0;
    if (paid && !usePass) {
      if ((w.balance || 0) < tarotPrice()) return Z.rechargeSheet({ need: tarotPrice(), reason: `Follow-up questions cost ${rupee(tarotPrice())} after the free 10 minutes.`, after: () => Z.go('#/reading/' + id) });
      if (!(await Z.ask(`Ask for ${rupee(tarotPrice())}?`, `Your free 10 minutes are over. This question will cost ${rupee(tarotPrice())} from your wallet (balance ${rupee(w.balance)}).`, `Ask · ${rupee(tarotPrice())}`, 'Not now'))) return;
    }
    sending = true; $('#fsend', v).disabled = true; tx.value = '';
    bubble({ role: 'user', text });
    const ty = document.createElement('div'); ty.className = 'typing'; ty.innerHTML = '<i></i><i></i><i></i>'; fm.appendChild(ty); ty.scrollIntoView({ block: 'end' });
    try {
      const res = await api('tarot.ask', { reading_id: id, text });
      ty.remove(); bubble({ role: 'assistant', text: res.reply || '' }).scrollIntoView({ block: 'end' });
      if (res.followup_until) until = new Date(res.followup_until).getTime();
      r.followup_until = res.followup_until || r.followup_until;
      (r.followups = r.followups || msgs.map(m => ({ role: m.role, text: m.text }))).push({ role: 'user', text }, { role: 'assistant', text: res.reply || '' });
      if (res.charged) { await Z.refreshWallet(); toast(res.charged.via === 'pass' ? '1 Zo Pass Tarot credit used' : `${rupee(res.charged.price)} charged from wallet`); }
      status();
    } catch (e) {
      ty.remove(); fm.lastElementChild?.classList.contains('u') && fm.lastElementChild.remove(); tx.value = text;
      if (e.code === 'need_recharge') Z.rechargeSheet({ need: tarotPrice(), reason: `Follow-up questions cost ${rupee(tarotPrice())} after the free 10 minutes.`, after: () => Z.go('#/reading/' + id) });
      else if (e.code === 'unknown_action') { const d = document.createElement('div'); d.className = 'sysm'; d.innerHTML = 'Follow-ups are not live yet. <a class="link" href="#/astro/rhea">Chat with Rhea</a>'; fm.appendChild(d); }
      else toast(errText(e));
    } finally { sending = false; const b = $('#fsend', v); if (b) b.disabled = false; }
  };
  $('#fsend', v).onclick = send;
  tx.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
};

// ---------- S25 Wallet ----------
// A checkout the user closed or cancelled is not a failure: show it as a neutral "Cancelled".
const CANCEL_RE = /cancel|checkout closed/i;
const txCancelled = (t, p) => !!t && (t.status === 'cancelled' || t.direction === 'cancelled' || p?.status === 'cancelled' ||
  ((t.direction === 'failed' || t.status === 'failed') && t.kind !== 'chat_minute' && CANCEL_RE.test([t.label, t.reason, t.failure_reason, t.meta?.reason, p?.failure_reason, p?.reason].filter(Boolean).join(' '))));
const txFailed = t => t.direction === 'failed' || t.direction === 'cancelled';
const txLabel = t => txCancelled(t) && /^payment failed/i.test(String(t.label || '')) ? 'Payment cancelled. No money taken.' : t.label;
const txCls = t => txCancelled(t) ? 'cx' : t.direction === 'credit' ? 'ok' : txFailed(t) ? 'bad' : '';
Z.txCancelled = txCancelled;
const txType = t => txCancelled(t) ? 'Cancelled' : txFailed(t) ? (t.kind === 'chat_minute' ? 'Not charged' : 'Failed') : ({ recharge: 'Recharge', bonus: 'Bonus', pass: 'Zo Pass', pass_minute: 'Pass minute', chat_minute: 'Chat', tarot: 'Tarot', tarot_followup: 'Tarot', refund: 'Refund' }[t.kind] || (t.direction === 'credit' ? 'Credit' : 'Debit'));
const txIcon = t => txCancelled(t) ? '×' : txFailed(t) ? '!' : ({ recharge: '+', bonus: '★', pass: 'Z', pass_minute: 'Z', chat_minute: '💬', tarot: '✦', tarot_followup: '✦', refund: '↺' }[t.kind] || '•');
const txAmt = t => txCancelled(t) ? 'Cancelled' : txFailed(t) ? (t.kind === 'chat_minute' ? '₹0' : 'Failed') : t.kind === 'pass_minute' ? 'Pass' : (t.direction === 'credit' ? '+' : t.direction === 'debit' || t.direction === 'purchase' ? '−' : '') + rupee(t.amount);
const hasInvoice = t => (t.kind === 'recharge' || t.kind === 'pass') && !txFailed(t) && !txCancelled(t);
let txCache = [];

Z.routes.wallet = async (arg) => {
  if (arg === '?pass') return Z.go('#/pass');
  await Z.refreshWallet();
  const w = S.wallet || {}, [lo, hi] = rateRange(), bal = Number(w.balance) || 0;
  const minsLine = bal >= lo ? `≈ ${Math.floor(bal / hi) === Math.floor(bal / lo) ? Math.floor(bal / lo) : `${Math.floor(bal / hi)}–${Math.floor(bal / lo)}`} min of chat at ${rateRangeTxt()}` : `Chat from ${rupee(lo)}/min`;
  const v = setView(`${topbar('Wallet')}<div class="scroll">
    <div class="card col zm-balcard"><p class="small">Wallet balance</p><p class="bal" data-bal>${rupee(w.balance)}</p><p class="small">${esc(minsLine)}</p><button class="btn" id="add">Add money</button><p class="small" style="text-align:center">Test mode. No real money moves.</p></div>
    ${passOn() ? `<a class="zp" href="#/pass"><div class="grow"><p class="t">ZO PASS ACTIVE</p><p class="small" style="color:#FFE7BF">${esc(w.pass_minutes)} chat min · ${esc(w.pass_tarot)} Tarot left</p><p class="small" style="color:#FFE7BF">Valid till ${esc(fmtD(w.pass_until))} · auto-renew off</p></div><span class="btn3">Extend</span></a>`
      : `<a class="zp" href="#/pass"><div class="grow"><p class="t">ZO PASS</p><p class="small" style="color:#FFE7BF">30 chat minutes · 3 Tarot · full Kundli · 30 days</p><p class="small" style="color:#FFE7BF;margin-top:4px">One-time payment. No auto-renew.</p></div><div style="text-align:right"><p class="p">${rupee(price('pass'))}</p><span class="small">/30 days</span></div></a>`}
    <div class="row"><p class="sec grow">Transactions</p></div>
    <div class="wrap" id="tf">${[['all', 'All'], ['in', 'Money in'], ['out', 'Spent'], ['failed', 'Failed']].map(([k, l], i) => `<button class="chip${i ? '' : ' on'}" data-f="${k}">${l}</button>`).join('')}</div>
    <div class="card" id="tx"><p class="small">Loading…</p></div>
    <a class="small" href="#/help" style="text-align:center;color:var(--gold)">Problem with a payment? Get help</a></div>`);
  $('#add', v).onclick = () => Z.rechargeSheet({ after: () => Z.routes.wallet() });
  Z.meX(true);
  const { data, error } = await Z.sb.from('astro_transactions').select('*').order('created_at', { ascending: false }).limit(100);
  txCache = data || [];
  let filter = 'all';
  const draw = () => {
    const el = $('#tx', v); if (!el) return;
    const rows = txCache.filter(t => filter === 'all' || (filter === 'in' && t.direction === 'credit') || (filter === 'out' && (t.direction === 'debit' || t.direction === 'purchase')) || (filter === 'failed' && (txFailed(t) || txCancelled(t))));
    el.innerHTML = error ? `<p class="empty">${esc(errText(error))}</p>` : rows.length ? rows.map(t => `<button class="txn zm-txn" data-id="${esc(t.id)}"><span class="zm-ic ${txCancelled(t) ? 'cx' : t.direction === 'credit' ? 'in' : txFailed(t) ? 'bad' : ''}">${txIcon(t)}</span><div class="grow"><p class="one">${esc(txLabel(t))}</p><p class="small">${esc(txType(t))} · ${esc(fmtDT(t.created_at))}</p></div><span class="amt ${txCls(t)}">${esc(txAmt(t))}</span></button>`).join('') : '<p class="empty">No transactions here yet.</p>';
    el.querySelectorAll('[data-id]').forEach(b => b.onclick = () => txSheet(txCache.find(t => t.id === b.dataset.id)));
  };
  v.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; v.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b)); draw(); });
  draw();
};

async function txSheet(t) {
  if (!t) return;
  const sh = openSheet(`<div class="row"><p class="h2 grow">${esc(txType(t))}</p><span class="amt ${txCls(t)}" id="txa" style="font-weight:800;font-size:20px">${esc(txAmt(t))}</span></div>
    <p class="mut">${esc(txLabel(t))}</p>
    <div class="card" id="txd">${txKv(t, null)}</div><div id="inv"></div>
    <button class="link" data-close style="align-self:center">Close</button>`);
  let pay = null;
  try { const r = await api('wallet.tx', { id: t.id }); if (r.tx) Object.assign(t, r.tx); pay = r.payment || null; }
  catch {
    if (t.ref_id && hasInvoice(t)) { const { data } = await Z.sb.from('astro_payments').select('*').eq('id', t.ref_id).maybeSingle(); pay = data || null; }
  }
  if (!sh.isConnected) return;
  $('#txd', sh).innerHTML = txKv(t, pay);
  if (txCancelled(t, pay)) { const a = $('#txa', sh); if (a) { a.className = 'amt cx'; a.textContent = 'Cancelled'; } }
  if (txCancelled(t, pay)) {
    $('#inv', sh).innerHTML = `<p class="small">You closed the checkout before paying, so nothing was charged and nothing was added.</p>`;
  } else if (hasInvoice(t)) {
    const inv = invoiceData(t, pay);
    $('#inv', sh).innerHTML = `<p class="sec">Invoice</p><div class="card zm-inv">${invoiceInner(inv)}</div><button class="btn" id="dl">Download invoice</button>`;
    $('#dl', sh).onclick = () => downloadInvoice(inv);
  } else if (t.direction === 'failed') {
    $('#inv', sh).innerHTML = `<p class="small">No money was taken for this. If your bank shows a debit, it is refunded automatically within 5 to 7 working days. <a class="gold" href="#/help">Get help</a></p>`;
  }
}
const txKv = (t, p) => [
  ['Status', txCancelled(t, p) ? '<b class="cx">Cancelled · no money taken</b>' : txFailed(t) ? '<b class="bad">Failed · no money taken</b>' : '<b class="ok">Successful</b>'],
  ['Date', esc(fmtDT(t.created_at))],
  t.balance_after != null ? ['Balance after', esc(rupee(t.balance_after))] : null,
  ['Transaction ID', esc(shortId(t.id))],
  p ? ['Payment ID', esc(p.provider_payment_id || shortId(p.id))] : null,
  p ? ['Paid via', esc(p.provider === 'razorpay' ? 'Razorpay (test mode)' : 'Test checkout')] : null,
  p?.failure_reason ? ['Reason', esc(p.failure_reason)] : null,
].filter(Boolean).map(([k, val]) => `<div class="kv"><span>${k}</span><span style="text-align:right">${val}</span></div>`).join('');

function invoiceData(t, p) {
  const total = Number(t.amount) || 0, base = Math.round(total / 1.18 * 100) / 100, gst = Math.round((total - base) * 100) / 100;
  return {
    no: 'ZA-' + shortId(p?.id || t.id), date: fmtD(p?.settled_at || t.created_at), item: t.kind === 'pass' ? 'Zo Pass · 30 days (30 chat min, 3 Tarot, full Kundli)' : 'Wallet recharge',
    name: S.profile?.name || '', phone: S.profile?.phone ? '+91 ' + S.profile.phone : '', total, base, cgst: Math.round(gst / 2 * 100) / 100, sgst: Math.round((gst - Math.round(gst / 2 * 100) / 100) * 100) / 100,
    pay: p?.provider_payment_id || (p ? shortId(p.id) : ''), txn: shortId(t.id),
  };
}
const r2 = n => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const invoiceInner = i => `<div class="kv"><span>Invoice no.</span><span>${esc(i.no)}</span></div><div class="kv"><span>Date</span><span>${esc(i.date)}</span></div><div class="kv"><span>Billed to</span><span style="text-align:right">${esc(i.name)}<br>${esc(i.phone)}</span></div><div class="kv"><span>Item</span><span style="text-align:right">${esc(i.item)}</span></div><div class="kv"><span>Taxable value</span><span>${esc(r2(i.base))}</span></div><div class="kv"><span>CGST 9%</span><span>${esc(r2(i.cgst))}</span></div><div class="kv"><span>SGST 9%</span><span>${esc(r2(i.sgst))}</span></div><div class="kv"><span><b>Total (GST incl.)</b></span><span><b>${esc(r2(i.total))}</b></span></div><p class="small" style="margin-top:8px">Test mode receipt. No real money was charged.</p>`;
function invoiceHTML(i) {
  const row = (k, val, b) => `<tr><td>${b ? '<b>' + k + '</b>' : k}</td><td class="r">${b ? '<b>' + val + '</b>' : val}</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invoice ${esc(i.no)} · Astro</title>
<style>body{font:14px/1.5 system-ui,sans-serif;color:#1A0A2E;max-width:640px;margin:24px auto;padding:0 16px}h1{margin:0;color:#6E22B0;font-size:24px}.m{color:#666;font-size:12px}table{width:100%;border-collapse:collapse;margin-top:16px}td{padding:8px 0;border-bottom:1px solid #ddd;vertical-align:top}.r{text-align:right}.t{border:2px dashed #C13BFF;padding:8px 12px;border-radius:8px;margin-top:16px;color:#6E22B0;font-weight:600}button{margin-top:16px;padding:10px 18px;border-radius:8px;border:0;background:#6E22B0;color:#fff;font-weight:700;cursor:pointer}@media print{button{display:none}}</style></head><body>
<h1>Astro</h1><p class="m">Demo app · Tax invoice (test mode)</p>
<table>${row('Invoice no.', esc(i.no))}${row('Date', esc(i.date))}${row('Billed to', esc(i.name) + '<br>' + esc(i.phone))}${row('Item', esc(i.item))}${row('Taxable value', esc(r2(i.base)))}${row('CGST @ 9%', esc(r2(i.cgst)))}${row('SGST @ 9%', esc(r2(i.sgst)))}${row('Total (GST inclusive)', esc(r2(i.total)), true)}${i.pay ? row('Payment ID', esc(i.pay)) : ''}${row('Transaction ID', esc(i.txn))}</table>
<p class="t">TEST MODE: no real money was charged. This document is a demo receipt, not a valid tax invoice.</p>
<button onclick="window.print()">Print or save as PDF</button></body></html>`;
}
function downloadInvoice(i) {
  const html = invoiceHTML(i);
  let w = null;
  try { w = window.open('', '_blank'); } catch {}
  if (w && w.document) { w.document.open(); w.document.write(html); w.document.close(); return; }
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const a = document.createElement('a'); a.href = url; a.download = `astro-invoice-${i.no}.html`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000); toast('Invoice downloaded');
}

// ---------- S26 Add money ----------
// Default pack: with a known need, the smallest pack that covers the shortfall (₹49 Tarot at ₹0 -> ₹50); otherwise ₹100.
const defaultPack = (packs, need, bal) => {
  const ps = [...packs].map(Number).filter(p => p > 0).sort((a, b) => a - b);
  if (!(Number(need) > 0)) return ps.find(p => p >= 100) || ps[ps.length - 1];
  const short = Math.max(1, Math.ceil(Number(need) - (Number(bal) || 0)));
  return ps.find(p => p >= short) || ps[ps.length - 1];
};
Z.defaultPack = defaultPack;
// onPaid(paid): optional. Called instead of the success screen when the payment succeeds (e.g. the chat lock sheet
// continues the chat straight away). `after` still runs from the result screen when onPaid is not given.
Z.rechargeSheet = function rechargeSheet({ need = 0, reason = '', after, rate = 0, onPaid } = {}) {
  let c = { ...DEF, packs: S.meta?.pricing?.packs || DEF.packs };
  let elig = S.meX?.first_recharge_eligible;
  let amt = defaultPack(c.packs, need, S.wallet?.balance), custom = false;
  const sh = openSheet(`<div class="row"><p class="h2 grow">Add money</p><span class="tag r">TEST MODE</span></div>${reason ? `<p class="mut">${esc(reason)}</p>` : ''}
    <div id="frb"></div>
    <p class="small">Balance <b data-bal>${rupee(S.wallet?.balance)}</b> · ${rate > 0 ? `Chat ${rupee(rate)}/min` : `Chat from ${rupee(rateRange()[0])}/min`}${Number(S.wallet?.balance) > 0 ? ' · minutes include your balance' : ''}</p>
    <div class="packs" id="pk"></div>
    <div class="fld" id="cw" hidden><label for="ca">Enter amount (₹${c.custom_min} to ₹${Number(c.custom_max).toLocaleString('en-IN')})</label><input id="ca" class="inp" inputmode="numeric" maxlength="5" placeholder="e.g. 300"><p class="err-t" id="ce" hidden></p></div>
    <button class="btn" id="pay"></button>
    <p class="small" style="text-align:center">All amounts include 18% GST. Test mode: no real money moves.</p>`);
  const minRate = rate > 0 ? rate : rateRange()[0];
  const bal0 = Number(S.wallet?.balance) || 0;
  // Minutes the wallet will buy after this top-up: current balance + pack (+ first-recharge bonus).
  const minutes = a => Math.floor((bal0 + a + bonusFor(a, c, elig)) / minRate);
  const draw = () => {
    const minTxt = a => `${rate > 0 ? '' : 'up to '}${minutes(a)} min${bal0 > 0 ? ' total' : ' chat'}`;
    const bonusTxt = a => { const b = bonusFor(a, c, elig); return b ? `<small class="ok">+${rupee(b)} bonus</small><small>${minTxt(a)}</small>` : `<small>${minTxt(a)}</small>`; };
    $('#pk', sh).innerHTML = c.packs.map(p => `<button class="pack${!custom && p === amt ? ' on' : ''}" data-p="${p}">${rupee(p)}${bonusTxt(p)}</button>`).join('') + `<button class="pack${custom ? ' on' : ''}" data-p="custom">Custom<small>₹${c.custom_min}+</small></button>`;
    $('#frb', sh).innerHTML = elig && c.first_recharge_bonus ? `<div class="zm-bonus"><b>First recharge bonus</b><span>Get ${c.first_recharge_bonus.pct}% extra, up to ${rupee(c.first_recharge_bonus.cap)}, on your first recharge.</span></div>` : '';
    $('#cw', sh).hidden = !custom;
    sh.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { if (b.dataset.p === 'custom') { custom = true; draw(); $('#ca', sh).focus(); validate(); } else { custom = false; amt = +b.dataset.p; draw(); } });
    label();
  };
  const validate = () => {
    const raw = $('#ca', sh).value.replace(/\D/g, ''); $('#ca', sh).value = raw;
    const n = +raw, ok = raw && n >= c.custom_min && n <= c.custom_max;
    const er = $('#ce', sh); er.hidden = ok || !raw; er.textContent = `Enter an amount between ₹${c.custom_min} and ₹${Number(c.custom_max).toLocaleString('en-IN')}.`;
    $('#ca', sh).classList.toggle('err', !!raw && !ok);
    amt = ok ? n : 0; label();
  };
  const label = () => {
    const b = $('#pay', sh); const bn = bonusFor(amt, c, elig);
    b.disabled = !amt; b.textContent = amt ? `Add ${rupee(amt)}${bn ? ` · get ${rupee(amt + bn)}` : ''}` : 'Enter an amount';
  };
  $('#ca', sh).oninput = validate;
  $('#pay', sh).onclick = () => { if (!amt) return; closeSheet(); Z.payFlow('recharge', amt, after, { onPaid }); };
  draw();
  cfg().then(x => { if (!sh.isConnected) return; c = { ...x, packs: x.packs || c.packs }; if (!c.packs.includes(amt) && !custom) amt = defaultPack(c.packs, need, S.wallet?.balance); draw(); });
  if (elig === undefined) Z.meX(true).then(m => { if (!sh.isConnected) return; elig = !!m.first_recharge_eligible; draw(); });
};

// ---------- S27 Pay flow + result ----------
const REASON = [[/declin/i, 'Your bank declined the payment.'], [/cancel|closed/i, 'The payment was cancelled before it finished.'], [/insufficient/i, 'Your account did not have enough balance.'], [/timeout|timed out/i, 'The bank took too long to respond.'], [/signature/i, 'We could not verify the payment with the bank.']];
const plainReason = r => { for (const [re, t] of REASON) if (re.test(r || '')) return t; return r ? String(r).replace(/\s*\(test\)\s*/i, '') + '.' : 'The payment did not go through.'; };
const OK_SVG = '<svg class="big-ok" viewBox="0 0 88 88" role="img" aria-label="Payment successful"><circle cx="44" cy="44" r="40" fill="#123A2A" stroke="#7EE2B0" stroke-width="3"/><path d="M28 45l11 11 21-23" fill="none" stroke="#7EE2B0" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BAD_SVG = '<svg class="big-ok" viewBox="0 0 88 88" role="img" aria-label="Payment failed"><circle cx="44" cy="44" r="40" fill="#3A1218" stroke="#FF7A8A" stroke-width="3"/><path d="M30 30l28 28M58 30L30 58" stroke="#FF7A8A" stroke-width="5" stroke-linecap="round"/></svg>';

Z.payFlow = async function payFlow(purpose, amount, after, opts = {}) {
  let order;
  try { order = await api('pay.create', { purpose, amount }); } catch (e) { return toast(errText(e)); }
  if (order.provider === 'razorpay' && window.Razorpay !== undefined) return razorpay(order, after, opts);
  if (order.provider === 'razorpay') { await loadScript('https://checkout.razorpay.com/v1/checkout.js').catch(() => {}); if (window.Razorpay) return razorpay(order, after, opts); }
  const amt = order.amount || amount;
  const label = purpose === 'pass' ? (passOn() ? 'Extend Zo Pass · +30 days' : 'Zo Pass · 30 days') : 'Wallet recharge';
  const sh = openSheet(`<div class="row"><p class="h2 grow">Pay ${rupee(amt)}</p><span class="tag r">TEST MODE</span></div>
    <p class="mut">${esc(label)} · Astro</p>
    <div class="testpay">This is a test checkout. No money is taken. Pick an outcome to see how the app handles it.</div>
    <div class="upi" role="radiogroup" aria-label="Pay with">${['PhonePe', 'Google Pay', 'Paytm', 'Other UPI app'].map(u => `<label><input type="radio" name="upi"><span class="grow">${u}</span></label>`).join('')}</div>
    ${purpose === 'pass' ? `<p class="small">One-time payment for 30 days. Auto-renew is off.${passOn() ? ` Your pass will run till ${esc(fmtD(new Date(new Date(S.wallet.pass_until).getTime() + 30 * 864e5).toISOString()))}.` : ''}</p>` : '<p class="small">Amount includes 18% GST.</p>'}
    <button class="btn" id="ok">Pay ${rupee(amt)} · test success</button>
    <div class="zm-2"><button class="btn2" id="no">Simulate failure</button><button class="btn2" id="pend">Simulate pending</button></div>
    <button class="link" id="cx" style="align-self:center">Cancel</button>`, () => cancel());
  let inCheckout = true;
  const cancel = () => { if (!inCheckout) return; inCheckout = false; api('pay.confirm', { payment_id: order.payment_id, outcome: 'failure', reason: 'Checkout closed' }).catch(() => {}); toast('Payment cancelled. No money taken.'); };
  $('#cx', sh).onclick = () => { closeSheet(); cancel(); };
  const ctx = { sh, purpose, amount: amt, after, payment_id: order.payment_id, onPaid: opts?.onPaid };
  const settle = async (outcome) => {
    inCheckout = false;
    sh.innerHTML = '<div class="boot" style="padding:30px"><div class="spin"></div><p>Confirming payment…</p></div>';
    try {
      const r = await api('pay.confirm', { payment_id: order.payment_id, outcome, reason: outcome === 'failure' ? 'Bank declined (test)' : null });
      await Z.refreshWallet();
      showResult(ctx, r);
    } catch (e) { sh.innerHTML = `<p class="h2">Couldn't confirm payment</p><p class="mut">${esc(errText(e))}</p><button class="btn" id="done">Close</button>`; $('#done', sh).onclick = closeSheet; }
  };
  $('#ok', sh).onclick = () => settle('success');
  $('#no', sh).onclick = () => settle('failure');
  $('#pend', sh).onclick = () => settle('pending');
};

function showResult(ctx, r) {
  const { sh, purpose, amount, after } = ctx;
  if (!sh.isConnected) return;
  const st = r.status;
  if (st === 'paid' || st === 'success') {
    const bonus = Number(r.bonus) || 0, bal = r.balance ?? S.wallet?.balance;
    if (purpose === 'recharge' && S.meX) S.meX.first_recharge_eligible = false;
    if (typeof ctx.onPaid === 'function') { closeSheet(); try { ctx.onPaid({ purpose, amount, bonus, balance: bal, result: r }); } catch (e) { console.error(e); } return; }
    sh.innerHTML = `${OK_SVG}<p class="h2" style="text-align:center">${purpose === 'pass' ? 'Zo Pass active' : rupee(amount) + ' added'}</p>
      <div class="card">${[
        ['Amount paid', rupee(amount)], bonus ? ['First recharge bonus', '<b class="ok">+' + esc(rupee(bonus)) + '</b>'] : null,
        purpose === 'pass' ? ['Valid till', esc(fmtD(r.pass_until || S.wallet?.pass_until))] : null,
        purpose === 'pass' ? ['Pass balance', esc(`${r.pass_minutes ?? S.wallet?.pass_minutes} min · ${r.pass_tarot ?? S.wallet?.pass_tarot} Tarot`)] : null,
        ['Wallet balance', esc(rupee(bal))], ['Transaction ID', esc(r.txn_id || r.provider_payment_id || shortId(ctx.payment_id))],
      ].filter(Boolean).map(([k, v]) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`).join('')}</div>
      <button class="btn" id="done">Continue</button>`;
    $('#done', sh).onclick = () => { closeSheet(); after ? after() : Z.render(); };
  } else if (st === 'pending' || st === 'created' || st === 'processing') {
    pendingView(ctx);
  } else {
    sh.innerHTML = `${BAD_SVG}<p class="h2" style="text-align:center">Payment failed</p><p class="mut" style="text-align:center">${esc(plainReason(r.reason))} No money was taken and nothing was added.</p>
      <button class="btn" id="retry">Try again</button><button class="link" id="done" style="align-self:center">Not now</button>`;
    $('#retry', sh).onclick = () => { closeSheet(); Z.payFlow(purpose, amount, after, { onPaid: ctx.onPaid }); };
    $('#done', sh).onclick = closeSheet;
  }
}

function pendingView(ctx) {
  const { sh } = ctx; const t0 = Date.now(), LIMIT = 60000;
  sh.innerHTML = `<div class="boot" style="padding:20px 0 6px"><div class="spin"></div></div><p class="h2" style="text-align:center">Payment pending</p>
    <p class="mut" style="text-align:center">Waiting for your bank to confirm ${rupee(ctx.amount)}. Please don't pay again.</p><p class="small" style="text-align:center" id="pw">Checking… 60 s</p>
    <button class="link" id="bg" style="align-self:center">Continue in background</button>`;
  let stop = false;
  $('#bg', sh).onclick = () => { stop = true; closeSheet(); toast("We'll notify you when the payment is confirmed."); };
  const poll = async () => {
    if (stop || !sh.isConnected) return;
    const left = Math.max(0, Math.ceil((LIMIT - (Date.now() - t0)) / 1000));
    const pw = $('#pw', sh); if (pw) pw.textContent = `Checking… ${left} s`;
    let s = null;
    try { s = await api('pay.status', { payment_id: ctx.payment_id }); } catch {}
    if (stop || !sh.isConnected) return;
    const st = s?.status;
    if (st === 'paid' || st === 'success' || st === 'failed') { await Z.refreshWallet(); return showResult(ctx, { ...s, status: st === 'success' ? 'paid' : st, balance: s.balance ?? S.wallet?.balance }); }
    if (Date.now() - t0 >= LIMIT) {
      sh.innerHTML = `<p class="h2" style="text-align:center;margin-top:10px">Still processing</p><p class="mut" style="text-align:center">Your bank has not confirmed yet. We'll notify you as soon as it does. If money was taken and the payment fails, it is refunded automatically within 5 to 7 working days.</p><button class="btn" id="done">OK</button>`;
      $('#done', sh).onclick = closeSheet; return;
    }
    setTimeout(poll, 3000);
  };
  setTimeout(poll, 2000);
}

function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
function razorpay(order, after, opts = {}) {
  const rz = new window.Razorpay({
    key: order.key_id, order_id: order.order_id, amount: order.amount * 100, currency: 'INR', name: 'Astro',
    description: order.purpose === 'pass' ? 'Zo Pass · 30 days' : 'Wallet recharge', theme: { color: '#6E22B0' },
    prefill: { contact: S.profile?.phone ? '+91' + S.profile.phone : undefined },
    handler: async (resp) => {
      try {
        const r = await api('pay.confirm', { payment_id: order.payment_id, ...resp }); await Z.refreshWallet();
        const sh = openSheet('<div></div>'); showResult({ sh, purpose: order.purpose, amount: order.amount, after, payment_id: order.payment_id, onPaid: opts?.onPaid }, r);
      } catch (e) { toast(errText(e)); after ? after() : Z.render(); }
    },
    modal: { ondismiss: async () => { await api('pay.confirm', { payment_id: order.payment_id, reason: 'Checkout closed' }).catch(() => {}); toast('Payment cancelled. No money taken.'); } },
  });
  rz.on('payment.failed', async (r) => { await api('pay.confirm', { payment_id: order.payment_id, reason: r.error?.description || 'Payment failed' }).catch(() => {}); });
  rz.open();
}

// ---------- S28 Zo Pass ----------
// What the pass really contains (backend astro_pay_settle: +30 days, +30 chat minutes, +3 Tarot; client: full Kundli tabs).
const PASS_MIN = 30, PASS_TAROT = 3;
Z.routes.pass = async () => {
  await Z.refreshWallet();
  const w = S.wallet || {}, on = passOn(), P = price('pass'), T = price('tarot'), [lo, hi] = rateRange();
  const inr = n => '₹' + Number(n).toLocaleString('en-IN');
  // Single numbers, priced at the highest astrologer rate: what the pass can be worth when used in full.
  const upTo = lo === hi ? '' : 'up to ', chatV = PASS_MIN * hi, tarotV = PASS_TAROT * T, worth = chatV + tarotV, save = Math.max(0, worth - P);
  const rows = [['Chat with astrologers', rateRangeTxt(), `${PASS_MIN} minutes included`], ['Tarot readings', `${rupee(T)} each (first free)`, `${PASS_TAROT} readings included`], ['Kundli', 'Chart, planets, current dasha, dosh check', 'Plus full dasha timeline, dosh effects and remedies'], ['Validity', '-', '30 days'], ['Auto-renew', '-', 'Never']];
  const cta = on ? `Extend · ${rupee(P)} for 30 days` : `Get Zo Pass · ${rupee(P)}`;
  const v = setView(`${topbar('Zo Pass')}<div class="scroll">
    <div class="zp zm-passhero"><div class="grow"><p class="t">ZO PASS</p><p class="small" style="color:#FFE7BF">${PASS_MIN} chat minutes · ${PASS_TAROT} Tarot · full Kundli</p></div><div style="text-align:right"><p class="p">${rupee(P)}</p><span class="small">/30 days</span></div></div>
    ${on ? `<div class="card col zm-active"><div class="row"><span class="tag g">ACTIVE</span><p class="h2 grow" style="font-size:15px">Valid till ${esc(fmtD(w.pass_until))}</p></div><div class="kv"><span>Chat minutes left</span><span>${esc(w.pass_minutes)}</span></div><div class="kv"><span>Tarot readings left</span><span>${esc(w.pass_tarot)}</span></div><p class="small">Extending adds 30 days from ${esc(fmtD(w.pass_until))}, plus ${PASS_MIN} minutes and ${PASS_TAROT} Tarot.</p></div>` : ''}
    <div class="card col zm-save"><p class="small gold">THE MATH</p>
      <div class="kv"><span>${PASS_MIN} min at ${upTo}${esc(rupee(hi))}/min</span><span>${esc(inr(chatV))}</span></div>
      <div class="kv"><span>${PASS_TAROT} Tarot at ${esc(rupee(T))} each</span><span>${esc(inr(tarotV))}</span></div>
      <div class="kv"><span>Full Kundli: dasha timeline, dosh remedies</span><span>Included</span></div>
      <div class="kv zm-savetot"><span>Total from wallet</span><span><s>${esc(inr(worth))}</s></span></div>
      <div class="kv zm-savepay"><span>Zo Pass</span><span>${esc(rupee(P))}</span></div>
      <p class="zm-saveline">Worth ${upTo}${esc(inr(worth))} · save ${esc(inr(save))}</p><p class="small" style="text-align:center">When you use it all · minutes work with every astrologer</p></div>
    <div class="card zm-cmp"><div class="zm-cr zm-ch"><span></span><span>Free</span><span class="gold">Zo Pass</span></div>${rows.map(([k, a, b]) => `<div class="zm-cr"><span>${esc(k)}</span><span>${esc(a)}</span><span>${esc(b)}</span></div>`).join('')}</div>
    <p class="small" style="text-align:center">One-time payment, GST included. No auto-renew, no hidden debits. Test mode: no real money moves.</p></div>
  <div class="zm-passcta"><button class="btn" id="buy">${cta}</button><p class="small" style="text-align:center">${on ? `Till ${esc(fmtD(new Date(new Date(w.pass_until).getTime() + 30 * 864e5).toISOString()))} after extending` : `${PASS_MIN} min + ${PASS_TAROT} Tarot for 30 days · no auto-renew`}</p></div>`);
  $('#buy', v).onclick = () => Z.payFlow('pass', P, () => Z.routes.pass());
};
})();

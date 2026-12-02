// Approximate Vedic (sidereal, Lahiri) chart. Good enough for a demo; swap for Swiss Ephemeris in production.
export const RASHI = ['Mesh','Vrishabh','Mithun','Kark','Simha','Kanya','Tula','Vrishchik','Dhanu','Makar','Kumbh','Meen'];
export const RASHI_EN = ['Aries','Taurus','Gemini','Cancer','Leo','Virgo','Libra','Scorpio','Sagittarius','Capricorn','Aquarius','Pisces'];
const NAK = ['Ashwini','Bharani','Krittika','Rohini','Mrigashira','Ardra','Punarvasu','Pushya','Ashlesha','Magha','Purva Phalguni','Uttara Phalguni','Hasta','Chitra','Swati','Vishakha','Anuradha','Jyeshtha','Mula','Purva Ashadha','Uttara Ashadha','Shravana','Dhanishta','Shatabhisha','Purva Bhadrapada','Uttara Bhadrapada','Revati'];
const DASHA: [string, number][] = [['Ketu',7],['Venus',20],['Sun',6],['Moon',10],['Mars',7],['Rahu',18],['Jupiter',16],['Saturn',19],['Mercury',17]];
export const CITIES: Record<string, [number, number]> = {delhi:[28.61,77.21],'new delhi':[28.61,77.21],mumbai:[19.08,72.88],kolkata:[22.57,88.36],chennai:[13.08,80.27],bengaluru:[12.97,77.59],bangalore:[12.97,77.59],hyderabad:[17.39,78.49],pune:[18.52,73.86],ahmedabad:[23.02,72.57],jaipur:[26.91,75.79],lucknow:[26.85,80.95],kanpur:[26.45,80.33],patna:[25.59,85.14],bhopal:[23.26,77.41],indore:[22.72,75.86],chandigarh:[30.73,76.78],gurugram:[28.46,77.03],gurgaon:[28.46,77.03],noida:[28.54,77.39],surat:[21.17,72.83],nagpur:[21.15,79.09],varanasi:[25.32,82.97],agra:[27.18,78.01],gorakhpur:[26.76,83.37],ranchi:[23.34,85.31],dehradun:[30.32,78.03],guwahati:[26.14,91.74],bhubaneswar:[20.30,85.82],kochi:[9.93,76.27],amritsar:[31.63,74.87],ludhiana:[30.90,75.86],meerut:[28.98,77.71],prayagraj:[25.44,81.85],allahabad:[25.44,81.85],ghaziabad:[28.67,77.45],faridabad:[28.41,77.32],vadodara:[22.31,73.18],rajkot:[22.30,70.80],coimbatore:[11.02,76.96],visakhapatnam:[17.69,83.22],thiruvananthapuram:[8.52,76.94],mysuru:[12.30,76.64],jodhpur:[26.24,73.02],udaipur:[24.59,73.71],raipur:[21.25,81.63],jammu:[32.73,74.86],srinagar:[34.08,74.80],shimla:[31.10,77.17]};
const ord = (n: number) => n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th');
const rad = (d: number) => d * Math.PI / 180, norm = (a: number) => ((a % 360) + 360) % 360;

// Keplerian mean elements (Schlyter), d = days since 2000 Jan 0.0 UT. Returns tropical geocentric ecliptic longitude.
type El = { N: [number, number]; i: [number, number]; w: [number, number]; a: number; e: [number, number]; M: [number, number] };
const EL: Record<string, El> = {
  Me: { N: [48.3313, 3.24587e-5], i: [7.0047, 5.0e-8], w: [29.1241, 1.01444e-5], a: 0.387098, e: [0.205635, 5.59e-10], M: [168.6562, 4.0923344368] },
  Ve: { N: [76.6799, 2.4659e-5], i: [3.3946, 2.75e-8], w: [54.891, 1.38374e-5], a: 0.72333, e: [0.006773, -1.302e-9], M: [48.0052, 1.6021302244] },
  Ma: { N: [49.5574, 2.11081e-5], i: [1.8497, -1.78e-8], w: [286.5016, 2.92961e-5], a: 1.523688, e: [0.093405, 2.516e-9], M: [18.6021, 0.5240207766] },
  Ju: { N: [100.4542, 2.76854e-5], i: [1.303, -1.557e-7], w: [273.8777, 1.64505e-5], a: 5.20256, e: [0.048498, 4.469e-9], M: [19.895, 0.0830853001] },
  Sa: { N: [113.6634, 2.3898e-5], i: [2.4886, -1.081e-7], w: [339.3939, 2.97661e-5], a: 9.55475, e: [0.055546, -9.499e-9], M: [316.967, 0.0334442282] },
};
function kepler(M: number, e: number) {
  let E = M + e * Math.sin(M) * (1 + e * Math.cos(M));
  for (let k = 0; k < 6; k++) E = E - (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  return E;
}
function sunVec(ds: number) {
  const w = rad(282.9404 + 4.70935e-5 * ds), e = 0.016709 - 1.151e-9 * ds, M = rad(norm(356.047 + 0.9856002585 * ds));
  const E = kepler(M, e), xv = Math.cos(E) - e, yv = Math.sqrt(1 - e * e) * Math.sin(E);
  const v = Math.atan2(yv, xv), r = Math.hypot(xv, yv), lon = v + w;
  return { x: r * Math.cos(lon), y: r * Math.sin(lon) };
}
function geoLon(key: string, ds: number) {
  const p = EL[key];
  const N = rad(p.N[0] + p.N[1] * ds), i = rad(p.i[0] + p.i[1] * ds), w = rad(p.w[0] + p.w[1] * ds);
  const e = p.e[0] + p.e[1] * ds, M = rad(norm(p.M[0] + p.M[1] * ds));
  const E = kepler(M, e), xv = p.a * (Math.cos(E) - e), yv = p.a * Math.sqrt(1 - e * e) * Math.sin(E);
  const v = Math.atan2(yv, xv), r = Math.hypot(xv, yv), u = v + w;
  const xh = r * (Math.cos(N) * Math.cos(u) - Math.sin(N) * Math.sin(u) * Math.cos(i));
  const yh = r * (Math.sin(N) * Math.cos(u) + Math.cos(N) * Math.sin(u) * Math.cos(i));
  const s = sunVec(ds);
  return norm(Math.atan2(yh + s.y, xh + s.x) * 180 / Math.PI);
}
const ayanamsa = (yearFrac: number) => 23.853 + (yearFrac - 2000) * 0.013969;
// Sidereal longitude of a planet at a UTC timestamp (ms).
export function siderealAt(key: string, ms: number) {
  const d = (ms - Date.UTC(2000, 0, 1, 12)) / 864e5;
  return norm(geoLon(key, d + 1.5) - ayanamsa(2000 + d / 365.25));
}

export const PLANET_NAMES: Record<string, string> = { Su: 'Sun', Mo: 'Moon', Ma: 'Mars', Me: 'Mercury', Ju: 'Jupiter', Ve: 'Venus', Sa: 'Saturn', Ra: 'Rahu', Ke: 'Ketu' };
const ORDER = ['Su', 'Mo', 'Ma', 'Me', 'Ju', 'Ve', 'Sa', 'Ra', 'Ke'];

export function computeChart(dob: string, tob: string | null, place: string, nowMs = Date.now()) {
  const [Y, M, D] = dob.split('-').map(Number);
  const [h, mi] = (tob || '12:00').split(':').map(Number);
  const ut = Date.UTC(Y, M - 1, D, h, mi) - 5.5 * 3600e3;
  const d = (ut - Date.UTC(2000, 0, 1, 12)) / 864e5;
  const g = rad(357.529 + 0.98560028 * d), q = 280.459 + 0.98564736 * d;
  const sunT = norm(q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g));
  const L = 218.316 + 13.176396 * d, Mm = rad(134.963 + 13.064993 * d);
  const Dm = rad(2 * (L - q));
  const moonT = norm(L + 6.289 * Math.sin(Mm) + 1.274 * Math.sin(Dm - Mm) + 0.658 * Math.sin(Dm));
  const ay = 23.853 + (Y - 2000) * 0.013969;
  const key = (place || '').toLowerCase().split(',')[0].trim();
  const [lat, lon] = CITIES[key] || [28.61, 77.21];
  const gmst = norm(280.46061837 + 360.98564736629 * d);
  const ramc = rad(norm(gmst + lon)), eps = rad(23.4393);
  const ascT = norm(Math.atan2(Math.cos(ramc), -(Math.sin(ramc) * Math.cos(eps) + Math.tan(rad(lat)) * Math.sin(eps))) * 180 / Math.PI);
  const node = norm(125.0445 - 0.0529538 * d);
  const sid = (x: number) => norm(x - ay);
  const pl: Record<string, number> = { Su: sid(sunT), Mo: sid(moonT), Ra: sid(node), Ke: sid(node + 180) };
  const retro: Record<string, boolean> = { Su: false, Mo: false, Ra: true, Ke: true };
  for (const k of Object.keys(EL)) {
    pl[k] = sid(geoLon(k, d + 1.5));
    const delta = ((geoLon(k, d + 2.5) - geoLon(k, d + 1.5) + 540) % 360) - 180;
    retro[k] = delta < 0;
  }
  const lag = sid(ascT);
  const lagS = Math.floor(lag / 30), moonS = Math.floor(pl.Mo / 30), sunS = Math.floor(pl.Su / 30);
  const span = 360 / 27, nk = Math.floor(pl.Mo / span), frac = (pl.Mo % span) / span;
  let i = nk % 9; let t = ut + DASHA[i][1] * (1 - frac) * 365.25 * 864e5;
  const seq = [{ lord: DASHA[i][0], from: ut, to: t }];
  for (let k = 1; k < 9; k++) { i = (i + 1) % 9; const yrs = DASHA[i][1]; seq.push({ lord: DASHA[i][0], from: t, to: t + yrs * 365.25 * 864e5 }); t += yrs * 365.25 * 864e5; }
  const cur = seq.find(s => s.from <= nowMs && s.to > nowMs) || seq[seq.length - 1];
  const houseOf = (v: number) => ((Math.floor(v / 30) - lagS + 12) % 12) + 1;
  const houses: Record<number, string[]> = {};
  for (const k of ORDER) { const hse = houseOf(pl[k]); (houses[hse] = houses[hse] || []).push(k); }
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const planets = ORDER.map(k => {
    const sign = Math.floor(pl[k] / 30);
    return { key: k, name: PLANET_NAMES[k], sign, sign_name: RASHI[sign], sign_en: RASHI_EN[sign], house: houseOf(pl[k]), deg: Math.min(29.9, r1(pl[k] % 30)), retro: retro[k] };
  });

  // ---- Dosh checks (simplified classical rules) ----
  const marsH = houseOf(pl.Ma), marsFromMoon = ((Math.floor(pl.Ma / 30) - moonS + 12) % 12) + 1;
  const MANGAL_H = [1, 2, 4, 7, 8, 12];
  const mangalPresent = MANGAL_H.includes(marsH);
  const mangal = {
    present: mangalPresent,
    from_moon: MANGAL_H.includes(marsFromMoon),
    note: mangalPresent
      ? `Mangal aapke ${ord(marsH)} house mein hai, isliye Mangal dosh maana jaata hai. Yeh aam hai (lagbhag 40% kundliyon mein) aur 28 saal ke baad iska asar kaafi kam ho jaata hai. Koi mehenga upay zaroori nahi.`
      : `Mangal ${ord(marsH)} house mein hai, jo Mangal dosh ke gharon (1, 2, 4, 7, 8, 12) mein nahi aata. Aapki kundli mein Mangal dosh nahi hai.`,
  };
  const seven = ['Su', 'Mo', 'Ma', 'Me', 'Ju', 'Ve', 'Sa'].map(k => norm(pl[k] - pl.Ra));
  const ksPresent = seven.every(x => x < 180) || seven.every(x => x > 180);
  const kaal_sarp = {
    present: ksPresent,
    note: ksPresent
      ? 'Saare grah Rahu aur Ketu ke beech ek taraf hain, isliye Kaal Sarp yog banta hai. Iska matlab mehnat ka phal thoda der se milna hai, rukna nahi. Shivji ka dhyan aur "Om Namah Shivaya" jaap kaafi hai.'
      : 'Grah Rahu-Ketu ke dono taraf faile hue hain, isliye Kaal Sarp dosh nahi hai.',
  };
  const satNow = Math.floor(siderealAt('Sa', nowMs) / 30), rel = (satNow - moonS + 12) % 12;
  const phase = rel === 11 ? 1 : rel === 0 ? 2 : rel === 1 ? 3 : null;
  const sade_sati = {
    present: phase !== null,
    phase,
    saturn_sign: RASHI[satNow],
    note: phase === 1 ? `Shani abhi ${RASHI[satNow]} mein hai, aapki ${RASHI[moonS]} rashi se 12th. Sade sati ka pehla charan chal raha hai: kharch aur bhaag-daud badh sakti hai, dhairya rakhiye.`
      : phase === 2 ? `Shani abhi aapki ${RASHI[moonS]} rashi par hi hai. Sade sati ka beech ka (peak) charan hai: mehnat zyada, par seekh bhi sabse badi. Shanivaar ko daan aur "Om Sham Shanicharaya Namah" jaap kijiye.`
      : phase === 3 ? `Shani abhi ${RASHI[satNow]} mein hai, aapki rashi se 2nd. Sade sati ka aakhri charan hai: mushkilein dheere dheere kam ho rahi hain.`
      : `Shani abhi ${RASHI[satNow]} mein hai, aapki ${RASHI[moonS]} rashi se door. Abhi sade sati nahi chal rahi.`,
  };

  const iso = (x: number) => new Date(x).toISOString().slice(0, 10);
  return {
    lagS, moonS, sunS, lagna: RASHI[lagS], rashi: RASHI[moonS], sun: RASHI[sunS], rashi_en: RASHI_EN[moonS],
    lagna_deg: r1(lag % 30), nak: NAK[nk], pada: Math.floor(frac * 4) + 1, houses, planets,
    dosh: { mangal, kaal_sarp, sade_sati },
    dasha: seq.map(s => ({ lord: s.lord, from: iso(s.from), to: iso(s.to) })), cur: cur.lord, curTo: iso(cur.to),
    lat, lon, approxPlace: !CITIES[key], tobKnown: !!tob, v: 2,
  };
}

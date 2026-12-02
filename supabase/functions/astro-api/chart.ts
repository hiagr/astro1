// Approximate Vedic (sidereal, Lahiri) chart. Good enough for a demo; swap for Swiss Ephemeris in production.
export const RASHI = ['Mesh','Vrishabh','Mithun','Kark','Simha','Kanya','Tula','Vrishchik','Dhanu','Makar','Kumbh','Meen'];
export const RASHI_EN = ['Aries','Taurus','Gemini','Cancer','Leo','Virgo','Libra','Scorpio','Sagittarius','Capricorn','Aquarius','Pisces'];
const NAK = ['Ashwini','Bharani','Krittika','Rohini','Mrigashira','Ardra','Punarvasu','Pushya','Ashlesha','Magha','Purva Phalguni','Uttara Phalguni','Hasta','Chitra','Swati','Vishakha','Anuradha','Jyeshtha','Mula','Purva Ashadha','Uttara Ashadha','Shravana','Dhanishta','Shatabhisha','Purva Bhadrapada','Uttara Bhadrapada','Revati'];
const DASHA: [string, number][] = [['Ketu',7],['Venus',20],['Sun',6],['Moon',10],['Mars',7],['Rahu',18],['Jupiter',16],['Saturn',19],['Mercury',17]];
export const CITIES: Record<string, [number, number]> = {delhi:[28.61,77.21],'new delhi':[28.61,77.21],mumbai:[19.08,72.88],kolkata:[22.57,88.36],chennai:[13.08,80.27],bengaluru:[12.97,77.59],bangalore:[12.97,77.59],hyderabad:[17.39,78.49],pune:[18.52,73.86],ahmedabad:[23.02,72.57],jaipur:[26.91,75.79],lucknow:[26.85,80.95],kanpur:[26.45,80.33],patna:[25.59,85.14],bhopal:[23.26,77.41],indore:[22.72,75.86],chandigarh:[30.73,76.78],gurugram:[28.46,77.03],gurgaon:[28.46,77.03],noida:[28.54,77.39],surat:[21.17,72.83],nagpur:[21.15,79.09],varanasi:[25.32,82.97],agra:[27.18,78.01],gorakhpur:[26.76,83.37],ranchi:[23.34,85.31],dehradun:[30.32,78.03],guwahati:[26.14,91.74],bhubaneswar:[20.30,85.82],kochi:[9.93,76.27],amritsar:[31.63,74.87],ludhiana:[30.90,75.86],meerut:[28.98,77.71],prayagraj:[25.44,81.85],allahabad:[25.44,81.85],ghaziabad:[28.67,77.45],faridabad:[28.41,77.32],vadodara:[22.31,73.18],rajkot:[22.30,70.80],coimbatore:[11.02,76.96],visakhapatnam:[17.69,83.22],thiruvananthapuram:[8.52,76.94],mysuru:[12.30,76.64],jodhpur:[26.24,73.02],udaipur:[24.59,73.71],raipur:[21.25,81.63],jammu:[32.73,74.86],srinagar:[34.08,74.80],shimla:[31.10,77.17]};
const rad = (d: number) => d * Math.PI / 180, norm = (a: number) => ((a % 360) + 360) % 360;

export function computeChart(dob: string, tob: string | null, place: string) {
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
  const lag = sid(ascT);
  const lagS = Math.floor(lag / 30), moonS = Math.floor(pl.Mo / 30), sunS = Math.floor(pl.Su / 30);
  const span = 360 / 27, nk = Math.floor(pl.Mo / span), frac = (pl.Mo % span) / span;
  let i = nk % 9; let t = ut + DASHA[i][1] * (1 - frac) * 365.25 * 864e5;
  const seq = [{ lord: DASHA[i][0], from: ut, to: t }];
  for (let k = 1; k < 9; k++) { i = (i + 1) % 9; const yrs = DASHA[i][1]; seq.push({ lord: DASHA[i][0], from: t, to: t + yrs * 365.25 * 864e5 }); t += yrs * 365.25 * 864e5; }
  const now = Date.now(); const cur = seq.find(s => s.from <= now && s.to > now) || seq[seq.length - 1];
  const houses: Record<number, string[]> = {};
  for (const [k, v] of Object.entries(pl)) { const hse = ((Math.floor(v / 30) - lagS + 12) % 12) + 1; (houses[hse] = houses[hse] || []).push(k); }
  const iso = (x: number) => new Date(x).toISOString().slice(0, 10);
  return {
    lagS, moonS, sunS, lagna: RASHI[lagS], rashi: RASHI[moonS], sun: RASHI[sunS], rashi_en: RASHI_EN[moonS],
    nak: NAK[nk], pada: Math.floor(frac * 4) + 1, houses,
    dasha: seq.map(s => ({ lord: s.lord, from: iso(s.from), to: iso(s.to) })), cur: cur.lord, curTo: iso(cur.to),
    lat, lon, approxPlace: !CITIES[key], tobKnown: !!tob,
  };
}

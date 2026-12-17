// 17.12.2026 – krótkie interwały, cel: wysoka skuteczność (prośba Pawła: „idealny trader”, bez patrzenia na aplikację).
// Świece 1h, ostatnie 365 dni, top coiny z Binance. Wejście po zamknięciu świecy sygnału, bez zaglądania w przyszłość.
// Koszty liczone w dwóch wariantach: 0,30% za całą transakcję (zlecenia rynkowe + poślizg) i 0,10% (zlecenia z limitem).
const X = require('../app/exchanges.js');
const N = +(process.env.N_COINS || 40), H = 36e5, DAYS = 365;

const ema = (a, n) => { const k = 2 / (n + 1), o = []; let e = a[0]; for (let i = 0; i < a.length; i++) { e = i ? a[i] * k + e * (1 - k) : a[i]; o.push(e); } return o; };
const smaA = (a, n) => { const o = []; let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; o.push(i >= n - 1 ? s / n : null); } return o; };
function rsi(c, n) { const o = new Array(c.length).fill(null); let g = 0, l = 0; for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0); if (i <= n) { g += up / n; l += dn / n; if (i === n) o[i] = l ? 100 - 100 / (1 + g / l) : 100; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; o[i] = l ? 100 - 100 / (1 + g / l) : 100; } } return o; }
function atrA(k, n) { const o = new Array(k.c.length).fill(null); let a = null; for (let i = 1; i < k.c.length; i++) { const tr = Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - k.c[i - 1]), Math.abs(k.l[i] - k.c[i - 1])); a = a === null ? tr : (a * (n - 1) + tr) / n; if (i >= n) o[i] = a; } return o; }
function sdA(c, n, m) { const o = []; for (let i = 0; i < c.length; i++) { if (i < n - 1) { o.push(null); continue; } let s = 0; for (let j = i - n + 1; j <= i; j++) s += (c[j] - m[i]) ** 2; o.push(Math.sqrt(s / n)); } return o; }
function to4h(k) { const o = { t: [], o: [], h: [], l: [], c: [], v: [] }; for (let i = 0; i < k.t.length; i++) { if (new Date(k.t[i]).getUTCHours() % 4 !== 0) continue; const j = i + 3; if (j >= k.t.length) break; o.t.push(k.t[i]); o.o.push(k.o[i]); o.h.push(Math.max(...k.h.slice(i, j + 1))); o.l.push(Math.min(...k.l.slice(i, j + 1))); o.c.push(k.c[j]); o.v.push(k.v.slice(i, j + 1).reduce((a, b) => a + b, 0)); } return o; }

function prep(k) {
  const c = k.c; return { k, e200: ema(c, 200), eTr: ema(c, 1200), s5: smaA(c, 5), s20: smaA(c, 20), r2: rsi(c, 2), r14: rsi(c, 14), atr: atrA(k, 14), sd20: null };
}

// jedna pozycja na coin naraz; zwraca listę transakcji { t, side, ret (ułamek, brutto), unitPct (odległość „1R” w ułamku ceny) }
function run(P, from, strat) {
  const { k } = P, out = []; if (!P.sd20) P.sd20 = sdA(k.c, 20, P.s20);
  const f = k.t.findIndex(t => t >= from); if (f < 0) return out; let i = Math.max(P.warm || 1250, f);
  for (; i < k.c.length - 1; i++) {
    const sig = strat.entry(P, i); if (!sig) continue;
    const L = sig.side === 'LONG', e = k.c[i], unit = sig.unit; let stop = sig.stop ?? null, exit = null, j = i + 1;
    for (; j < k.c.length; j++) {
      if (stop !== null && (L ? k.l[j] <= stop : k.h[j] >= stop)) { exit = L ? Math.min(k.o[j], stop) : Math.max(k.o[j], stop); break; }
      if (sig.target !== undefined && (L ? k.h[j] >= sig.target : k.l[j] <= sig.target)) { exit = L ? Math.max(k.o[j], sig.target) : Math.min(k.o[j], sig.target); break; }
      if (strat.exit(P, j, sig, i)) { exit = k.c[j]; break; }
      if (j - i >= strat.maxBars) { exit = k.c[j]; break; }
    }
    if (exit === null) break;
    out.push({ t: k.t[i], side: sig.side, ret: (L ? exit - e : e - exit) / e, unitPct: unit / e, bars: j - i });
    i = j; // następny sygnał dopiero po wyjściu
  }
  return out;
}

function erA(c, n) { const o = new Array(c.length).fill(null); for (let i = n; i < c.length; i++) { let s = 0; for (let j = i - n + 1; j <= i; j++) s += Math.abs(c[j] - c[j - 1]); o[i] = s ? Math.abs(c[i] - c[i - n]) / s : 0; } return o; }
const SIDE = (P, i) => { if (!P.er) P.er = erA(P.k.c, P.erN || 480); return P.er[i] !== null && P.er[i] < (P.erMax || 0.1); };
const rng = (P, i, n) => [Math.min(...P.k.l.slice(i - n, i)), Math.max(...P.k.h.slice(i - n, i))];
const SIDE_STRATS = [
  { name: 'B1 rynek boczny: RSI(2) w obie strony (<10 LONG, >90 SHORT), wyjście za SMA5, stop 3 ATR, maks. 24 godz.', maxBars: 24,
    entry: (P, i) => { const a = P.atr[i]; if (!a || !SIDE(P, i)) return null; if (P.r2[i] < 10) return { side: 'LONG', unit: 3 * a, stop: P.k.c[i] - 3 * a }; if (P.r2[i] > 90) return { side: 'SHORT', unit: 3 * a, stop: P.k.c[i] + 3 * a }; return null; },
    exit: (P, j, s) => s.side === 'LONG' ? P.k.c[j] > P.s5[j] : P.k.c[j] < P.s5[j] },
  { name: 'B2 rynek boczny: Bollinger 2,5σ w obie strony, wyjście na środku, stop 2 ATR, maks. 48 godz.', maxBars: 48,
    entry: (P, i) => { const a = P.atr[i], m = P.s20[i], d = P.sd20[i]; if (!a || !d || !SIDE(P, i)) return null; if (P.k.c[i] < m - 2.5 * d) return { side: 'LONG', unit: 2 * a, stop: P.k.c[i] - 2 * a }; if (P.k.c[i] > m + 2.5 * d) return { side: 'SHORT', unit: 2 * a, stop: P.k.c[i] + 2 * a }; return null; },
    exit: (P, j, s) => s.side === 'LONG' ? P.k.c[j] >= P.s20[j] : P.k.c[j] <= P.s20[j] },
  { name: 'B3 rynek boczny: granie od krawędzi zakresu (dolne 10% → LONG, górne 10% → SHORT), cel środek zakresu, stop 0,5 ATR za krawędzią, maks. 72 godz.', maxBars: 72,
    entry: (P, i) => { const a = P.atr[i]; if (!a || !SIDE(P, i)) return null; const [lo, hi] = rng(P, i, P.rangeN || 240), w = hi - lo, c = P.k.c[i]; if (w <= 0) return null;
      if (c < lo + 0.1 * w && c > lo) { const st = lo - 0.5 * a; return { side: 'LONG', unit: c - st, stop: st, target: lo + 0.5 * w }; }
      if (c > hi - 0.1 * w && c < hi) { const st = hi + 0.5 * a; return { side: 'SHORT', unit: st - c, stop: st, target: lo + 0.5 * w }; } return null; },
    exit: () => false },
];
const TR = (P, i) => P.k.c[i] > P.eTr[i] ? 1 : P.k.c[i] < P.eTr[i] ? -1 : 0; // trend ~50 dni (EMA 1200 godz.)
const STRATS = [
  { name: 'S1 RSI(2) – kupno spadku w trendzie wzrostowym, sprzedaż wzrostu w spadkowym; wyjście nad/pod SMA5, stop 3 ATR, maks. 24 godz.', maxBars: 24,
    entry: (P, i) => { const t = TR(P, i), a = P.atr[i]; if (!a) return null; if (t > 0 && P.r2[i] < 10) return { side: 'LONG', unit: 3 * a, stop: P.k.c[i] - 3 * a }; if (t < 0 && P.r2[i] > 90) return { side: 'SHORT', unit: 3 * a, stop: P.k.c[i] + 3 * a }; return null; },
    exit: (P, j, s) => s.side === 'LONG' ? P.k.c[j] > P.s5[j] : P.k.c[j] < P.s5[j] },
  { name: 'S1L tylko LONG (to samo)', maxBars: 24, longOnly: true,
    entry: (P, i) => { const a = P.atr[i]; if (!a || TR(P, i) <= 0 || P.r2[i] >= 10) return null; return { side: 'LONG', unit: 3 * a, stop: P.k.c[i] - 3 * a }; },
    exit: (P, j) => P.k.c[j] > P.s5[j] },
  { name: 'S1x RSI(2) bez stopu (tylko wyjście nad SMA5 lub po 24 godz.)', maxBars: 24,
    entry: (P, i) => { const t = TR(P, i), a = P.atr[i]; if (!a) return null; if (t > 0 && P.r2[i] < 10) return { side: 'LONG', unit: 3 * a }; if (t < 0 && P.r2[i] > 90) return { side: 'SHORT', unit: 3 * a }; return null; },
    exit: (P, j, s) => s.side === 'LONG' ? P.k.c[j] > P.s5[j] : P.k.c[j] < P.s5[j] },
  { name: 'S2 Bollinger 2,5σ z trendem – wyjście na środkowej linii, stop 2 ATR, maks. 48 godz.', maxBars: 48,
    entry: (P, i) => { const t = TR(P, i), a = P.atr[i], m = P.s20[i], d = P.sd20[i]; if (!a || !d) return null; if (t > 0 && P.k.c[i] < m - 2.5 * d) return { side: 'LONG', unit: 2 * a, stop: P.k.c[i] - 2 * a }; if (t < 0 && P.k.c[i] > m + 2.5 * d) return { side: 'SHORT', unit: 2 * a, stop: P.k.c[i] + 2 * a }; return null; },
    exit: (P, j, s) => s.side === 'LONG' ? P.k.c[j] >= P.s20[j] : P.k.c[j] <= P.s20[j] },
  { name: 'S3 fałszywe wybicie (zebranie płynności): knot pod dołkiem 24 godz. i zamknięcie z powrotem nad nim, w trendzie; stop pod knotem, cel 1,5R, maks. 24 godz.', maxBars: 24,
    entry: (P, i) => { const k = P.k, t = TR(P, i), a = P.atr[i]; if (!a) return null; const lo = Math.min(...k.l.slice(i - 24, i)), hi = Math.max(...k.h.slice(i - 24, i));
      if (t > 0 && k.l[i] < lo && k.c[i] > lo) { const u = Math.max(k.c[i] - k.l[i], 0.5 * a); return { side: 'LONG', unit: u, stop: k.c[i] - u, target: k.c[i] + 1.5 * u }; }
      if (t < 0 && k.h[i] > hi && k.c[i] < hi) { const u = Math.max(k.h[i] - k.c[i], 0.5 * a); return { side: 'SHORT', unit: u, stop: k.c[i] + u, target: k.c[i] - 1.5 * u }; } return null; },
    exit: () => false },
  { name: 'S4 cofnięcie do EMA200 (1h) w silnym trendzie: dotknięcie i zamknięcie z powrotem, stop 1,5 ATR za EMA, cel 2R', maxBars: 48,
    entry: (P, i) => { const k = P.k, t = TR(P, i), a = P.atr[i], e = P.e200[i]; if (!a) return null;
      if (t > 0 && P.e200[i] > P.eTr[i] && k.l[i] <= e && k.c[i] > e) { const u = k.c[i] - (e - 1.5 * a); return { side: 'LONG', unit: u, stop: k.c[i] - u, target: k.c[i] + 2 * u }; }
      if (t < 0 && P.e200[i] < P.eTr[i] && k.h[i] >= e && k.c[i] < e) { const u = (e + 1.5 * a) - k.c[i]; return { side: 'SHORT', unit: u, stop: k.c[i] + u, target: k.c[i] - 2 * u }; } return null; },
    exit: () => false },
];

function stats(tr, cost) {
  const n = tr.length; if (!n) return null;
  const net = tr.map(x => x.ret - cost), R = tr.map((x, q) => net[q] / x.unitPct);
  const win = net.filter(x => x > 0).length / n, gp = net.filter(x => x > 0).reduce((a, b) => a + b, 0), gl = -net.filter(x => x < 0).reduce((a, b) => a + b, 0);
  const avgW = gp / Math.max(1, net.filter(x => x > 0).length), avgL = gl / Math.max(1, net.filter(x => x < 0).length);
  return { n, win, avgPct: net.reduce((a, b) => a + b, 0) / n, avgR: R.reduce((a, b) => a + b, 0) / n, pf: gl ? gp / gl : 99, avgW, avgL };
}
// portfel: ryzyko 0,5% konta na transakcję (wg odległości 1R), maks. 5 pozycji naraz
function equity(tr, cost) {
  const ev = [...tr].sort((a, b) => a.t - b.t); let eq = 1000, peak = 1000, dd = 0; const open = [];
  for (const x of ev) { while (open.length && open[0] <= x.t) open.shift(); if (open.length >= 5) continue; open.push(x.t + x.bars * H); open.sort((a, b) => a - b);
    eq += eq * 0.005 * ((x.ret - cost) / x.unitPct); peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); }
  return { eq, dd };
}
const p = x => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`;

async function main() {
  const tk = (await X.binanceTickers()).filter(t => t.qv >= 5e6).sort((a, b) => b.qv - a.qv).slice(0, N);
  const coins = [];
  for (const t of tk) { try { const k = await X.binanceKlines(t.sym, '1h', (DAYS + 60) * 24); if (k.c.length > 2000) coins.push({ sym: t.sym, P: prep(k), P4: null, k }); } catch (e) { } }
  const last = Math.max(...coins.map(c => c.k.t[c.k.t.length - 1])), from = last - DAYS * 24 * H, mid = from + DAYS * 12 * H;
  console.log(`Coinów: ${coins.length} · świece 1h · ostatnie ${DAYS} dni (do ${new Date(last).toISOString().slice(0, 10)})`);
  console.log('Koszt A = 0,30% na całą transakcję (rynkowe + poślizg), koszt B = 0,10% (zlecenia z limitem). R = odległość stopu.\n');
  const ONLY = process.env.ONLY;
  if (ONLY === 'side') {
    // ile czasu rynek jest „boczny”
    let sideH = 0, allH = 0; for (const c of coins) { const f = c.k.t.findIndex(t => t >= from); for (let i = Math.max(f, 1250); i < c.k.c.length; i++) { allH++; if (SIDE(c.P, i)) sideH++; } }
    console.log(`Rynek boczny (wydajność ruchu z 20 dni < 0,10): ${(sideH / allH * 100).toFixed(0)}% czasu\n`);
  }
  const variants = ONLY === 'side' ? [...SIDE_STRATS.map(s => ({ ...s, tf: '1h' })), ...SIDE_STRATS.map(s => ({ ...s, tf: '4h', name: s.name + ' – na świecach 4h', maxBars: Math.ceil(s.maxBars / 4) + 6 }))] : [...STRATS.map(s => ({ ...s, tf: '1h' })), { ...STRATS[0], tf: '4h', name: 'S1 na świecach 4h (trend: EMA 300 świec 4h)', maxBars: 12 }, { ...STRATS[3], tf: '4h', name: 'S2 na świecach 4h', maxBars: 18 }];
  for (const s of variants) {
    let tr = [];
    for (const c of coins) { let P = c.P; if (s.tf === '4h') { if (!c.P4) { const k4 = to4h(c.k); c.P4 = { k: k4, e200: ema(k4.c, 50), eTr: ema(k4.c, 300), s5: smaA(k4.c, 5), s20: smaA(k4.c, 20), r2: rsi(k4.c, 2), atr: atrA(k4, 14), warm: 310, erN: 120, rangeN: 60 }; } P = c.P4; }
      const save = P.k.t.length; void save; tr = tr.concat(run(P, from, s).map(x => ({ ...x, sym: c.sym }))); }
    if (s.tf === '4h') tr = tr.map(x => ({ ...x, bars: x.bars * 4 }));
    const A = stats(tr, 0.003), B = stats(tr, 0.001), h1 = stats(tr.filter(x => x.t < mid), 0.003), h2 = stats(tr.filter(x => x.t >= mid), 0.003);
    const L = stats(tr.filter(x => x.side === 'LONG'), 0.003), S = stats(tr.filter(x => x.side === 'SHORT'), 0.003), eA = equity(tr, 0.003), eB = equity(tr, 0.001);
    if (!A) { console.log(s.name + ': brak transakcji\n'); continue; }
    console.log(`${s.name}\n   transakcji ${A.n} (${(A.n / DAYS).toFixed(1)} dziennie na ${coins.length} coinach) · skuteczność ${(A.win * 100).toFixed(0)}% (przy koszcie B ${(B.win * 100).toFixed(0)}%) · śr. zysk ${p(A.avgW)} / śr. strata −${(A.avgL * 100).toFixed(2)}%`
      + `\n   koszt A: śr. ${p(A.avgPct)} = ${A.avgR.toFixed(2)}R, PF ${A.pf.toFixed(2)} (1. połowa ${h1 ? h1.avgR.toFixed(2) : '–'}R, 2. połowa ${h2 ? h2.avgR.toFixed(2) : '–'}R; LONG ${L ? L.avgR.toFixed(2) + 'R/' + L.n : '–'}, SHORT ${S ? S.avgR.toFixed(2) + 'R/' + S.n : '–'}) · konto 1000 $ → ${eA.eq.toFixed(0)} $, spadek maks. ${(eA.dd * 100).toFixed(0)}%`
      + `\n   koszt B: śr. ${p(B.avgPct)} = ${B.avgR.toFixed(2)}R, PF ${B.pf.toFixed(2)} · konto 1000 $ → ${eB.eq.toFixed(0)} $, spadek maks. ${(eB.dd * 100).toFixed(0)}%\n`);
  }
}
main().catch(e => { console.error(e); process.exit(1); });

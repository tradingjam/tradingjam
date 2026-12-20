// Backtest „TOP 10”: jak skuteczne byłyby scenariusze wybierane do TOP 10 w przeszłości,
// przy różnych modelach i zasadach wyboru. Wszystko liczone walk-forward (model zna tylko przeszłość).
// Tryb 2:1 (cel 2×ATR, stop 1×ATR). Wynik: trafione cele, średni wynik w R na scenariusz.
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const E = require('../app/engine.js');
const X = require('../app/exchanges.js');
const I = E._internal;

const IV = process.env.IV || '1h';
const STEP = { '1h': 36e5, '4h': 4 * 36e5, '7d': 4 * 36e5, '7dd': 864e5, '3dd': 864e5, '4dd': 864e5, '5dd': 864e5, '6dd': 864e5, '8dd': 864e5, '10dd': 864e5, '1d4': 4 * 36e5, '2d4': 4 * 36e5, '1d': 864e5, '30d': 864e5 }[IV];
const BARS = E.CFG[IV].bars || IV;           // 30 dni liczone ze świec dziennych
const SCALE = E.CFG[IV].scale || 1;
const MIN_BARS = BARS === '1d' ? 500 : 900;
const N_BINANCE = +(process.env.N_BINANCE || 70), N_BINGX = +(process.env.N_BINGX || 50);
const MODE = process.env.MODE || 'big';
const LEVS = { big: [2, 1], equal: [2, 2], equal15: [1.5, 1.5], safe: [1, 2] };
const AUTO = MODE === 'auto';
const EXITS = MODE === 'exits';
const REV = MODE === 'reversal';
const TREND = MODE === 'trend';
const PUMP = MODE === 'pumpfade';
const PULL = MODE === 'pullback' || MODE === 'pullbacklimit';
const FH = MODE === 'fh';               // fh: konta F (kopia aplikacji, cel 2:1) i H (to samo + ciągnięcie zysku) – portfel, ROI miesięczne
const EACCT = MODE === 'eacct';           // eacct: symulacja całego konta E (24 godz. najlepszy układ + trend dzienny), tylko IV=1h          // pullback: short na odbiciu do EMA20 w trendzie spadkowym przy słabnącym wolumenie (long lustrzanie)          // pumpfade: short na coinach po dużym wystrzale, które już spadają od szczytu            // trend: wybicie z kanału + ciągnięty stop (bez stałego celu)          // reversal: reguła „odwrócenie trendu” (bez modelu), jak planowane konto F          // exits: porównanie sposobów zamykania pozycji (cel / stop na wejście / ciągnięcie zysku)            // auto: model sam wybiera układ (2:1, 1:1, 1:2) dla każdego scenariusza
const LEV = LEVS[AUTO || EXITS || REV || TREND || PUMP || PULL || EACCT || FH ? 'big' : MODE]; // [cel, stop] w ATR
// model jak w aplikacji dla danego horyzontu
const PROD = { '1h': 'mtfbtc', '4h': 'btc', '7d': 'btc', '7dd': 'btc', '3dd': 'btc', '4dd': 'btc', '5dd': 'btc', '6dd': 'btc', '8dd': 'btc', '10dd': 'btc', '1d4': 'btc', '2d4': 'btc', '1d': 'btc', '30d': 'base' }[IV];
const RW = LEV[0] / LEV[1];                 // ile R daje trafiony cel
const VALID_N = +(process.env.VALID_N || 1000), REFIT = 200, BE = LEV[1] / (LEV[0] + LEV[1]);

// ---------- Wątek: dane i predykcje per coin ----------

// ---- Wykrywanie klasycznych formacji na świecach do chwili i0 (włącznie, świeca zamknięta) ----
// Zwraca: top = 'dt'|'tt'|'hs' + '-f' (formuje się: cena między szyją a szczytem) lub '-b' (świeże wybicie szyi w dół, ≤ 6 świec), bot = lustrzanie, eng = 1 (objęcie hossy) / -1 (bessy) / 0
function patternsAt(k, i0, atr) {
  const W = 3, L = 72, a0 = Math.max(W, i0 - L), ph = [], pl = [];
  for (let i = a0 + W; i <= i0 - W; i++) { let mx = true, mn = true; for (let j = i - W; j <= i + W; j++) { if (k.h[j] > k.h[i]) mx = false; if (k.l[j] < k.l[i]) mn = false; } if (mx) ph.push(i); if (mn) pl.push(i); }
  const tol = 0.6 * atr, c = k.c[i0];
  const status = (isTop, lvl, neck, last) => {
    if (i0 - last > 30) return null;
    if (isTop) { if (c < neck) { for (let j = Math.max(last, i0 - 6); j < i0; j++) if (k.c[j] < neck) return null; return 'b'; } return c <= lvl + tol ? 'f' : null; }
    if (c > neck) { for (let j = Math.max(last, i0 - 6); j < i0; j++) if (k.c[j] > neck) return null; return 'b'; } return c >= lvl - tol ? 'f' : null;
  };
  const find = isTop => {
    const P = isTop ? ph : pl, v = isTop ? k.h : k.l; if (P.length < 2) return null;
    const ext = (x, y) => { let m = isTop ? Infinity : -Infinity; for (let j = x; j <= y; j++) m = isTop ? Math.min(m, k.l[j]) : Math.max(m, k.h[j]); return m; };
    if (P.length >= 3) {
      const [p1, p2, p3] = P.slice(-3), h1 = v[p1], h2 = v[p2], h3 = v[p3];
      if (p2 - p1 >= 4 && p3 - p2 >= 4) {
        const n1 = ext(p1, p2), n2 = ext(p2, p3), neck = isTop ? Math.min(n1, n2) : Math.max(n1, n2), lvl = isTop ? Math.max(h1, h2, h3) : Math.min(h1, h2, h3), depth = Math.abs(lvl - neck);
        if (depth >= 1.5 * atr && Math.max(h1, h2, h3) - Math.min(h1, h2, h3) <= tol) { const st = status(isTop, lvl, neck, p3); if (st) return 'tt-' + st; }
        const mid = isTop ? h2 - Math.max(h1, h3) : Math.min(h1, h3) - h2;
        if (mid >= 0.8 * atr && Math.abs(h1 - h3) <= 1.5 * tol && depth >= 1.5 * atr) { const st = status(isTop, isTop ? Math.max(h1, h3) : Math.min(h1, h3), neck, p3); if (st) return 'hs-' + st; }
      }
    }
    const [p1, p2] = P.slice(-2), h1 = v[p1], h2 = v[p2];
    if (p2 - p1 >= 5 && Math.abs(h1 - h2) <= tol) { const neck = ext(p1, p2), lvl = isTop ? Math.max(h1, h2) : Math.min(h1, h2); if (Math.abs(lvl - neck) >= 1.5 * atr) { const st = status(isTop, lvl, neck, p2); if (st) return 'dt-' + st; } }
    return null;
  };
  let eng = 0; if (i0 >= 1) { const o0 = k.o[i0], c0 = k.c[i0], o1 = k.o[i0 - 1], c1 = k.c[i0 - 1];
    if (c0 > o0 && c1 < o1 && o0 <= c1 && c0 >= o1 && c0 - o0 > 0.5 * atr) eng = 1; else if (c0 < o0 && c1 > o1 && o0 >= c1 && c0 <= o1 && o0 - c0 > 0.5 * atr) eng = -1; }
  return { top: find(true), bot: find(false), eng };
}

function features(k, ctx, k4) {
  const { F, raw } = I.buildFeatures(k, ctx, k4);
  const Z = I.zscore(F); Z.F = F; // Z.F: surowe cechy do normalizacji walk-forward
  return { Z, raw };
}
function labels(k, raw, H, lev = LEV) {
  const tg = lev[0] * SCALE, st = lev[1] * SCALE;
  return { L: I.outcomes(k, raw, H, tg, st), S: I.outcomes(k, raw, H, st, tg).map(y => (y === null ? null : -y)) };
}
// walk-forward per coin: zwraca dla punktów testu p, prior (z przeszłości) i wynik
function walk(Z, Y, lab, H, l2, btcAt) {
  const out = []; if (lab.length < 500) return out;
  const vs = lab.slice(Math.max(300 + H, lab.length - VALID_N));
  let model = null, fittedAt = -Infinity, bm = 0, bb = 0, n = 0; const fz = Z.F ? I.foldZ(Z.F) : null; let Zc = Z;
  // 12.12.2026 (audyt): wynik predykcji z chwili t znamy dopiero w t+H – wcześniej był doliczany od razu (wyciek).
  const pending = [];
  for (const t of vs) {
    while (pending.length && pending[0].t + H <= t) { const q = pending.shift(); bm += q.bm; bb += q.bb; n++; }
    if (t - fittedAt >= REFIT) { if (fz) Zc = fz(t); const TW = +(process.env.TRAIN_WIN || 0); model = I.fitModel(Zc, Y, lab.filter(i => i <= t - H && (!TW || i > t - H - TW)), model && model.W, l2); fittedAt = t; }
    const p = I.predictP(model, Zc[t]);
    const rskill = n >= 100 && bb > 0 ? 1 - bm / bb : null;
    out.push({ i: t, p: p[0], prior: model.prior[0], y: Y[t], rskill, bt: btcAt ? btcAt(t) : null, ct: walk.raw && walk.raw[t] ? walk.raw[t].trend : null, br: walk.br ? walk.br(t) : null });
    // skill liczony tylko z wcześniejszych punktów testu (bez zaglądania w przyszłość)
    if (Y[t] !== null && Y[t] !== undefined) pending.push({ t, bm: I.brier(p, Y[t]), bb: I.brier(model.prior, Y[t]) });
  }
  return out;
}
const extCtx = E.extCtx;
// Wynik pozycji w R dla różnych sposobów zamykania. Stop 1×ATR, cel 2×ATR. Gdy w jednej świecy padłby i stop,
// i inny poziom – liczymy stop (ostrożnie). Koszty: prowizja + poślizg 0,1% na stronę.
const EXIT_NAMES = ['zamknięcie na celu (teraz)', 'stop na wejście po +1R', 'połowa na celu, reszta ciągnięta', 'całość ciągnięta od celu', 'połowa na celu, reszta ciągnięta, max 2× czas'];
const WIDE = [[1, 2], [1.5, 3], [2, 4], [1.5, 1.5], [2, 2], [2, 3]];
function exitsAt(k, i, atr, long, H) {
  const e = k.c[i], d = atr, sg = long ? 1 : -1, n = k.c.length;
  if (!(d > 0) || i + H >= n) return null;
  const cost = 0.002 * e / d; // koszty w R
  const fav = j => (long ? k.h[j] - e : e - k.l[j]) / d, adv = j => (long ? e - k.l[j] : k.h[j] - e) / d, at = j => sg * (k.c[j] - e) / d;
  let xj = 0;
  const run = (mode, maxH) => {
    let stop = -1, half = false, best = 0, banked = 0, size = 1;
    const end = Math.min(n - 1, i + maxH);
    for (let j = i + 1; j <= end; j++) {
      xj = j;
      if (-adv(j) <= stop) return banked + size * stop;           // stop (także przesunięty)
      const f = fav(j); best = Math.max(best, f);
      if (mode === 0 && f >= 2) return 2;
      if (mode === 1) { if (f >= 2) return 2; if (best >= 1) stop = Math.max(stop, 0); }
      if (mode === 2 || mode === 4) {
        if (!half && f >= 2) { half = true; banked = 1; size = 0.5; stop = 1; }
        if (half) stop = Math.max(stop, best - 1);
        if (j === i + H && mode === 2) return banked + size * at(j);
      }
      if (mode === 3) { if (best >= 2) stop = Math.max(stop, best - 1); }
      if (j === i + H && mode !== 4 && mode !== 3) return banked + size * at(j);
    }
    xj = end; return banked + size * at(end);
  };
  const raw = [], bars = [];
  for (const [m, mh] of [[0, H], [1, H], [2, H], [3, 2 * H], [4, 2 * H]]) { raw.push(run(m, mh)); bars.push(xj - i); }
  // inne odległości stopu i celu (w ATR): wynik w R liczony względem tego stopu, koszty też
  const alt = {};
  for (const [sl, tp] of WIDE) {
    let res = null;
    const end = Math.min(n - 1, i + H);
    for (let j = i + 1; j <= end; j++) {
      if (adv(j) >= sl) { res = -1; break; }
      if (fav(j) >= tp) { res = tp / sl; break; }
    }
    if (res === null) res = at(end) / sl;
    alt[sl + '/' + tp] = +(res - cost / sl).toFixed(4);
  }
  const out = raw.map(r => +(r - cost).toFixed(4)); out.cost = cost; out.gross = raw; out.bars = bars; out.sf = d / e; out.alt = alt; return out;
}
// Reguła odwrócenia trendu (tylko dane z zamkniętej świecy i), ta sama co w bocie (konto F):
// LONG: cena ≥ 1,5 ATR pod EMA50, EMA20 zawraca w górę, cena nad SMA10, RSI 45–65, wolumen wyraźnie powyżej średniej (wskaźnik ≥ 1,05 – górne ok. 30%).
// Stop 1,5 ATR (min. 1,3% ceny), cel = EMA50 (najwyżej 4× stop), wymagane cel ≥ 1,5× stop. SHORT lustrzanie.
const REV_VARIANTS = {
  'ścisła': { tr: 1.5, vol: 1.05, rsiL: [45, 65], rr: 1.5 },
  'średnia': { tr: 1.0, vol: 1.0, rsiL: [40, 65], rr: 1.2 },
  'luźna': { tr: 0.7, vol: 0, rsiL: [38, 70], rr: 1.0 },
};
function reversalAt(k, raw, sma10, i, P = REV_VARIANTS['ścisła']) {
  const r = raw[i]; if (!r || !(r.atr > 0)) return null;
  const px = k.c[i], ema50 = px - r.trend * r.atr;
  let side = null;
  if (r.trend <= -P.tr && r.slope > 0 && px > sma10[i] && r.rsi >= P.rsiL[0] && r.rsi <= P.rsiL[1] && r.volRatio >= P.vol) side = 'L';
  else if (r.trend >= P.tr && r.slope < 0 && px < sma10[i] && r.rsi >= 100 - P.rsiL[1] && r.rsi <= 100 - P.rsiL[0] && r.volRatio >= P.vol) side = 'S';
  if (!side) return null;
  const stop = Math.max(1.5 * r.atr, px * 0.013), tgt = Math.min(Math.abs(ema50 - px), 4 * stop);
  if (tgt < P.rr * stop) return null;
  return { side, stop, tgt };
}
// Strategia trendowa: LONG gdy zamknięcie wybija najwyższy szczyt z N poprzednich świec, cena nad EMA50 i EMA20 rośnie
// (SHORT lustrzanie). Stop startowy m×ATR (min. 1,3% ceny), potem ciągnięty: najlepsze zamknięcie − m×ATR. Bez stałego celu,
// maks. 3× horyzont. Wejście po zamknięciu świecy sygnału, w jednej świecy dotknięcie stopu liczone przed nowym szczytem.
const TREND_VARIANTS = { 'kanał 20, stop 2 ATR': { N: 20, m: 2 }, 'kanał 20, stop 3 ATR': { N: 20, m: 3 }, 'kanał 55, stop 3 ATR': { N: 55, m: 3 } };
function trendTrades(k, raw, H, P) {
  const n = k.c.length, out = []; let busy = -1;
  for (let i = Math.max(60, P.N); i < n - 2; i++) {
    if (i <= busy) continue; const r = raw[i]; if (!r || !(r.atr > 0)) continue;
    let hi = -Infinity, lo = Infinity; for (let j = i - P.N; j < i; j++) { if (k.h[j] > hi) hi = k.h[j]; if (k.l[j] < lo) lo = k.l[j]; }
    let L = null;
    if (k.c[i] > hi && r.trend > 0 && r.slope > 0) L = true; else if (k.c[i] < lo && r.trend < 0 && r.slope < 0) L = false;
    if (L === null) continue;
    const e = k.c[i], d = Math.max(P.m * r.atr, e * 0.013), atr = r.atr;
    let stop = L ? e - d : e + d, best = e, j, exit = null;
    for (j = i + 1; j < n && j <= i + 3 * H; j++) {
      if (L ? k.l[j] <= stop : k.h[j] >= stop) { exit = (L ? Math.min(stop, k.o[j]) : Math.max(stop, k.o[j])); break; }
      best = L ? Math.max(best, k.c[j]) : Math.min(best, k.c[j]);
      const ns = L ? best - P.m * atr : best + P.m * atr; if (L ? ns > stop : ns < stop) stop = ns;
    }
    if (exit === null) { j = Math.min(j, n - 1); exit = k.c[j]; }
    out.push({ t: k.t[i], side: L ? 'L' : 'S', r: (L ? exit - e : e - exit) / d - 0.002 * e / d, bars: j - i }); busy = j;
  }
  return out;
}
// Short po wystrzale („pump and dump”): w oknie W świec szczyt ≥ X× dołka sprzed szczytu, cena spadła już ≥ Y od szczytu,
// ale jest wciąż ≥ 30% nad dołkiem; cena pod EMA20, EMA20 spada, zamknięcie pod SMA10. Stop m×ATR (min. 1,3%),
// potem ciągnięty od najlepszego zamknięcia; bez stałego celu, maks. 3× horyzont. Jedna pozycja na coin naraz.
const PUMP_VARIANTS = {
  'późno: spadek ≥ 30% od szczytu': { X: 2, Y: 0.3, m: 2.5 },
  'późno + BTC w spadku': { X: 2, Y: 0.3, m: 2.5, btc: true },
  'wcześnie: spadek ≥ 15%, MA5 pod MA10': { X: 2, Y: 0.15, m: 3, early: true },
  'wcześnie + BTC w spadku': { X: 2, Y: 0.15, m: 3, early: true, btc: true },
  'bardzo wcześnie: spadek ≥ 10%, MA5 pod MA10, szczyt ≤ 10 świec temu': { X: 2, Y: 0.10, m: 3, early: true, fresh: 10 },
};
function pumpTrades(k, raw, H, P, W, btcAt) {
  const n = k.c.length, out = []; let busy = -1; const sma10 = new Array(n).fill(null), sma5 = new Array(n).fill(null);
  for (let i = 9; i < n; i++) { let a = 0; for (let j = i - 9; j <= i; j++) a += k.c[j]; sma10[i] = a / 10; let b = 0; for (let j = i - 4; j <= i; j++) b += k.c[j]; sma5[i] = b / 5; }
  for (let i = W + 20; i < n - 2; i++) {
    if (i <= busy) continue; const r = raw[i]; if (!r || !(r.atr > 0)) continue;
    let pk = -Infinity, pkI = -1; for (let j = i - W; j < i; j++) if (k.h[j] > pk) { pk = k.h[j]; pkI = j; }
    let lo = Infinity; for (let j = Math.max(0, pkI - W); j < pkI; j++) if (k.l[j] < lo) lo = k.l[j];
    const px = k.c[i];
    if (!(pk / lo >= P.X && px <= pk * (1 - P.Y) && px >= lo * 1.3)) continue;
    if (P.early) { if (!(sma5[i] < sma10[i] && px < sma5[i])) continue; } else if (!(r.slope < 0 && px < sma10[i] && r.trend < 0)) continue;
    if (P.fresh && i - pkI > P.fresh) continue;
    if (P.btc) { const bt = btcAt(k.t[i]); if (!(bt !== null && bt < 0)) continue; }
    const d = Math.max(P.m * r.atr, px * 0.013), atr = r.atr;
    let stop = px + d, best = px, j, exit = null;
    for (j = i + 1; j < n && j <= i + 3 * H; j++) {
      if (k.h[j] >= stop) { exit = Math.max(stop, k.o[j]); break; }
      best = Math.min(best, k.c[j]); const ns = best + P.m * atr; if (ns < stop) stop = ns;
    }
    if (exit === null) { j = Math.min(j, n - 1); exit = k.c[j]; }
    out.push({ t: k.t[i], side: 'S', r: (px - exit) / d - 0.002 * px / d, bars: j - i }); busy = j;
  }
  return out;
}
// Granie w kierunku trendu na odbiciach: trend spadkowy (cena ≥ 1 ATR pod EMA50, EMA20 spada), cena podeszła pod EMA20
// (szczyt świecy ≥ EMA20), ale zamknęła się pod nią; wolumen poniżej średniej (odbicie bez siły), RSI 40–60.
// SHORT, stop nad szczytem świecy + 0,5 ATR (min. 1,3%). Wyjście: cel 2R albo ciągnięty stop (warianty). Long lustrzanie.
const PULL_VARIANTS = MODE === 'pullbacklimit' ? {
  'wejście po rynku (jak teraz)': { exit: 'trail', m: 2 },
  'limit na EMA20, 1 dzień': { exit: 'trail', m: 2, entry: 'ema20', wait: 1 },
  'limit na EMA20, 3 dni': { exit: 'trail', m: 2, entry: 'ema20', wait: 3 },
  'limit cena ± 0,5 ATR, 2 dni': { exit: 'trail', m: 2, entry: 'atr', wait: 2 },
  'limit na SMA30, 3 dni': { exit: 'trail', m: 2, entry: 'sma30', wait: 3 },
} : { 'cel 2R': { exit: 'tp', tp: 2 }, 'cel 1,5R': { exit: 'tp', tp: 1.5 }, 'ciągnięty stop 2 ATR': { exit: 'trail', m: 2 } };
function pullTrades(k, raw, H, P) {
  const n = k.c.length, out = []; let busy = -1; const ema = new Array(n).fill(null); const a = 2 / 21; let e = k.c[0];
  for (let i = 0; i < n; i++) { e = i ? a * k.c[i] + (1 - a) * e : e; ema[i] = e; }
  const sma30 = new Array(n).fill(null); for (let i = 29; i < n; i++) { let q = 0; for (let j = i - 29; j <= i; j++) q += k.c[j]; sma30[i] = q / 30; }
  let signals = 0, filled = 0;
  for (let i = 60; i < n - 2; i++) {
    if (i <= busy) continue; const r = raw[i]; if (!r || !(r.atr > 0)) continue;
    let L = null;
    if (r.trend <= -1 && r.slope < 0 && k.h[i] >= ema[i] && k.c[i] < ema[i] && r.volRatio < 1 && r.rsi >= 40 && r.rsi <= 60) L = false;
    else if (r.trend >= 1 && r.slope > 0 && k.l[i] <= ema[i] && k.c[i] > ema[i] && r.volRatio < 1 && r.rsi >= 40 && r.rsi <= 60) L = true;
    if (L === null) continue;
    signals++;
    const atr = r.atr, d0 = Math.max(L ? k.c[i] - k.l[i] + 0.5 * atr : k.h[i] - k.c[i] + 0.5 * atr, k.c[i] * 0.013);
    const stop0 = L ? k.c[i] - d0 : k.c[i] + d0;
    let px = k.c[i], i0 = i, cost = 0.002;
    if (P.entry) {
      // zlecenie z limitem po lepszej cenie (short: wyżej, long: niżej), ważne P.wait dni; prowizja maker przy wejściu
      const lim0 = P.entry === 'ema20' ? ema[i] : P.entry === 'sma30' ? sma30[i] : (L ? k.c[i] - 0.5 * atr : k.c[i] + 0.5 * atr);
      const lim = L ? Math.min(lim0, k.c[i]) : Math.max(lim0, k.c[i]);
      if (!(L ? lim > stop0 * 1.002 : lim < stop0 * 0.998)) continue; // limit za stopem – bez sensu
      let fj = -1; for (let j = i + 1; j <= i + P.wait && j < n; j++) { if (L ? k.l[j] <= lim : k.h[j] >= lim) { fj = j; break; } if (L ? k.l[j] <= stop0 : k.h[j] >= stop0) break; }
      if (fj < 0) continue;
      px = lim; i0 = fj; cost = 0.0012; filled++;
      if (L ? k.l[fj] <= stop0 : k.h[fj] >= stop0) { out.push({ t: k.t[i], side: L ? 'L' : 'S', r: -1 - cost * px / Math.abs(px - stop0), bars: 0 }); busy = fj; continue; }
    }
    const d = Math.abs(px - stop0); if (d < px * 0.004) continue;
    let stop = stop0, best = px, j, exit = null; const tgt = P.exit === 'tp' ? (L ? px + P.tp * d : px - P.tp * d) : null;
    for (j = i0 + 1; j < n && j <= i0 + (P.exit === 'tp' ? H : 3 * H); j++) {
      const hs = L ? k.l[j] <= stop : k.h[j] >= stop;
      if (hs) { exit = L ? Math.min(stop, k.o[j]) : Math.max(stop, k.o[j]); break; }
      if (tgt !== null && (L ? k.h[j] >= tgt : k.l[j] <= tgt)) { exit = tgt; break; }
      if (P.exit === 'trail') { best = L ? Math.max(best, k.c[j]) : Math.min(best, k.c[j]); const ns = L ? best - P.m * atr : best + P.m * atr; if (L ? ns > stop : ns < stop) stop = ns; }
    }
    if (exit === null) { j = Math.min(j, n - 1); exit = k.c[j]; }
    out.push({ t: k.t[i], side: L ? 'L' : 'S', r: (L ? exit - px : px - exit) / d - cost * px / d, bars: j - i }); busy = j;
  }
  out.signals = signals; out.filled = filled;
  return out;
}
// pojedyncza transakcja na świecach 1h dla układu [cel, stop] w ATR; 2:1 z ciągnięciem zysku (jak D/E), max 2× czas
function tradeSim(k, i, atr, lev, long, H, trail) {
  const n = k.c.length, e = k.c[i], st = lev[1] * atr, tg = lev[0] * atr; let stop = long ? e - st : e + st;
  const target = long ? e + tg : e - tg; let best = e, j, R = null; const maxJ = Math.min(n - 1, i + (trail ? 2 * H : H));
  for (j = i + 1; j <= maxJ; j++) {
    if (long ? k.l[j] <= stop : k.h[j] >= stop) { R = ((long ? Math.min(stop, k.o[j]) - e : e - Math.max(stop, k.o[j]))) / st; break; }
    if (!trail && (long ? k.h[j] >= target : k.l[j] <= target)) { R = tg / st; break; }
    if (trail) { best = long ? Math.max(best, k.h[j]) : Math.min(best, k.l[j]); if (long ? best >= target : best <= target) { const ns = long ? best - st : best + st; if (long ? ns > stop : ns < stop) stop = ns; } }
  }
  if (R === null) { j = maxJ; R = (long ? k.c[j] - e : e - k.c[j]) / st; }
  return { R: R - 0.002 * e / st, bars: j - i, stopFrac: st / e };
}
// 16.12.2026 (prośba Pawła): ciągnięcie zysku, a na koniec czasu (2H) decyzja: jeśli model w tej świecy nadal daje
// zielony scenariusz w tę samą stronę (isGreen), trzymamy jeszcze H świec (raz); inaczej zamykamy. extend=true: zawsze trzymaj dłużej.
function holdSim(k, i, atr, lev, long, H, isGreen, extend) {
  const n = k.c.length, e = k.c[i], st = lev[1] * atr, tg = lev[0] * atr; let stop = long ? e - st : e + st;
  const target = long ? e + tg : e - tg; let best = e, j, R = null, maxJ = Math.min(n - 1, i + 2 * H), held = 0;
  for (j = i + 1; j <= maxJ; j++) {
    if (long ? k.l[j] <= stop : k.h[j] >= stop) { R = ((long ? Math.min(stop, k.o[j]) - e : e - Math.max(stop, k.o[j]))) / st; break; }
    best = long ? Math.max(best, k.h[j]) : Math.min(best, k.l[j]); if (long ? best >= target : best <= target) { const ns = long ? best - st : best + st; if (long ? ns > stop : ns < stop) stop = ns; }
    if (j === maxJ && !held && j === i + 2 * H && (extend || isGreen(j))) { held = 1; maxJ = Math.min(n - 1, i + 3 * H); }
  }
  if (R === null) { j = Math.min(j, maxJ); R = (long ? k.c[j] - e : e - k.c[j]) / st; }
  return { R: R - 0.002 * e / st, bars: j - i, held };
}
// 16.12.2026 (HUMA): warianty ciągnięcia po celu. gap = odległość stopu za najlepszą ceną w R (1 = jak teraz, 0.5 = ciaśniej);
// half = połowa pozycji zamykana na celu, reszta ciągnięta z gap; lock = po celu stop co najmniej na lock R zysku.
function trailVar(k, i, atr, lev, long, H, gap, half, lock) {
  const n = k.c.length, e = k.c[i], st = lev[1] * atr, tg = lev[0] * atr; let stop = long ? e - st : e + st;
  const target = long ? e + tg : e - tg; let best = e, j, R = null, hit = false, part = 0; const maxJ = Math.min(n - 1, i + 2 * H);
  for (j = i + 1; j <= maxJ; j++) {
    if (long ? k.l[j] <= stop : k.h[j] >= stop) { const x = (long ? Math.min(stop, k.o[j]) - e : e - Math.max(stop, k.o[j])) / st; R = half && hit ? part + 0.5 * x : x; break; }
    best = long ? Math.max(best, k.h[j]) : Math.min(best, k.l[j]);
    if (long ? best >= target : best <= target) {
      if (!hit) { hit = true; if (half) part = 0.5 * tg / st; }
      let ns = long ? best - gap * st : best + gap * st;
      if (lock) ns = long ? Math.max(ns, e + lock * st) : Math.min(ns, e - lock * st);
      if (long ? ns > stop : ns < stop) stop = ns;
    }
  }
  if (R === null) { j = maxJ; const x = (long ? k.c[j] - e : e - k.c[j]) / st; R = half && hit ? part + 0.5 * x : x; }
  return { R: R - 0.002 * e / st, bars: j - i };
}
// Wejście zleceniem z limitem bliżej stopu: limit w odległości frac × (wejście–stop) od ceny sygnału, ważny W świec.
// Stop bez zmian (ryzyko w R liczone od nowego, mniejszego dystansu). keepRR: cel przesunięty tak, by układ został 2:1; inaczej cel bez zmian (lepszy układ).
// sup: limit na najniższym dołku (LONG) / najwyższym szczycie (SHORT) z ostatnich 12 świec, jeśli leży między wejściem a stopem; inaczej wejście od razu.
function limSim(k, i, atr, lev, long, H, trail, frac, W, keepRR, sup, prot) {
  const n = k.c.length, e = k.c[i], st0 = lev[1] * atr, tg0 = lev[0] * atr, stop0 = long ? e - st0 : e + st0;
  let el = long ? e - frac * st0 : e + frac * st0;
  if (sup) { let x = long ? Infinity : -Infinity; for (let q = Math.max(0, i - 11); q <= i; q++) x = long ? Math.min(x, k.l[q]) : Math.max(x, k.h[q]);
    const lo = long ? stop0 + 0.15 * st0 : e - 0.15 * st0, hi = long ? e - 0.15 * st0 : stop0 - 0.15 * st0;
    el = (x >= Math.min(lo, hi) && x <= Math.max(lo, hi)) ? (long ? x + 0.05 * st0 : x - 0.05 * st0) : e; }
  let f = -1, ef = el;
  if (el === e) { f = i; ef = e; }
  else for (let j = i + 1; j <= Math.min(n - 1, i + W); j++) if (long ? k.l[j] <= el : k.h[j] >= el) { f = j; ef = long ? Math.min(el, k.o[j]) : Math.max(el, k.o[j]); break; }
  if (f < 0) return null;
  const st = Math.abs(ef - stop0); if (!(st > 0) || (long ? ef <= stop0 : ef >= stop0)) return { R: -1, bars: f - i };
  const tg = keepRR ? 2 * st : Math.abs((long ? e + tg0 : e - tg0) - ef), target = long ? ef + tg : ef - tg;
  let stop = stop0, best = ef, j, R = null; const maxJ = Math.min(n - 1, f + (trail ? 2 * H : H));
  if (f > i && (long ? k.l[f] <= stop : k.h[f] >= stop)) return { R: -1 - 0.002 * ef / st, bars: f - i }; // stop w świecy wykonania
  for (j = f + 1; j <= maxJ; j++) {
    if (long ? k.l[j] <= stop : k.h[j] >= stop) { R = ((long ? Math.min(stop, k.o[j]) - ef : ef - Math.max(stop, k.o[j]))) / st; break; }
    if (!trail && (long ? k.h[j] >= target : k.l[j] <= target)) { R = tg / st; break; }
    if (trail) { best = long ? Math.max(best, k.h[j]) : Math.min(best, k.l[j]); if (long ? best >= target : best <= target) { const ns = long ? best - st : best + st; if (long ? ns > stop : ns < stop) stop = ns; } }
    // zabezpieczenie zysku przed celem: po ruchu +prot[0]R stop na wejście + prot[1]R
    if (prot) { const fav = (long ? best - ef : ef - best) / st; if (fav >= prot[0]) { const ns = long ? ef + prot[1] * st : ef - prot[1] * st; if (long ? ns > stop : ns < stop) stop = ns; } }
  }
  if (R === null) { j = maxJ; R = (long ? k.c[j] - ef : ef - k.c[j]) / st; }
  return { R: R - 0.002 * ef / st, bars: j - i };
}
// Jak tradeSim, ale ze „stopem na wejście”: jeśli w ciągu W świec cena nie przejdzie co najmniej conf×R na plus, stop idzie na cenę wejścia
function beSim(k, i, atr, lev, long, H, trail, W = 3, conf = 0.5) {
  const n = k.c.length, e = k.c[i], st = lev[1] * atr, tg = lev[0] * atr; let stop = long ? e - st : e + st;
  const target = long ? e + tg : e - tg; let best = e, j, R = null; const maxJ = Math.min(n - 1, i + (trail ? 2 * H : H)); let checked = false;
  for (j = i + 1; j <= maxJ; j++) {
    if (long ? k.l[j] <= stop : k.h[j] >= stop) { R = ((long ? Math.min(stop, k.o[j]) - e : e - Math.max(stop, k.o[j]))) / st; break; }
    if (!trail && (long ? k.h[j] >= target : k.l[j] <= target)) { R = tg / st; break; }
    best = long ? Math.max(best, k.h[j]) : Math.min(best, k.l[j]);
    if (trail && (long ? best >= target : best <= target)) { const ns = long ? best - st : best + st; if (long ? ns > stop : ns < stop) stop = ns; }
    if (!checked && j - i >= W) { checked = true; if (Math.abs(best - e) < conf * st && (long ? e > stop : e < stop)) stop = e; }
  }
  if (R === null) { j = maxJ; R = (long ? k.c[j] - e : e - k.c[j]) / st; }
  return { R: R - 0.002 * e / st, bars: j - i };
}
// Pozycja z ciągnięciem zysku, sprawdzana co świecę przez model: gdy model odwróci zdanie (przewaga przeciwnego kierunku ≥ thr)
// albo straci przewagę we własnym kierunku (ownLift < 0) – act: 'close' zamyka na zamknięciu świecy, 'be' przesuwa stop na wejście
function flipSim(k, i, atr, lev, long, H, trail, opp, own, act, mode, thr = 0.08) {
  const n = k.c.length, e = k.c[i], st = lev[1] * atr, tg = lev[0] * atr; let stop = long ? e - st : e + st;
  const target = long ? e + tg : e - tg; let best = e, j, R = null; const maxJ = Math.min(n - 1, i + (trail ? 2 * H : H)); let done = false;
  for (j = i + 1; j <= maxJ; j++) {
    if (long ? k.l[j] <= stop : k.h[j] >= stop) { R = ((long ? Math.min(stop, k.o[j]) - e : e - Math.max(stop, k.o[j]))) / st; break; }
    if (!trail && (long ? k.h[j] >= target : k.l[j] <= target)) { R = tg / st; break; }
    best = long ? Math.max(best, k.h[j]) : Math.min(best, k.l[j]);
    if (trail && (long ? best >= target : best <= target)) { const ns = long ? best - st : best + st; if (long ? ns > stop : ns < stop) stop = ns; }
    if (!done) {
      const bad = mode === 'flip' ? (opp(j) !== null && opp(j) >= thr) : (own(j) !== null && own(j) < 0);
      if (bad) { done = true; if (act === 'close') { R = (long ? k.c[j] - e : e - k.c[j]) / st; break; } if (long ? e > stop : e < stop) stop = e; }
    }
  }
  if (R === null) { j = maxJ; R = (long ? k.c[j] - e : e - k.c[j]) / st; }
  return { R: R - 0.002 * e / st, bars: j - i };
}
// Wejście z potwierdzeniem: poziomy stopu i celu zostają jak w aplikacji (liczone od ceny sygnału), ale bot wchodzi
// dopiero gdy wykres potwierdzi kierunek; jeśli wcześniej cena dotknie stopu albo minie czas na potwierdzenie – brak wejścia.
// rule 'green': następna świeca 1h zamyka się w kierunku scenariusza (wejście na jej zamknięciu)
// rule 'break': cena wybija szczyt (dołek) świecy sygnału w ciągu 3 świec (wejście po cenie wybicia)
// rule 'hold2': 2 świece bez nowego dołka (szczytu) poniżej ceny sygnału, wejście na zamknięciu drugiej
function confirmSim(k, i, atr, lev, long, H, rule) {
  const n = k.c.length, e0 = k.c[i], st = lev[1] * atr, tg = lev[0] * atr;
  const stop = long ? e0 - st : e0 + st, target = long ? e0 + tg : e0 - tg;
  let j0 = null, e = null;
  if (rule === 'green') { const j = i + 1; if (j < n && (long ? k.l[j] > stop : k.h[j] < stop) && (long ? k.c[j] > k.o[j] && k.c[j] > e0 : k.c[j] < k.o[j] && k.c[j] < e0)) { j0 = j; e = k.c[j]; } }
  if (rule === 'break') { const lvl = long ? k.h[i] : k.l[i]; for (let j = i + 1; j <= Math.min(n - 1, i + 3); j++) { if (long ? k.l[j] <= stop : k.h[j] >= stop) break; if (long ? k.h[j] >= lvl : k.l[j] <= lvl) { j0 = j; e = long ? Math.max(lvl, k.o[j]) : Math.min(lvl, k.o[j]); break; } } }
  if (rule === 'hold2') { let ok = true; for (let j = i + 1; j <= i + 2; j++) { if (j >= n || (long ? k.l[j] < e0 - 0.3 * st : k.h[j] > e0 + 0.3 * st)) { ok = false; break; } } if (ok && i + 2 < n) { j0 = i + 2; e = k.c[i + 2]; } }
  if (j0 === null) return null;
  if (long ? (e >= target || e <= stop) : (e <= target || e >= stop)) return null;
  const risk = Math.abs(e - stop); let R = null, j; const maxJ = Math.min(n - 1, i + H);
  for (j = j0 + (rule === 'break' ? 0 : 1); j <= maxJ; j++) {
    if (long ? k.l[j] <= stop : k.h[j] >= stop) { R = -(Math.abs(e - (long ? Math.min(stop, j === j0 ? stop : k.o[j]) : Math.max(stop, j === j0 ? stop : k.o[j])))) / risk; break; }
    if (j > j0 && (long ? k.h[j] >= target : k.l[j] <= target)) { R = Math.abs(target - e) / risk; break; }
  }
  if (R === null) { j = maxJ; R = (long ? k.c[j] - e : e - k.c[j]) / risk; }
  return { R: R - 0.002 * e / risk, bars: j - i, stopFrac: risk / e };
}
// „Trader”: model podsuwa scenariusz, bot sam sprawdza checklistę przed wejściem (dla shorta lustrzanie):
// warunek konieczny – wybicie szczytu 2 ostatnich świec w ciągu 3 świec (zanim cena dotknie stopu);
// punkty: brak nowego dołka 24h w ostatnich 2 świecach (nie łapie noża), RSI 40–75 i rośnie, cena nad EMA20,
// wolumen ostatniej świecy ≥ średnia z 20, trend 4h (EMA20) nie przeciw. Wejście przy wybiciu, gdy punktów ≥ minScore.
function indArrays(k, k4) {
  const n = k.c.length, ema = new Array(n), rsi = new Array(n).fill(50), vav = new Array(n).fill(null);
  const a = 2 / 21; ema[0] = k.c[0]; for (let i = 1; i < n; i++) ema[i] = ema[i - 1] + a * (k.c[i] - ema[i - 1]);
  let g = 0, l = 0; for (let i = 1; i < n; i++) { const d = k.c[i] - k.c[i - 1], u = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= 14) { g += u / 14; l += dn / 14; } else { g = (g * 13 + u) / 14; l = (l * 13 + dn) / 14; } if (i >= 14) rsi[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
  let sv = 0; for (let i = 0; i < n; i++) { sv += k.v[i]; if (i >= 20) sv -= k.v[i - 20]; if (i >= 19) vav[i] = sv / 20; }
  let t4 = null;
  if (k4 && k4.c.length > 30) { const e4 = [k4.c[0]]; for (let i = 1; i < k4.c.length; i++) e4.push(e4[i - 1] + a * (k4.c[i] - e4[i - 1]));
    let j = 0; t4 = k.t.map(tt => { while (j + 1 < k4.t.length && k4.t[j + 1] + 4 * 36e5 <= tt + 36e5) j++; return j >= 3 && k4.t[j] + 4 * 36e5 <= tt + 36e5 ? e4[j] - e4[j - 3] : null; }); }
  return { ema, rsi, vav, t4 };
}
// Wymiecenie płynności (liquidity sweep) w świecach m ∈ [idx-2, idx]: knot wychodzi ≥ 0,1 ATR poza szczyt/dołek z 20 poprzednich świec,
// a świeca zamyka się z powrotem w środku zakresu. 'with' = wymiecenie po stronie przeciwnej do pozycji (short po wymieceniu szczytu, long po wymieceniu dołka),
// 'against' = wymiecenie po stronie pozycji (np. long tuż po wymieceniu dołka w dół… odwrotnie – long po wymieceniu szczytu = pułapka). vol: wymaga wolumenu ≥ 1,5× średniej.
function sweepAt(k, idx, atr, long, A, vol = false) {
  const hit = (m, up) => {
    if (m < 21) return false; let ext = up ? -Infinity : Infinity;
    for (let x = m - 20; x < m; x++) ext = up ? Math.max(ext, k.h[x]) : Math.min(ext, k.l[x]);
    const ok = up ? (k.h[m] >= ext + 0.1 * atr && k.c[m] < ext) : (k.l[m] <= ext - 0.1 * atr && k.c[m] > ext);
    return ok && (!vol || (A && A.vav[m] && k.v[m] >= 1.5 * A.vav[m]));
  };
  let w = false, a = false;
  for (let m = Math.max(0, idx - 2); m <= idx; m++) { const hi = hit(m, true), lo = hit(m, false); if (long ? lo : hi) w = true; if (long ? hi : lo) a = true; }
  return { w, a };
}
// Poziom przetestowany ≥ 2 razy na drodze do celu (np. podwójny dołek pod shortem): dołki (szczyty) lokalne z ±2 świec
// w ostatnich 48 świecach; grupa ≥ 2 takich dołków w odległości ≤ 0,25 ATR = wsparcie. P = wsparcie między wejściem a celem,
// T = wsparcie w pobliżu celu (±0,5 ATR). Dla longów analogicznie opór ze szczytów.
const VEN_LISTS = (() => { try { const j = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'venue-lists.json'), 'utf8')); return { okx: new Set(j.okx), kraken: new Set(j.kraken) }; } catch (e) { return { okx: new Set(), kraken: new Set() }; } })();
const VEN_OK = (coin, v) => VEN_LISTS[v].has(String(coin).split(':').pop().toUpperCase().replace(/^(1000000|1000|1M|100)/, ''));
function levelAt(k, idx, atr, long, tgMult) {
  const e = k.c[idx], target = long ? e + tgMult * atr : e - tgMult * atr, pts = [];
  for (let m = Math.max(2, idx - 48); m <= idx - 2; m++) {
    let ok = true; for (let x = m - 2; x <= m + 2; x++) if (x !== m && (long ? k.h[x] > k.h[m] : k.l[x] < k.l[m])) { ok = false; break; }
    if (ok) pts.push(long ? k.h[m] : k.l[m]);
  }
  let P = false, T = false;
  for (let a = 0; a < pts.length; a++) { let cnt = 0, sum = 0;
    for (let b = 0; b < pts.length; b++) if (Math.abs(pts[b] - pts[a]) <= 0.25 * atr) { cnt++; sum += pts[b]; }
    if (cnt < 2) continue; const lv = sum / cnt;
    const inPath = long ? (lv > e + 0.2 * atr && lv <= target + 0.25 * atr) : (lv < e - 0.2 * atr && lv >= target - 0.25 * atr);
    if (inPath) P = true; if (Math.abs(lv - target) <= 0.5 * atr) T = true; }
  return { P, T };
}
// „Wcześniejsze wejście”: konto wchodzi od razu po cenie z aplikacji (jak F), a checklistę tradera używa do prowadzenia pozycji:
// w ciągu `win` świec musi przyjść wybicie szczytu/dołka 2 ostatnich świec przy ≥ minScore punktach – wtedy zostaje (ciągnięcie ½ celu),
// jeśli nie – wychodzi wcześniej na zamknięciu świecy `win` (mała strata albo mały zysk zamiast pełnego stopu).
// mode 'cut' = wyjście bez potwierdzenia; 'be' = bez potwierdzenia stop przesuwa się na wejście (bez wcześniejszego wyjścia).
function earlySim(k, i, atr, lev, long, H, A, minScore, win = 3, mode = 'cut') {
  const n = k.c.length, e = k.c[i], st = lev[1] * atr, tg = lev[0] * atr;
  if (i < 30 || i + 1 >= n) return null;
  let stop = long ? e - st : e + st; const target = long ? e + tg : e - tg, risk = st;
  const lvl = long ? Math.max(k.h[i], k.h[i - 1]) : Math.min(k.l[i], k.l[i - 1]);
  let ok = false, R = null, jj, on = false, best = e;
  const maxJ = Math.min(n - 1, i + 2 * H);
  for (jj = i + 1; jj <= maxJ; jj++) {
    if (long ? k.l[jj] <= stop : k.h[jj] >= stop) { R = on || ok ? (long ? Math.min(stop, k.o[jj]) - e : e - Math.max(stop, k.o[jj])) / risk : -1; if (!on && !ok && mode === 'be' && jj > i + win) R = (long ? Math.min(stop, k.o[jj]) - e : e - Math.max(stop, k.o[jj])) / risk; break; }
    if (long ? k.h[jj] >= target : k.l[jj] <= target) on = true;
    if (!ok && jj <= i + win && (long ? k.h[jj] >= lvl : k.l[jj] <= lvl)) {
      const q = jj - 1; let sc = 0;
      const recent = long ? Math.min(k.l[q], k.l[q - 1]) : Math.max(k.h[q], k.h[q - 1]); let ext = recent;
      for (let m = q - 23; m <= q - 2; m++) ext = long ? Math.min(ext, k.l[m]) : Math.max(ext, k.h[m]);
      if (long ? recent > ext : recent < ext) sc++;
      if (long ? (A.rsi[q] >= 40 && A.rsi[q] <= 75 && A.rsi[q] > A.rsi[q - 2]) : (A.rsi[q] <= 60 && A.rsi[q] >= 25 && A.rsi[q] < A.rsi[q - 2])) sc++;
      if (long ? k.c[q] > A.ema[q] : k.c[q] < A.ema[q]) sc++;
      if (A.vav[q] && k.v[q] >= A.vav[q]) sc++;
      if (A.t4 && A.t4[q] !== null && (long ? A.t4[q] >= 0 : A.t4[q] <= 0)) sc++;
      if (sc >= minScore) ok = true;
    }
    if (!ok && !on && jj === i + win) {
      if (mode === 'cut') { R = (long ? k.c[jj] - e : e - k.c[jj]) / risk; break; }
      if (mode === 'be') stop = long ? Math.max(stop, e) : Math.min(stop, e);
    }
    if (on) { best = long ? Math.max(best, k.h[jj]) : Math.min(best, k.l[jj]);
      const ns = long ? Math.max(e + tg * 0.5, best - risk) : Math.min(e - tg * 0.5, best + risk);
      if (long ? ns > stop : ns < stop) stop = ns; }
    if (!on && jj >= i + H && !(ok)) { R = (long ? k.c[jj] - e : e - k.c[jj]) / risk; break; }
  }
  if (R === null) { jj = Math.min(jj, maxJ); R = (long ? k.c[jj] - e : e - k.c[jj]) / risk; }
  return { R: R - 0.002 * e / risk, bars: jj - i };
}
function traderSim(k, i, atr, lev, long, H, A, minScore, entryMode = 'now', waitBars = 6, trail = null, sw = null) {
  const n = k.c.length, e0 = k.c[i], st = lev[1] * atr, tg = lev[0] * atr;
  const stop = long ? e0 - st : e0 + st, target = long ? e0 + tg : e0 - tg;
  if (i < 30) return null;
  const lvl = long ? Math.max(k.h[i], k.h[i - 1]) : Math.min(k.l[i], k.l[i - 1]);
  for (let j = i + 1; j <= Math.min(n - 1, i + 3); j++) {
    if (long ? k.l[j] <= stop && !(k.h[j] >= lvl && k.o[j] > stop) : k.h[j] >= stop && !(k.l[j] <= lvl && k.o[j] < stop)) return null;
    if (!(long ? k.h[j] >= lvl : k.l[j] <= lvl)) continue;
    const q = j - 1; let sc = 0;
    const recent = long ? Math.min(k.l[q], k.l[q - 1]) : Math.max(k.h[q], k.h[q - 1]); let ext = recent;
    for (let m = q - 23; m <= q - 2; m++) ext = long ? Math.min(ext, k.l[m]) : Math.max(ext, k.h[m]);
    if (long ? recent > ext : recent < ext) sc++;
    if (long ? (A.rsi[q] >= 40 && A.rsi[q] <= 75 && A.rsi[q] > A.rsi[q - 2]) : (A.rsi[q] <= 60 && A.rsi[q] >= 25 && A.rsi[q] < A.rsi[q - 2])) sc++;
    if (long ? k.c[q] > A.ema[q] : k.c[q] < A.ema[q]) sc++;
    if (A.vav[q] && k.v[q] >= A.vav[q]) sc++;
    if (A.t4 && A.t4[q] !== null && (long ? A.t4[q] >= 0 : A.t4[q] <= 0)) sc++;
    if (sw) { const f = sweepAt(k, q, atr, long, A, sw.endsWith('V'));
      if (sw.startsWith('plus') && f.w) sc++;
      if (sw.startsWith('req') && !f.w) return null;
      if (sw.startsWith('block') && f.a) return null; }
    if (sc < minScore) return null;
    let e = long ? Math.max(lvl, k.o[j]) : Math.min(lvl, k.o[j]); let jStart = j;
    if (entryMode !== 'now') {
      // po potwierdzeniu: zlecenie z limitem na korektę, ważne waitBars świec; cel przed wejściem = okazja przepada, stop przed wejściem = brak wejścia
      const lim = entryMode === 'lvl' ? lvl : entryMode === 'sig' ? e0 : (lvl + e0) / 2;
      let f = null;
      for (let m = j; m <= Math.min(n - 1, j + waitBars); m++) {
        if (m > j && (long ? k.l[m] <= stop : k.h[m] >= stop)) break;
        if (m === j ? false : (long ? k.l[m] <= lim : k.h[m] >= lim)) { f = m; break; }
        if (long ? k.h[m] >= target : k.l[m] <= target) break;
      }
      if (f === null) return null;
      e = long ? Math.min(lim, k.o[f]) : Math.max(lim, k.o[f]); jStart = f;
    }
    if (long ? (e >= target || e <= stop) : (e <= target || e >= stop)) return null;
    const risk = Math.abs(e - stop); let R = null, jj; const maxJ = Math.min(n - 1, i + (trail ? 2 * H : H));
    let st2 = stop, best = e, on = false;
    for (jj = jStart; jj <= maxJ; jj++) {
      if (long ? k.l[jj] <= st2 : k.h[jj] >= st2) { R = on ? ((long ? Math.min(st2, k.o[jj]) - e : e - Math.max(st2, k.o[jj])) / risk) : -1; break; }
      if (jj > jStart && (long ? k.h[jj] >= target : k.l[jj] <= target)) {
        if (!trail) { R = Math.abs(target - e) / risk; break; }
        on = true;
      }
      if (on) { best = long ? Math.max(best, k.h[jj]) : Math.min(best, k.l[jj]); const tgD = Math.abs(target - e);
        // 'r1': stop 1R za najlepszą ceną; 'half': co najmniej połowa drogi do celu zabezpieczona, potem 1R za najlepszą
        const ns = trail === 'r1' ? (long ? best - risk : best + risk) : (long ? Math.max(e + tgD * 0.5, best - risk) : Math.min(e - tgD * 0.5, best + risk));
        if (long ? ns > st2 : ns < st2) st2 = ns; }
    }
    if (R === null) { jj = maxJ; R = (long ? k.c[jj] - e : e - k.c[jj]) / risk; }
    return { R: R - 0.002 * e / risk, bars: jj - i, sc };
  }
  return null;
}
async function worker() {
  const H = E.CFG[IV].H; const btcCtx = E.btcContext(workerData.btc);
  // trend BTC (odległość od EMA50 w ATR) w chwili danej świecy coina
  const btcAtFor = k => { let j = 0; return i => { while (j + 1 < btcCtx.t.length && btcCtx.t[j + 1] <= k.t[i]) j++; if (btcCtx.t[j] > k.t[i]) j = 0; return btcCtx.t[j] <= k.t[i] ? btcCtx.v[j][0] : null; }; };
  for (const t of workerData.list) {
    try {
      const k = workerData.kl ? workerData.kl[t.ex + t.sym] : await X.getKlines(t.ex, t.sym, BARS, E.HISTORY);
      if (!k) continue;
      if (k.c.length < MIN_BARS) continue;
      const k4 = IV === '1h' ? await X.getKlines(t.ex, t.sym, '4h', 1200) : null;
      const recs = {};
      const fAt = btcAtFor(k); const btArr = k.t.map((_, i) => fAt(i)); const bAt = i => btArr[i];
      // 17.12.2026: krótki ruch BTC przed wejściem (1 i 4 świece) – pomysł z analizy strat SHORT
      const BK = workerData.btc; let bj = 0; const bRet = (i, h) => { if (!BK || !BK.t) return null; while (bj + 1 < BK.t.length && BK.t[bj + 1] <= k.t[i]) bj++; if (BK.t[bj] > k.t[i]) { bj = 0; return null; } return bj >= h ? BK.c[bj] / BK.c[bj - h] - 1 : null; };
      // nastrój rynku (dla świec dziennych): odsetek coinów nad EMA50 i jego zmiana z 5 dni
      const brCtx = workerData.breadth || null; let brArr = null;
      if (brCtx) { let j = 0; brArr = k.t.map(tt => { while (j + 1 < brCtx.t.length && brCtx.t[j + 1] <= tt) j++; return brCtx.t[j] <= tt ? brCtx.v[j][0] : null; }); }
      const run = (name, Z, raw, l2, lev) => { walk.raw = raw; walk.br = brArr ? (i => brArr[i]) : null;
        const Y = labels(k, raw, H, lev); const lab = Y => { const a = []; for (let i = 0; i < k.c.length - 1 - H; i++) if (Z[i] && Y[i] !== null) a.push(i); return a; };
        const lL = lab(Y.L), lS = lab(Y.S);
        recs[name] = { L: walk(Z, Y.L, lL, H, l2, bAt).map(r => ({ ...r, t: k.t[r.i] })), S: walk(Z, Y.S, lS, H, l2, bAt).map(r => ({ ...r, t: k.t[r.i] })) };
        return { Y, lL, lS };
      };
      if (FH) {
        const f = features(k, btcCtx, k4); const raw = f.raw, n = k.c.length; const cand = [];
        run(PROD, f.Z, raw, 0.3, LEV); const IA = indArrays(k, k4);
        const LM = { L: new Map(recs[PROD].L.map(x => [x.i, x.p - x.prior])), S: new Map(recs[PROD].S.map(x => [x.i, x.p - x.prior])) };
        for (const side of ['L', 'S']) for (const r of recs[PROD][side]) {
          const rw = raw[r.i]; if (!rw || !(rw.atr > 0)) continue;
          const a = tradeSim(k, r.i, rw.atr * SCALE, LEV, side === 'L', H, false), b = tradeSim(k, r.i, rw.atr * SCALE, LEV, side === 'L', H, true);
          const cf = {}; for (const rule of ['break']) { const c = confirmSim(k, r.i, rw.atr * SCALE, LEV, side === 'L', H, rule); cf[rule] = c ? [c.R, k.t[Math.min(r.i + c.bars, n - 1)] + STEP] : null; }
          for (const [nm, em, tr, sw] of [['tr2', 'now', null], ['tTr1', 'now', 'r1'], ['tHalf', 'now', 'half'], ['swPlus', 'now', 'half', 'plus'], ['swReq', 'now', 'half', 'req'], ['swReqV', 'now', 'half', 'reqV'], ['swBlock', 'now', 'half', 'block']]) { const c = traderSim(k, r.i, rw.atr * SCALE, LEV, side === 'L', H, IA, 2, em, 6, tr, sw || null); cf[nm] = c ? [c.R, k.t[Math.min(r.i + c.bars, n - 1)] + STEP] : null; }
          for (const [nm, w, md] of [['eCut3', 3, 'cut'], ['eCut6', 6, 'cut'], ['eBe3', 3, 'be']]) { const c = earlySim(k, r.i, rw.atr * SCALE, LEV, side === 'L', H, IA, 2, w, md); cf[nm] = c ? [c.R, k.t[Math.min(r.i + c.bars, n - 1)] + STEP] : null; }
          for (const [m, sx] of [[1, ''], [1.5, '15']]) { const L2 = [LEV[0], LEV[1] * m];
            for (const [nm, gap, half, lock] of [['Tg05', 0.5, false, 0], ['Tg075', 0.75, false, 0], ['Thalf', 1, true, 0], ['Tlock', 1, false, 1], ['Tlock05', 0.5, false, 1]]) {
              const z = trailVar(k, r.i, rw.atr * SCALE, L2, side === 'L', H, gap, half, lock); cf[nm + sx] = [z.R, k.t[Math.min(r.i + z.bars, n - 1)] + STEP]; } }
          { const lm = LM[side], LIFT = +(process.env.FH_LIFT || 0.08), green = j => { const v = lm.get(j); return v !== undefined && v >= LIFT; };
            for (const [m, nm] of [[1, ''], [1.5, '15']]) { const L2 = [LEV[0], LEV[1] * m];
              const hd = holdSim(k, r.i, rw.atr * SCALE, L2, side === 'L', H, green, false), hx = holdSim(k, r.i, rw.atr * SCALE, L2, side === 'L', H, green, true);
              cf['Hh' + nm] = [hd.R, k.t[Math.min(r.i + hd.bars, n - 1)] + STEP]; cf['Hx' + nm] = [hx.R, k.t[Math.min(r.i + hx.bars, n - 1)] + STEP]; if (hd.held) cf['held' + nm] = 1; } }
          for (const m of [1.25, 1.5, 2]) { const L2 = [LEV[0], LEV[1] * m]; const nm = String(m).replace('.', '');
            const fa = tradeSim(k, r.i, rw.atr * SCALE, L2, side === 'L', H, false), fb = tradeSim(k, r.i, rw.atr * SCALE, L2, side === 'L', H, true);
            cf['F' + nm] = fa ? [fa.R, k.t[Math.min(r.i + fa.bars, n - 1)] + STEP] : null; cf['H' + nm] = fb ? [fb.R, k.t[Math.min(r.i + fb.bars, n - 1)] + STEP] : null; }
          for (const [nm, tr, W, cf0] of [['Fbe', false, 3, 0.5], ['Hbe', true, 3, 0.5], ['Hbe6', true, 6, 0.5], ['Hbe3x', true, 3, 0.3]]) { const z = beSim(k, r.i, rw.atr * SCALE, LEV, side === 'L', H, tr, W, cf0); cf[nm] = z ? [z.R, k.t[Math.min(r.i + z.bars, n - 1)] + STEP] : null; }
          { const oS = side === 'L' ? 'S' : 'L', opp = j => LM[oS].has(j) ? LM[oS].get(j) : null, own = j => LM[side].has(j) ? LM[side].get(j) : null;
            for (const [nm, act, md] of [['Hfc', 'close', 'flip'], ['Hfb', 'be', 'flip'], ['Hoc', 'close', 'own'], ['Hob', 'be', 'own']]) { const z = flipSim(k, r.i, rw.atr * SCALE, LEV, side === 'L', H, true, opp, own, act, md); cf[nm] = z ? [z.R, k.t[Math.min(r.i + z.bars, n - 1)] + STEP] : null; } }
          for (const [nm, fr, W, kr, sp, pr0] of [['Lm33', 0.33, 6, false, false], ['Lm50', 0.5, 6, false, false], ['Lm50w', 0.5, 12, false, false], ['Lm50r', 0.5, 6, true, false], ['Lsup', 0, 6, false, true], ['Lsupr', 0, 6, true, true],
            ...[['P10', [1.0, 0]], ['P15', [1.5, 0]], ['P15h', [1.5, 0.5]], ['P07', [0.7, 0]]].flatMap(([pn, pr]) => [[pn + 's', 0, 6, true, true, pr], [pn + 'm', 0.5, 6, false, false, pr]]),
            ['P00s', 0, 6, true, true, null], ['P00m', 0.5, 6, false, false, null]]) { const z = limSim(k, r.i, rw.atr * SCALE, LEV, side === 'L', H, true, fr, W, kr, sp, pr0 || null); cf[nm] = z ? [z.R, k.t[Math.min(r.i + z.bars, n - 1)] + STEP] : null; }
          const swF = sweepAt(k, r.i, rw.atr * SCALE, side === 'L', IA, false);
          const lvF = levelAt(k, r.i, rw.atr * SCALE, side === 'L', LEV[0]);
          if (!k._rsi) { const c = k.c, m = c.length, rs = new Array(m).fill(50); let g = 0, l = 0; for (let x = 1; x < m; x++) { const d = c[x] - c[x - 1], u = Math.max(d, 0), dn = Math.max(-d, 0); if (x <= 14) { g += u / 14; l += dn / 14; } else { g = (g * 13 + u) / 14; l = (l * 13 + dn) / 14; } if (x >= 14) rs[x] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } k._rsi = rs; }
          const fl = tradeSim(k, r.i, rw.atr * SCALE, LEV, side !== 'L', H, false);
          if (!k._qv) { const per = Math.max(1, Math.round(864e5 / STEP)), m = k.c.length, qa = new Array(m).fill(null); let sq = 0; for (let x = 0; x < m; x++) { sq += k.v[x] * k.c[x]; if (x >= per) sq -= k.v[x - per] * k.c[x - per]; if (x >= per - 1) qa[x] = sq; } k._qv = qa; }
          const i0 = r.i, mom = i0 >= 24 ? (k.c[i0] - k.c[i0 - 24]) / rw.atr : 0; let hh = -Infinity, ll = Infinity; for (let j = Math.max(0, i0 - 20); j < i0; j++) { if (k.h[j] > hh) hh = k.h[j]; if (k.l[j] < ll) ll = k.l[j]; }
          const sig = { tr: rw.trend, sl: rw.slope, vr: rw.volRatio, by: rw.buy, cvd: rw.cvd, rg: rw.range, mom, atrp: rw.atr / k.c[i0] * 100, brk: k.c[i0] > hh ? 1 : k.c[i0] < ll ? -1 : 0, ...(() => { const z = patternsAt(k, i0, rw.atr); return { pT: z.top, pB: z.bot, eng: z.eng }; })(), ...(() => { if (!k._e20) { const a = 2 / 21, e = [k.c[0]]; for (let j = 1; j < k.c.length; j++) e.push(e[j - 1] + a * (k.c[j] - e[j - 1])); k._e20 = e; } const e = k._e20; return { eDn: i0 >= 6 && k.c[i0] < e[i0] && e[i0] < e[i0 - 6], eUp: i0 >= 6 && k.c[i0] > e[i0] && e[i0] > e[i0 - 6] }; })() };
          { let hi = -Infinity, lo = Infinity; for (let q = Math.max(0, r.i - 19); q <= r.i; q++) { hi = Math.max(hi, k.h[q]); lo = Math.min(lo, k.l[q]); } sig.pos20 = hi > lo ? (k.c[r.i] - lo) / (hi - lo) : 0.5; }
          sig.b1 = bRet(r.i, 1); sig.b4 = bRet(r.i, 4);
          cand.push({ ...sig, qv: k._qv[r.i], side, btc: btArr[r.i], swW: swF.w, swA: swF.a, lvP: lvF.P, lvT: lvF.T, rsi: k._rsi[r.i], RFf: fl.R, eFf: k.t[Math.min(r.i + fl.bars, n - 1)] + STEP, t: k.t[r.i] + STEP, p: r.p, prior: r.prior, rskill: r.rskill, sf: a.stopFrac, RF: a.R, RH: b.R, eF: k.t[Math.min(r.i + a.bars, n - 1)] + STEP, eH: k.t[Math.min(r.i + b.bars, n - 1)] + STEP, cf });
        }
        parentPort.postMessage({ coin: t.ex + ':' + t.base, recs: { fh: cand }, pool: null }); continue;
      }
      if (EACCT) {
        const f = features(k, btcCtx, k4); const raw = f.raw, n = k.c.length; const cand = [];
        for (const ly of ['big', 'equal', 'safe']) {
          run(PROD + '|' + ly, f.Z, raw, 0.3, LEVS[ly]);
          for (const side of ['L', 'S']) for (const r of recs[PROD + '|' + ly][side]) {
            const rw = raw[r.i]; if (!rw || !(rw.atr > 0)) continue;
            const tr = tradeSim(k, r.i, rw.atr * SCALE, LEVS[ly], side === 'L', H, ly === 'big');
            cand.push({ type: '24h', ly, side, t: k.t[r.i] + 36e5, p: r.p, prior: r.prior, rskill: r.rskill, R: tr.R, stopFrac: tr.stopFrac, tEnd: k.t[Math.min(r.i + tr.bars, n - 1)] + 36e5 });
          }
          delete recs[PROD + '|' + ly];
        }
        try {
          const kd = await X.getKlines(t.ex, t.sym, '1d', E.HISTORY);
          if (kd && kd.c.length > 120) {
            const fd = features(kd);
            for (const x of trendTrades(kd, fd.raw, 14, { N: 55, m: 3 })) cand.push({ type: 'wybicie', side: x.side, t: x.t + 864e5, tEnd: x.t + (x.bars + 1) * 864e5, R: x.r });
            for (const x of pullTrades(kd, fd.raw, 14, { exit: 'trail', m: 2 })) cand.push({ type: 'odbicie', side: x.side, t: x.t + 864e5, tEnd: x.t + (x.bars + 1) * 864e5, R: x.r });
          }
        } catch (e) { }
        parentPort.postMessage({ coin: t.ex + ':' + t.base, recs: { e: cand }, pool: null }); continue;
      }
      if (PULL) {
        const f = features(k); const trades = [];
        for (const [vn, P] of Object.entries(PULL_VARIANTS)) for (const x of pullTrades(k, f.raw, H, P)) trades.push({ ...x, v: vn });
        parentPort.postMessage({ coin: t.ex + ':' + t.base, recs: { rev: trades }, pool: null }); continue;
      }
      if (PUMP) {
        const f = features(k); const trades = []; const W = BARS === '1d' ? 60 : BARS === '4h' ? 180 : 360;
        let jb = 0; const btcAt = tt => { while (jb + 1 < btcCtx.t.length && btcCtx.t[jb + 1] <= tt) jb++; if (btcCtx.t[jb] > tt) jb = 0; return btcCtx.t[jb] <= tt ? btcCtx.v[jb][0] : null; };
        for (const [vn, P] of Object.entries(PUMP_VARIANTS)) { jb = 0; for (const x of pumpTrades(k, f.raw, H, P, W, btcAt)) trades.push({ ...x, v: vn }); }
        parentPort.postMessage({ coin: t.ex + ':' + t.base, recs: { rev: trades }, pool: null }); continue;
      }
      if (TREND) {
        const f = features(k); const trades = [];
        for (const [vn, P] of Object.entries(TREND_VARIANTS)) for (const x of trendTrades(k, f.raw, H, P)) trades.push({ ...x, v: vn });
        parentPort.postMessage({ coin: t.ex + ':' + t.base, recs: { rev: trades }, pool: null }); continue;
      }
      if (REV) {
        const f = features(k); const raw = f.raw, n = k.c.length, sma10 = new Array(n).fill(null);
        for (let i = 9; i < n; i++) { let a = 0; for (let j = i - 9; j <= i; j++) a += k.c[j]; sma10[i] = a / 10; }
        const trades = [];
        for (const [vn, P] of Object.entries(REV_VARIANTS)) { let busy = -1;
        for (let i = 60; i < n - H; i++) { // reguła bez uczenia – cała dostępna historia
          if (i <= busy) continue;
          const sg = reversalAt(k, raw, sma10, i, P); if (!sg) continue;
          const e = k.c[i], L = sg.side === 'L', up = L ? e + sg.tgt : e + sg.stop, dn = L ? e - sg.stop : e - sg.tgt;
          let res = null, j;
          for (j = i + 1; j <= i + H; j++) { const hu = k.h[j] >= up, hd = k.l[j] <= dn; if (hu && hd) { res = -1; break; } if (L ? hu : hd) { res = sg.tgt / sg.stop; break; } if (L ? hd : hu) { res = -1; break; } }
          if (res === null) { j = i + H; res = (L ? k.c[j] - e : e - k.c[j]) / sg.stop; }
          trades.push({ v: vn, t: k.t[i], side: sg.side, r: res - 0.002 * e / sg.stop, rr: sg.tgt / sg.stop }); busy = j;
        } }
        parentPort.postMessage({ coin: t.ex + ':' + t.base, recs: { rev: trades }, pool: null }); continue;
      }
      if (EXITS) {
        const f = IV === '1h' ? features(k, btcCtx, k4) : features(k, btcCtx);
        run(PROD, f.Z, f.raw, 0.3, LEVS.big);
        for (const side of ['L', 'S']) for (const r of recs[PROD][side]) { const rw = f.raw[r.i]; r.ex = rw ? exitsAt(k, r.i, rw.atr * SCALE, side === 'L', H) : null; if (r.ex) { r.cost = r.ex.cost; r.gross = r.ex.gross; r.bars = r.ex.bars; r.sf = r.ex.sf; r.alt = r.ex.alt; r.ex = [...r.ex]; } }
        parentPort.postMessage({ coin: t.ex + ':' + t.base, recs, pool: null }); continue;
      }
      if (AUTO) {
        const ctxOf = { base: [k], btc: [k, btcCtx], mtfbtc: [k, btcCtx, k4] };
        const names = IV === '30d' ? ['base', 'btc'] : [PROD];
        for (const nm of names) { const f = features(...ctxOf[nm]); for (const ly of ['big', 'equal', 'safe']) run(nm + '|' + ly, f.Z, f.raw, 0.3, LEVS[ly]); }
        parentPort.postMessage({ coin: t.ex + ':' + t.base, recs, pool: null }); continue;
      }
      const base = features(k); const b = run('base', base.Z, base.raw, 0.3);
      const fb = features(k, btcCtx); run('btc', fb.Z, fb.raw, 0.3);
      if (brCtx) {
        const fbr = features(k, brCtx); run('breadth', fbr.Z, fbr.raw, 0.3);
        const both = { t: btcCtx.t, v: btcCtx.v.map((v, i) => { const tt = btcCtx.t[i]; let lo = 0, hi = brCtx.t.length - 1, j = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (brCtx.t[m] <= tt) { j = m; lo = m + 1; } else hi = m - 1; } return j >= 0 ? [...v, ...brCtx.v[j]] : null; }) };
        both.t = both.t.filter((_, i) => both.v[i]); both.v = both.v.filter(Boolean);
        const fbb = features(k, both); run('btcbreadth', fbb.Z, fbb.raw, 0.3);
      }
      if (BARS === '1d') { try { const ext = extCtx(k, workerData.btc, btcCtx); if (ext.t.length > 300) { const fe = features(k, ext); run('btcext', fe.Z, fe.raw, 0.3); } } catch (e) { } }
      if (BARS !== '1d' && workerData.btcD) {
        try {
          const kd = await X.getKlines(t.ex, t.sym, '1d', E.HISTORY);
          const cx = E.withDailyExt(btcCtx, kd, workerData.btcD);
          if (cx !== btcCtx) {
            if (k4) { const f = features(k, cx, k4); run('mtfbtcext', f.Z, f.raw, 0.3); }
            else { const f = features(k, cx); run('btcext', f.Z, f.raw, 0.3); }
          }
        } catch (e) { }
      }
      if (k4) { const fm = features(k, null, k4); run('mtf', fm.Z, fm.raw, 0.3); const fmb = features(k, btcCtx, k4); run('mtfbtc', fmb.Z, fmb.raw, 0.3); }
      // dane do modelu wspólnego (wszystkie coiny razem)
      const pool = { t: [], Z: [], L: [], S: [] };
      for (let i = 0; i < k.c.length - 1 - H; i++) if (base.Z[i] && b.Y.L[i] !== null && b.Y.S[i] !== null) { pool.t.push(k.t[i]); pool.Z.push(base.Z[i]); pool.L.push(b.Y.L[i]); pool.S.push(b.Y.S[i]); }
      parentPort.postMessage({ coin: t.ex + ':' + t.base, recs, pool });
    } catch (e) { }
  }
}

// ---------- Główny wątek ----------
function pooledPreds(coins, H) {
  // model wspólny: co 200 świec douczany na danych WSZYSTKICH coinów sprzed chwili t−H
  const all = []; coins.forEach((c, ci) => c.pool.t.forEach((t, j) => all.push({ ci, t, z: c.pool.Z[j], L: c.pool.L[j], S: c.pool.S[j] })));
  all.sort((a, b) => a.t - b.t);
  const tMax = all[all.length - 1].t; const tStart = tMax - VALID_N * STEP;
  const res = coins.map(() => ({ L: [], S: [] }));
  for (const side of ['L', 'S']) {
    let model = null; const rng = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
    for (let T = tStart; T <= tMax; T += REFIT * STEP) {
      let train = all.filter(r => r.t <= T - H * STEP);
      if (train.length > 40000) train = train.filter(() => rng() < 40000 / train.length);
      const Z = train.map(r => r.z), Y = train.map(r => r[side]);
      model = I.fitModel(Z, Y, Z.map((_, i) => i), model && model.W, 0.3);
      for (const r of all) if (r.t >= T && r.t < T + REFIT * STEP) {
        const p = I.predictP(model, r.z);
        res[r.ci][side].push({ t: r.t, p: p[0], y: r[side] });
      }
    }
  }
  // prior coina: częstość z jego przeszłości; skill per coin – narastająco z wcześniejszych predykcji
  coins.forEach((c, ci) => {
    for (const side of ['L', 'S']) {
      const lab = c.pool.t.map((t, j) => ({ t, y: c.pool[side][j] })).sort((x, y) => x.t - y.t);
      let bm = 0, bb = 0, n = 0, ptr = 0, cw = 0, cnt = 0;
      res[ci][side] = res[ci][side].sort((a, b) => a.t - b.t).map(r => {
        while (ptr < lab.length && lab[ptr].t <= r.t - H * STEP) { cnt++; if (lab[ptr].y === 1) cw++; ptr++; }
        const prior = cnt ? cw / cnt : 0.33;
        const rskill = n >= 100 && bb > 0 ? 1 - bm / bb : null;
        bm += (r.p - (r.y === 1 ? 1 : 0)) ** 2; bb += (prior - (r.y === 1 ? 1 : 0)) ** 2; n++;
        return { ...r, prior, rskill };
      });
    }
  });
  return res;
}

function simulate(coinRecs, rule, H) {
  // coinRecs: [{ coin, L:[{t,p,prior,y,rskill}], S:[...] }]
  const byT = new Map();
  for (const c of coinRecs) for (const side of ['L', 'S']) for (const r of c[side]) {
    if (!byT.has(r.t)) byT.set(r.t, new Map());
    const m = byT.get(r.t); const prev = m.get(c.coin);
    const cand = { coin: c.coin, side, ...r, lift: r.p - r.prior };
    const ok = x => x.rskill !== null && x.rskill > 0;
    // jak w aplikacji: mocniejszy scenariusz coina, sprawdzony ma pierwszeństwo
    if (!prev || (ok(cand) && !ok(prev)) || (ok(cand) === ok(prev) && cand.p > prev.p)) m.set(c.coin, cand);
  }
  const times = [...byT.keys()].sort((a, b) => a - b);
  const blocked = new Map(); let win = 0, loss = 0, none = 0;
  for (const t of times) {
    let cands = [...byT.get(t).values()].filter(x => rule.filter(x));
    cands.sort(rule.sort);
    let taken = 0;
    for (const x of cands) {
      if (taken >= rule.top) break;
      const key = x.coin + x.side; if ((blocked.get(key) || 0) > t) continue;
      blocked.set(key, t + H * STEP); taken++;
      if (x.y === 1) win++; else if (x.y === -1) loss++; else none++;
    }
  }
  const n = win + loss + none;
  return { n, hit: win + loss ? win / (win + loss) : 0, avgR: n ? (RW * win - loss) / n : 0 };
}

// Kalibracja walk-forward: p' = sigmoid(a·logit(p) + b·logit(prior) + c), dopasowana na wspólnych
// scenariuszach wszystkich coinów, których wynik był już znany (t ≤ chwila − H). Uczy model, ile jego procent jest wart.
function calibrate(cr, H) {
  const lg = x => { const q = Math.min(0.99, Math.max(0.01, x)); return Math.log(q / (1 - q)); };
  const all = []; for (const c of cr) for (const side of ['L', 'S']) for (const r of c[side]) all.push(r);
  all.sort((a, b) => a.t - b.t);
  const map = new Map(); let w = [1, 0, 0];
  const fit = tr => { // kilka kroków Newtona na regresji logistycznej (3 parametry, lekka regularizacja do [1,0,0])
    let W = [1, 0, 0];
    for (let it = 0; it < 15; it++) {
      const g = [0, 0, 0], Hm = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(r => r.map(v => v * 5));
      for (let d = 0; d < 3; d++) g[d] = 5 * (W[d] - [1, 0, 0][d]);
      for (const r of tr) { const x = [lg(r.p), lg(r.prior), 1]; const z = W[0] * x[0] + W[1] * x[1] + W[2]; const q = 1 / (1 + Math.exp(-z)); const y = r.y === 1 ? 1 : 0;
        for (let a = 0; a < 3; a++) { g[a] += (q - y) * x[a]; for (let b = 0; b < 3; b++) Hm[a][b] += q * (1 - q) * x[a] * x[b]; } }
      // rozwiązanie 3×3
      const A = Hm.map((r, i) => [...r, g[i]]);
      for (let i = 0; i < 3; i++) { let m = i; for (let k = i + 1; k < 3; k++) if (Math.abs(A[k][i]) > Math.abs(A[m][i])) m = k; [A[i], A[m]] = [A[m], A[i]];
        for (let k = 0; k < 3; k++) if (k !== i) { const f = A[k][i] / A[i][i]; for (let j = i; j < 4; j++) A[k][j] -= f * A[i][j]; } }
      const step = A.map((r, i) => r[3] / r[i]); W = W.map((v, i) => v - step[i]);
    }
    return W;
  };
  let ptr = 0; const tStart = all.length ? all[0].t : 0; let nextFit = tStart;
  for (let i = 0; i < all.length; i++) {
    const r = all[i];
    if (r.t >= nextFit) {
      const tr = []; for (const x of all) { if (x.t > r.t - H * STEP) break; tr.push(x); }
      w = tr.length >= 1000 ? fit(tr.length > 20000 ? tr.slice(-20000) : tr) : [1, 0, 0];
      nextFit = r.t + REFIT * STEP;
    }
    const z = w[0] * lg(r.p) + w[1] * lg(r.prior) + w[2];
    map.set(r, 1 / (1 + Math.exp(-z)));
  }
  return cr.map(c => ({ coin: c.coin, L: c.L.map(r => ({ ...r, p: map.get(r) })), S: c.S.map(r => ({ ...r, p: map.get(r) })) }));
}

async function main() {
  const t0 = Date.now(); const H = E.CFG[IV].H;
  const bn = (await X.binanceTickers()).filter(t => t.qv >= 3e6).sort((a, b) => b.qv - a.qv).slice(0, N_BINANCE);
  const onB = new Set(bn.map(t => E.cleanBase(t.base)));
  let bx = [];
  try { bx = (await X.bingxTickers()).filter(t => t.qv >= 5e5 && !onB.has(E.cleanBase(t.base))).sort((a, b) => b.qv - a.qv).slice(0, N_BINGX); } catch (e) { }
  const list = [...bn, ...bx];
  const btc = await X.binanceKlines('BTCUSDT', BARS, E.HISTORY);
  const btcD = BARS === '1d' ? null : await X.binanceKlines('BTCUSDT', '1d', E.HISTORY);
  // świece dzienne: pobieramy wszystko od razu i liczymy nastrój rynku (odsetek coinów nad EMA50)
  let kl = null, breadth = null;
  if (BARS === '1d') {
    kl = {}; for (const t of list) { try { kl[t.ex + t.sym] = await X.getKlines(t.ex, t.sym, '1d', E.HISTORY); } catch (e) { } }
    const days = new Map();
    for (const k of Object.values(kl)) {
      if (!k || k.c.length < 60) continue;
      let e = k.c[0]; const a = 2 / 51;
      for (let i = 0; i < k.c.length; i++) { e = i ? a * k.c[i] + (1 - a) * e : e; if (i < 50) continue; const d = days.get(k.t[i]) || [0, 0]; d[0] += k.c[i] > e ? 1 : 0; d[1]++; days.set(k.t[i], d); }
    }
    const need = Math.min(15, Math.ceil(Object.keys(kl).length / 2));
    const ts = [...days.keys()].filter(t => days.get(t)[1] >= need).sort((a, b) => a - b);
    const br = ts.map(t => days.get(t)[0] / days.get(t)[1]);
    breadth = { t: ts.slice(5), v: br.slice(5).map((b, i) => [b - 0.5, b - br[i]]) };
    if (breadth.t.length < 100) breadth = null;
    console.log(`Nastrój rynku: ${ts.length} dni${br.length ? `, teraz ${(br[br.length - 1] * 100).toFixed(0)}% coinów nad EMA50` : ''}`);
  }
  console.log(`Horyzont ${IV} (H=${H}) · coinów: ${list.length}`);
  const T = Math.max(1, Math.min(4, os.cpus().length));
  const shards = Array.from({ length: T }, () => []); list.forEach((t, i) => shards[i % T].push(t));
  const coins = [];
  await Promise.all(shards.map(sh => new Promise(res => {
    const w = new Worker(__filename, { workerData: { list: sh, btc, btcD, kl: kl ? Object.fromEntries(sh.map(t => [t.ex + t.sym, kl[t.ex + t.sym]])) : null, breadth } });
    w.on('message', m => coins.push(m)); w.on('exit', res); w.on('error', e => { console.log('wątek:', e.message); res(); });
  })));
  console.log(`Policzone coiny: ${coins.length} (${((Date.now() - t0) / 60000).toFixed(1)} min)`);

  if (AUTO) return autoReport(coins, H, t0);
  if (FH) {
    const liftMin = +(process.env.FH_LIFT || 0.08), MINSTOP = (E.MIN_STOP_PCT || 1.3) / 100, TOPN = +(process.env.FH_TOP || 10);
    const byT = new Map();
    for (const c of coins) for (const x of c.recs.fh || []) {
      const lift = x.p - x.prior;
      if (!(x.rskill !== null && x.rskill >= 0.01 && x.p > BE + 0.02 && lift >= liftMin && x.sf >= MINSTOP)) continue;
      if (!byT.has(x.t)) byT.set(x.t, new Map()); const m = byT.get(x.t), prev = m.get(c.coin);
      if (!prev || lift > prev.lift) m.set(c.coin, { ...x, lift, coin: c.coin });
    }
    // sposoby sortowania TOP 10: lift = przewaga nad normą (jak teraz), ev = oczekiwany wynik po kosztach, evb = ev z karą za grę pod prąd BTC
    const slipT = q => !(q > 0) ? 0.002 : q >= 50e6 ? 0.0005 : q >= 10e6 ? 0.001 : q >= 2e6 ? 0.002 : 0.004;
    const RR = (1 - BE) / BE;
    const evNet = x => x.p * RR - (1 - x.p) - 2 * slipT(x.qv) / Math.max(x.sf, 1e-4);
    const against = x => x.btc != null && (x.side === 'L' ? x.btc < -0.5 : x.btc > 0.5);
    const SCORE = { lift: x => x.lift, ev: evNet, evb: x => evNet(x) - (against(x) ? 0.3 : 0) };
    const pickBy = key => { const out = []; const blocked = new Map();
      for (const t of [...byT.keys()].sort((a, b) => a - b)) { let n = 0;
        for (const x of [...byT.get(t).values()].sort((a, b) => SCORE[key](b) - SCORE[key](a))) { if (n >= TOPN) break; const k2 = x.coin + x.side; if ((blocked.get(k2) || 0) > t) continue; blocked.set(k2, t + H * STEP); n++; out.push(x); } }
      return out; };
    const picks = pickBy('lift');
    const atrv = picks.map(x => x.atrp).filter(v => v != null && isFinite(v)).sort((p, q) => p - q), ATRP_Q = atrv.length ? atrv[Math.floor(0.2 * (atrv.length - 1))] : 0;
    const NOLIM = process.env.SECTION === 'DUMP'; // 17.12.2026: zrzut wszystkich scenariuszy (bez limitów portfela) do wspólnej symulacji konta W
    const fhSim = (P, which, from, to, perHour = 0, maxDir = 0) => {
      const ev = P.filter(x => x.t >= from && x.t <= to).sort((a, b) => a.t - b.t);
      let bal = 1000, open = [], day = '', dayStart = bal, halted = false, peak = bal, dd = 0; const trades = [], curve = [[from, bal]];
      const closeUntil = t => { open.sort((a, b) => a.end - b.end); while (open.length && open[0].end <= t) { const o = open.shift(); bal += o.risk * o.R; trades.push(o); curve.push([o.end, bal]); peak = Math.max(peak, bal); dd = Math.max(dd, (peak - bal) / peak); } };
      for (const x of ev) {
        closeUntil(x.t);
        const d = new Date(x.t + 36e5).toISOString().slice(0, 10); if (d !== day) { day = d; dayStart = bal; halted = false; }
        if (!halted && (dayStart - bal) / dayStart >= 0.06) halted = true;
        if (!NOLIM && (halted || open.length >= 10 || open.some(o => o.coin === x.coin))) continue;
        // ograniczenie korelacji: maks. perHour nowych pozycji w tym samym kierunku w ciągu godziny, maks. maxDir otwartych w jednym kierunku
        if (perHour && open.filter(o => o.side === x.side && x.t - o.t < 36e5).length + trades.filter(o => o.side === x.side && x.t - o.t < 36e5).length >= perHour) continue;
        if (maxDir && open.filter(o => o.side === x.side).length >= maxDir) continue;
        if (!NOLIM && open.reduce((a, o) => a + o.risk, 0) + bal * 0.01 > bal * 0.10) continue;
        let R, end; let side = x.side;
        const [wb, wm] = which.split('|'); const isRsi = wm && /^[sf]\d+$/.test(wm); const thr = isRsi ? +wm.slice(1) : 0;
        const fl = (wm || '').split('+');
        if (fl.includes('SW') && !x.swW) continue;
        if (fl.includes('SA') && x.swA) continue;
        if (fl.includes('LP') && x.lvP) continue;
        if (fl.includes('LT') && x.lvT) continue;
        { const bm = (key, th) => { const v = x[key]; return v !== null && v !== undefined && (x.side === 'S' ? v >= th : v <= -th); };
          if (fl.includes('BM1') && bm('b1', 0.005)) continue; if (fl.includes('BM4') && bm('b4', 0.01)) continue; if (fl.includes('BM4s') && bm('b4', 0.005)) continue; if (fl.includes('BM4x') && bm('b4', 0.02)) continue; }
        // 17.12.2026 (POWER SHORT na wsparciu): bez SHORT przy dole zakresu 20 świec i bez LONG przy górze
        if (fl.includes('NEDGE25') && x.pos20 !== undefined && (x.side === 'S' ? x.pos20 <= 0.25 : x.pos20 >= 0.75)) continue;
        else if (fl.includes('NEDGE') && !fl.includes('NEDGE25') && x.pos20 !== undefined && (x.side === 'S' ? x.pos20 <= 0.15 : x.pos20 >= 0.85)) continue;
        if (fl.includes('BT') && x.btc != null && (x.side === 'L' ? x.btc < -0.5 : x.btc > 0.5)) continue;
        if (fl.includes('BT0') && x.btc != null && (x.side === 'L' ? x.btc < 0 : x.btc > 0)) continue;
        if (fl.includes('BL') && x.side === 'L' && !(x.btc != null && x.btc > 0)) continue;   // LONG tylko gdy BTC nad EMA50
        if (fl.includes('BL5') && x.side === 'L' && !(x.btc != null && x.btc > 0.5)) continue; // LONG tylko gdy BTC wyraźnie nad EMA50
        if (fl.includes('NL') && x.side === 'L') continue;
        if (fl.includes('NS') && x.side === 'S') continue; // bez SHORT-ów (tylko LONG)
        if (fl.includes('BTA') && x.btc != null && (x.side === 'L' ? x.btc < -0.5 : x.btc > 0.5)) continue;   // odrzuć wyraźnie pod prąd BTC
        if (fl.includes('BTW') && !(x.btc != null && (x.side === 'L' ? x.btc > 0.5 : x.btc < -0.5))) continue; // tylko wyraźnie z trendem BTC
        if (fl.includes('NE') && (x.side === 'L' ? x.eDn : x.eUp)) continue;   // nie wchodzić, gdy cena jest po złej stronie EMA20, która idzie przeciw (kanał przeciw scenariuszowi)
        if (fl.includes('NV') && !(x.atrp >= ATRP_Q)) continue;   // bez coinów o najmniejszej zmienności (dolne 20% zielonych scenariuszy)
        if (fl.includes('V2') && !(x.qv >= 2e6)) continue;    // minimalny obrót coina (24 godz., w chwili sygnału)
        if (fl.includes('V5') && !(x.qv >= 5e6)) continue;
        if (fl.includes('V10') && !(x.qv >= 10e6)) continue;
        if (fl.includes('V25') && !(x.qv >= 25e6)) continue;
        if (fl.includes('V50') && !(x.qv >= 50e6)) continue;                                    // bez LONG-ów
        if (fl.includes('L8') && !(x.lift >= 0.08)) continue;
        if (fl.includes('L10') && !(x.lift >= 0.10)) continue;
        if (fl.includes('OK') && !VEN_OK(x.coin, 'okx')) continue;
        if (fl.includes('KR') && !VEN_OK(x.coin, 'kraken')) continue;
        const extreme = isRsi && ((x.side === 'S' && x.rsi < thr) || (x.side === 'L' && x.rsi > 100 - thr));
        if (extreme && wm[0] === 's') continue;
        if (extreme && wm[0] === 'f') { R = x.RFf; end = x.eFf; side = x.side === 'L' ? 'S' : 'L'; }
        else if (wb === 'F') { R = x.RF; end = x.eF; } else if (wb === 'H') { R = x.RH; end = x.eH; }
        else { const c = x.cf && x.cf[wb]; if (!c) continue; R = c[0]; end = c[1]; }
        if (fl.includes('SL')) { const q = x.qv, tier = !(q > 0) ? 0.002 : q >= 50e6 ? 0.0005 : q >= 10e6 ? 0.001 : q >= 2e6 ? 0.002 : 0.004; R -= 2 * tier / Math.max(x.sf, 1e-4); } // poślizg na wejściu i wyjściu, w R
        open.push({ coin: x.coin, side, R, end, risk: bal * 0.01, t: x.t });
      }
      closeUntil(Infinity);
      const months = (to - from) / (30 * 864e5), mret = [];
      for (let m0 = from; m0 + 30 * 864e5 <= to + 864e5; m0 += 30 * 864e5) {
        const at = tt => { let v = 1000; for (const [ct, b] of curve) { if (ct <= tt) v = b; else break; } return v; };
        mret.push((at(m0 + 30 * 864e5) / at(m0) - 1) * 100);
      }
      const w = trades.filter(o => o.R > 0).length, avR = trades.reduce((a, o) => a + o.R, 0) / (trades.length || 1);
      const geo = (Math.pow(bal / 1000, 1 / months) - 1) * 100;
      const tL = trades.filter(o => o.side === 'L'), tS = trades.filter(o => o.side === 'S');
      return { trades, n: trades.length, win: w / (trades.length || 1), avR, bal, geo, dd: dd * 100, months, mret, nL: tL.length, rL: tL.reduce((q, o) => q + o.R, 0), nS: tS.length, rS: tS.reduce((q, o) => q + o.R, 0) };
    };
    const from = Math.min(...picks.map(x => x.t)), to = Math.max(...picks.map(x => x.t));



    // ---- EMA20: nie wchodzić, gdy cena po złej stronie EMA20, a EMA20 idzie przeciw scenariuszowi ----
    {
      const LBe = IV === '1h' ? 'Lsupr' : 'Lm50', half = (from + to) / 2;
      const ag = x => x.side === 'L' ? x.eDn : x.eUp;
      const G = picks.filter(x => x.t >= from && x.t <= to), A = G.filter(ag);
      const av = (g, k) => g.length ? g.reduce((a, x) => a + (x[k] ?? 0), 0) / g.length : 0;
      console.log(`EMA ${IV}: zielonych ${G.length}, z czego przy EMA20 przeciw ${A.length} (${(A.length / (G.length || 1) * 100).toFixed(0)}%) · śr. R 2:1: przeciw ${av(A, 'RF').toFixed(2)} vs reszta ${av(G.filter(x => !ag(x)), 'RF').toFixed(2)} · trafione 2:1: ${(A.filter(x => x.RF > 0).length / (A.length || 1) * 100).toFixed(0)}% vs ${(G.filter(x => !ag(x) && x.RF > 0).length / ((G.length - A.length) || 1) * 100).toFixed(0)}%`);
      for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, half], ['2. połowa', half, to], ['ost. 60 dni', to - 60 * 864e5, to]]) for (const [ex, exn] of [[LBe + '|LT', 'boty'], ['F|', 'aplikacja 2:1']]) for (const f of ['', '+NE']) {
        const w = (ex + f + '+SL').replace('|+', '|'), r = fhSim(picks, w, a, b, 2, 0);
        console.log(`EMA ${lbl.padEnd(11)} ${exn.padEnd(14)} ${f ? 'bez wejść przy EMA20 przeciw' : 'jak teraz                   '} (z poślizgiem): ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · suma ${(r.avR * r.n) >= 0 ? '+' : ''}${(r.avR * r.n).toFixed(1)}R · maks. spadek ${r.dd.toFixed(1)}%`);
      }
    }
    if (process.env.SECTION === 'EMA') return;
    // ---- MIESIĄCE: wynik miesiąc po miesiącu (R wg miesiąca zamknięcia) ----
    {
      const LBm = IV === '1h' ? 'Lsupr' : 'Lm50';
      for (const [w, nm] of [[LBm + '|LT+SL', 'boty (limit + ciągnięcie), z poślizgiem'], ['F|+SL', 'aplikacja (od razu, cel 2:1), z poślizgiem'], [LBm + '|LT+BTW+NV+V5+SL', 'boty, wersja wąska (BTC + zmienność + obrót), z poślizgiem']]) {
        const r = fhSim(picks, w.replace('|+', '|'), from, to, 2, 0), m = {};
        for (const o of r.trades) { const k = new Date(o.end).toISOString().slice(0, 7); m[k] = (m[k] || 0) + o.R; }
        const ks = Object.keys(m).sort();
        console.log(`MON ${IV} ${nm}: ${ks.map(k => k + ' ' + (m[k] >= 0 ? '+' : '') + m[k].toFixed(1)).join(' | ')}`);
      }
    }
    if (process.env.SECTION === 'MON') return;
    // ---- FORMACJE: czy klasyczne formacje poprawiają scenariusze (z formacją w stronę scenariusza / przeciw / bez) ----
    {
      const all = []; for (const c of coins) for (const x of c.recs.fh || []) if (x.RF != null && x.t >= from && x.t <= to && x.sf >= MINSTOP) all.push(x);
      const half = (from + to) / 2;
      const st = (g, key) => { const n = g.length; if (!n) return { n: 0, h: 0, r: 0 }; let h = 0, r = 0; for (const x of g) { const v = x[key] ?? 0; h += v > 0 ? 1 : 0; r += v; } return { n, h: h / n, r: r / n }; };
      const fmt = z => `${String(z.n).padStart(6)} · ${(z.h * 100).toFixed(0).padStart(2)}% · ${z.r >= 0 ? '+' : ''}${z.r.toFixed(2)}R`;
      const fam = { dt: 'podwójny szczyt/dno', tt: 'potrójny szczyt/dno', hs: 'głowa z ramionami (i odwrócona)' };
      for (const [grp, gf] of [['wszystkie scenariusze', () => true], ['zielone (przewaga ≥ 8 pkt, > próg)', x => x.p - x.prior >= 0.08 && x.p > 1 / 3 + 0.02]]) {
        console.log(`\nPAT ===== ${grp} (${IV}) · kolumny: liczba · trafione 2:1 · śr. R sztywny 2:1 | śr. R z ciągnięciem · 1. połowa / 2. połowa`);
        const G = all.filter(gf);
        const row = (nm, f) => { const A = G.filter(f), A1 = A.filter(x => x.t < half), A2 = A.filter(x => x.t >= half);
          console.log(`PAT ${nm.padEnd(46)} ${fmt(st(A, 'RF'))} | ciągn. ${st(A, 'RH').r >= 0 ? '+' : ''}${st(A, 'RH').r.toFixed(2)}R · poł.: ${st(A1, 'RF').r.toFixed(2)} / ${st(A2, 'RF').r.toFixed(2)} (n ${A1.length}/${A2.length})`); };
        row('wszystkie w grupie', () => true);
        row('bez żadnej formacji', x => !x.pT && !x.pB && !x.eng);
        for (const f of ['dt', 'tt', 'hs']) for (const sfx of ['f', 'b']) {
          const lab = sfx === 'f' ? 'formuje się' : 'świeże wybicie szyi';
          row(`${fam[f]} · ${lab} · ZGODNA`, x => (x.side === 'S' ? x.pT : x.pB) === f + '-' + sfx);
          row(`${fam[f]} · ${lab} · PRZECIW`, x => (x.side === 'S' ? x.pB : x.pT) === f + '-' + sfx);
        }
        row('dowolna formacja szczytu/dna · ZGODNA', x => !!(x.side === 'S' ? x.pT : x.pB));
        row('dowolna formacja szczytu/dna · PRZECIW', x => !!(x.side === 'S' ? x.pB : x.pT));
        row('wybicie szyi (dowolne) · ZGODNE', x => /-b$/.test((x.side === 'S' ? x.pT : x.pB) || ''));
        row('objęcie (engulfing) · ZGODNE', x => x.eng === (x.side === 'S' ? -1 : 1));
        row('objęcie (engulfing) · PRZECIW', x => x.eng === (x.side === 'S' ? 1 : -1));
        row('formacja zgodna + trend BTC zgodny', x => !!(x.side === 'S' ? x.pT : x.pB) && x.btc != null && x.btc * (x.side === 'S' ? -1 : 1) > 0.5);
        row('trend BTC zgodny (dla porównania)', x => x.btc != null && x.btc * (x.side === 'S' ? -1 : 1) > 0.5);
      }
    }
    if (process.env.SECTION === 'PAT') return;
    // ---- WĄSKA WERSJA HORYZONTU: trend BTC + bez małej zmienności + płynne coiny ----
    {
      const LBx = IV === '1h' ? 'Lsupr' : 'Lm50';
      console.log(`\n--- WĄSKA WERSJA (${IV}): filtry dokładane po kolei · próg małej zmienności ATR% < ${ATRP_Q.toFixed(2)} ---`);
      const VAR = [['', 'jak teraz'], ['+BTA', 'bez gry pod prąd BTC'], ['+BTA+NV', '+ bez małej zmienności'], ['+BTA+NV+V5', '+ obrót ≥ 5 mln $'], ['+BTA+NV+V10', '  (wariant: obrót ≥ 10 mln $)'], ['+BT0+NV+V5', 'tylko w kierunku BTC + NV + V5'], ['+BTW+NV+V5', 'tylko wyraźny trend BTC + NV + V5']];
      const EXD = [[LBx + '|LT', 'limit + ciągnięcie (boty)'], ['F|', 'od razu, stały cel 2:1 (aplikacja)']];
      for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ost. 60 dni', to - 60 * 864e5, to]]) for (const [ex, exn] of EXD) for (const [f, nm] of VAR) for (const sl of ['', '+SL']) {
        let w = ex + f + sl; w = w.replace('|+', '|');
        const r = fhSim(picks, w, a, b, 2, 0);
        console.log(`D24 ${lbl.padEnd(11)} ${exn.padEnd(34)} ${nm.padEnd(36)} ${sl ? 'z poślizgiem ' : 'bez poślizgu'}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · suma ${(r.avR * r.n) >= 0 ? '+' : ''}${(r.avR * r.n).toFixed(1)}R · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · maks. spadek ${r.dd.toFixed(1)}%`);
      }
      // kontrola: losowe wejścia z tymi samymi filtrami
      const allT = new Map(); for (const c of coins) for (const x of c.recs.fh || []) { if (x.t < from || x.t > to || !(x.sf >= MINSTOP)) continue; if (!allT.has(x.t)) allT.set(x.t, []); allT.get(x.t).push({ ...x, coin: c.coin, lift: x.p - x.prior }); }
      const cnt = new Map(); for (const x of picks) cnt.set(x.t, (cnt.get(x.t) || 0) + 1);
      const lcg = sd => () => (sd = (sd * 1664525 + 1013904223) % 4294967296) / 4294967296;
      const randP = seed => { const rnd = lcg(seed), out = [], blocked = new Map();
        for (const t of [...cnt.keys()].sort((p, q) => p - q)) { const pool = (allT.get(t) || []).slice(); let need = cnt.get(t) * 3, g = 0;
          while (need > 0 && pool.length && g++ < 800) { const i = Math.floor(rnd() * pool.length), x = pool.splice(i, 1)[0]; const k2 = x.coin + x.side; if ((blocked.get(k2) || 0) > t) continue; blocked.set(k2, t + H * STEP); out.push(x); need--; } }
        return out; };
      for (const [f, nm] of [['', 'bez filtrów'], ['+BTA+NV+V5', 'BTA+NV+V5'], ['+BT0+NV+V5', 'BT0+NV+V5']]) for (const sl of ['', '+SL']) {
        const w = (LBx + '|LT' + f + sl).replace('|+', '|'); const m = fhSim(picks, w, from, to, 2, 0);
        const v = []; for (let sd = 1; sd <= 20; sd++) { const r = fhSim(randP(sd), w, from, to, 2, 0); v.push(r.avR * r.n); } v.sort((p, q) => p - q);
        console.log(`D24R ${nm.padEnd(12)} ${sl ? 'z poślizgiem ' : 'bez poślizgu'}: model ${(m.avR * m.n).toFixed(1)}R (${m.n} tr.) · losowe z tymi samymi filtrami śr. ${(v.reduce((p, q) => p + q, 0) / v.length).toFixed(1)}R (od ${v[1].toFixed(1)} do ${v[18].toFixed(1)})`);
      }
    }
    // ---- 15.12.2026: szerszy stop i podział LONG/SHORT (pytanie Pawła o 3 dni) ----
    {
      const LBy = IV === '1h' ? 'Lsupr' : 'Lm50';
      const EXS = [['F|', 'stały cel 2:1, stop 1×'], ['F15|', 'cel bez zmian, stop 1,5×'], ['H|', 'ciągnięcie, stop 1×'], ['H15|', 'ciągnięcie, stop 1,5×'], ['H2|', 'ciągnięcie, stop 2×'], ['F2|', 'cel bez zmian, stop 2×'], [LBy + '|LT', 'boty: limit + ciągnięcie']];
      const DIRS = process.env.SECTION === 'LIQ' ? [['', 'wszystkie coiny'], ['+KR', 'tylko coiny z Krakena'], ['+OK', 'tylko coiny z OKX EU'], ['+V10', 'obrót ≥ 10 mln $'], ['+V25', 'obrót ≥ 25 mln $'], ['+V50', 'obrót ≥ 50 mln $'], ['+KR+V25', 'Kraken i ≥ 25 mln $']]
        : [['', 'oba kierunki'], ['+NL', 'tylko SHORT'], ['+NS', 'tylko LONG'], ['+BTA', 'z prądem BTC'], ['+NL+BTA', 'SHORT z BTC']];
      for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [ex, exn] of EXS) for (const [f, dn] of DIRS) {
        const w = (ex + f + '+SL').replace('|+', '|'); const r = fhSim(picks, w, a, b, 0, 0); if (!r) continue;
        console.log(`STOP ${lbl.padEnd(10)} ${exn.padEnd(28)} ${dn.padEnd(13)} z poślizgiem: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · suma ${(r.avR * r.n) >= 0 ? '+' : ''}${(r.avR * r.n).toFixed(1)}R · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · maks. spadek ${r.dd.toFixed(1)}%`);
      }
    }
    // ---- 16.12.2026: koniec czasu – trzymać czy zamknąć (decyzja na podstawie świeżej szansy modelu) ----
    if (process.env.SECTION === 'BTCM') {
      const FB = [['', 'jak teraz (filtr brzegu)'], ['+BM1', '+ BTC 1h ≥ 0,5% przeciw'], ['+BM4s', '+ BTC 4h ≥ 0,5% przeciw'], ['+BM4', '+ BTC 4h ≥ 1% przeciw'], ['+BM4x', '+ BTC 4h ≥ 2% przeciw']];
      for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [f, fn] of FB) {
        const r = fhSim(picks, ('H15|NEDGE25' + f + '+SL'), a, b, 0, 0); if (!r) continue;
        console.log(`BTCM ${lbl.padEnd(10)} ${fn.padEnd(28)} ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · suma ${(r.avR * r.n).toFixed(1)}R · maks. spadek ${r.dd.toFixed(1)}% · SHORT ${r.nS} (${r.rS.toFixed(1)}R)`);
      }
      return;
    }
    if (process.env.SECTION === 'EDGE') {
      const EXE = [['H|', 'ciągnięcie, stop 1×'], ['H15|', 'ciągnięcie, stop 1,5×']];
      const FE = [['', 'wszystkie'], ['+NEDGE', 'bez wejść przy brzegu (15%)'], ['+NEDGE25', 'bez wejść przy brzegu (25%)']];
      for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [ex, exn] of EXE) for (const [f, fn] of FE) {
        const r = fhSim(picks, (ex + f + '+SL').replace('|+', '|'), a, b, 0, 0); if (!r) continue;
        console.log(`EDGE ${lbl.padEnd(10)} ${exn.padEnd(22)} ${fn.padEnd(30)} ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · suma ${(r.avR * r.n).toFixed(1)}R · maks. spadek ${r.dd.toFixed(1)}%`);
      }
      return;
    }
    if (process.env.SECTION === 'SNIPER') {
      // 20.12.2026: strategia „No-trade sniper” dla 24h (dokument od Pawła) – maks. 1 transakcja dziennie, pierwsza w danym dniu, która przejdzie WSZYSTKIE warunki
      const fee = 0.0005, costR = x => 2 * (fee + slipT(x.qv)) / Math.max(x.sf, 1e-4);
      const all = []; for (const m of byT.values()) for (const x of m.values()) all.push(x);
      const snipe = (o) => { const out = [], days = new Set();
        for (const x of all.sort((a, b) => a.t - b.t)) {
          if (o.btc && !(x.btc != null && (x.side === 'L' ? x.btc > 0 : x.btc < 0))) continue;
          if (!(x.qv >= o.qv)) continue; if (!(x.lift >= o.lift)) continue;
          if (!(x.sf >= o.sfMin && x.sf <= o.sfMax)) continue;
          const pAdj = x.prior + 0.5 * x.lift, ev = 3 * pAdj - 1 - costR(x); if (!(ev >= o.ev)) continue;
          const d = new Date(x.t).toISOString().slice(0, 10); if (o.perDay && days.has(d)) continue; days.add(d); out.push({ ...x, evAdj: ev });
        } return out; };
      const V = [['STRICT (dokument): BTC zgodny, obrót ≥ 20 mln, lift ≥ 14, EV ≥ +0,10R, stop 1,8–4,5%, 1 dziennie', { btc: 1, qv: 20e6, lift: 0.14, ev: 0.10, sfMin: 0.018, sfMax: 0.045, perDay: 1 }],
        ['luźniej: lift ≥ 10', { btc: 1, qv: 20e6, lift: 0.10, ev: 0.10, sfMin: 0.018, sfMax: 0.045, perDay: 1 }],
        ['luźniej: obrót ≥ 10 mln', { btc: 1, qv: 10e6, lift: 0.14, ev: 0.10, sfMin: 0.018, sfMax: 0.045, perDay: 1 }],
        ['STRICT bez limitu 1 dziennie', { btc: 1, qv: 20e6, lift: 0.14, ev: 0.10, sfMin: 0.018, sfMax: 0.045, perDay: 0 }],
        ['STRICT bez warunku BTC', { btc: 0, qv: 20e6, lift: 0.14, ev: 0.10, sfMin: 0.018, sfMax: 0.045, perDay: 1 }]];
      for (const [lbl, a, b2] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ost. 90 dni', to - 90 * 864e5, to]]) {
        const sh = fhSim(picks, 'F|SL', a, b2, 0, 0);
        console.log(`SNP ${lbl.padEnd(11)} shadow: wszystkie zielone (lift ≥ 8), stały cel 2:1, z kosztami: ${sh.n} tr. · na plus ${(sh.win * 100).toFixed(0)}% · śr. ${sh.avR.toFixed(2)}R · maks. spadek ${sh.dd.toFixed(1)}%`);
        for (const [nm, o] of V) { const P = snipe(o); const r = fhSim(P, 'F|SL', a, b2, 0, 0);
          console.log(`SNP ${lbl.padEnd(11)} ${nm}: ${r.n} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR.toFixed(2)}R · suma ${(r.avR * r.n).toFixed(1)}R · maks. spadek ${r.dd.toFixed(1)}% · śr. p_adj ${(P.filter(x => x.t >= a && x.t <= b2).reduce((q, x) => q + x.prior + 0.5 * x.lift, 0) / Math.max(1, P.filter(x => x.t >= a && x.t <= b2).length) * 100).toFixed(0)}%`); }
      }
      return;
    }
    if (process.env.SECTION === 'DUMP') {
      const r = fhSim(picks, 'H|KR+SL', from, to, 0, 0), out = process.env.DUMP_OUT || `out/dump-${IV}.json`;
      require('fs').mkdirSync(require('path').dirname(out), { recursive: true });
      require('fs').writeFileSync(out, JSON.stringify(r.trades.map(o => ({ coin: String(o.coin).split(':').pop().toUpperCase().replace(/USDT$/, ''), side: o.side === 'L' ? 'LONG' : 'SHORT', t: o.t, end: o.end, R: +o.R.toFixed(4) }))));
      console.log(`DUMP ${IV}: ${r.trades.length} scenariuszy (tylko Kraken, ciągnięcie 1R, stop 1×, z poślizgiem) · od ${new Date(from).toISOString().slice(0, 10)} do ${new Date(to).toISOString().slice(0, 10)} → ${out}`);
      return;
    }
    if (process.env.SECTION === 'TRAIL') {
      const EXT = [['F|', 'stały cel, stop 1×'], ['H|', 'ciągnięcie 1R (jak teraz), stop 1×'], ['Tg075|', 'ciągnięcie 0,75R, stop 1×'], ['Tg05|', 'ciągnięcie 0,5R, stop 1×'], ['Thalf|', 'połowa na celu + 1R, stop 1×'], ['Tlock|', 'po celu min. +1R, potem 1R, stop 1×'], ['Tlock05|', 'po celu min. +1R, potem 0,5R, stop 1×'],
        ['F15|', 'stały cel, stop 1,5×'], ['H15|', 'ciągnięcie 1R (jak teraz), stop 1,5×'], ['Tg07515|', 'ciągnięcie 0,75R, stop 1,5×'], ['Tg0515|', 'ciągnięcie 0,5R, stop 1,5×'], ['Thalf15|', 'połowa na celu + 1R, stop 1,5×'], ['Tlock15|', 'po celu min. +1R, potem 1R, stop 1,5×'], ['Tlock0515|', 'po celu min. +1R, potem 0,5R, stop 1,5×']];
      for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [ex, exn] of EXT) {
        const r = fhSim(picks, (ex + '+SL').replace('|+', '|'), a, b, 0, 0); if (!r) continue;
        console.log(`TRAIL ${lbl.padEnd(10)} ${exn.padEnd(42)} ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · suma ${(r.avR * r.n) >= 0 ? '+' : ''}${(r.avR * r.n).toFixed(1)}R · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · maks. spadek ${r.dd.toFixed(1)}%`);
      }
      return;
    }
    if (process.env.SECTION === 'HOLD') {
      const EXH = [['H|', 'jak teraz: zamknięcie po czasie, stop 1×'], ['Hh|', 'decyzja modelu, stop 1×'], ['Hx|', 'zawsze trzymaj dłużej, stop 1×'], ['H15|', 'jak teraz: zamknięcie, stop 1,5×'], ['Hh15|', 'decyzja modelu, stop 1,5×'], ['Hx15|', 'zawsze trzymaj dłużej, stop 1,5×']];
      for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [ex, exn] of EXH) {
        const r = fhSim(picks, (ex + '+SL').replace('|+', '|'), a, b, 0, 0); if (!r) continue;
        console.log(`HOLD ${lbl.padEnd(10)} ${exn.padEnd(40)} ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · suma ${(r.avR * r.n) >= 0 ? '+' : ''}${(r.avR * r.n).toFixed(1)}R · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · maks. spadek ${r.dd.toFixed(1)}%`);
      }
      const inR = picks.filter(x => x.t >= from && x.t < to && x.cf);
      console.log(`HOLD przedłużone przez model: stop 1× ${inR.filter(x => x.cf.held).length}, stop 1,5× ${inR.filter(x => x.cf.held15).length} z ${inR.length} scenariuszy w puli`);
      return;
    }
    if (process.env.SECTION === 'D24') return;
    console.log(`\n=== pula: przewaga ≥ ${liftMin}, TOP ${TOPN} · F (kopia aplikacji 2:1) vs H (kopia + ciągnięcie zysku) · horyzont ${IV} · ${coins.length} coinów · ${picks.length} zielonych scenariuszy ===`);
    console.log(`Okres: ${new Date(from).toISOString().slice(0, 10)} – ${new Date(to).toISOString().slice(0, 10)} · start 1000 $, ryzyko 1% na pozycję (procent składany), maks. 10 pozycji, 1 na coin, łączne ryzyko ≤10%, dzienny limit straty 6%, koszty 0,1%/stronę`);
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) {
      for (const w of ['F', 'H', 'tr2', 'tTr1', 'tHalf']) { const r = fhSim(picks, w, a, b);
        console.log(`${lbl.padEnd(16)} ${({ F: 'F bez potw.', H: 'H ciągnięcie', break: 'samo wybicie', tr2: 'I: wejście przy wybiciu', tTr1: 'I + ciągnięcie (1R za ceną)', tHalf: 'I + ciągnięcie (½ celu pewne)' })[w].padEnd(26)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · saldo ${r.bal.toFixed(0)} $ · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%${r.mret.length > 1 ? ' · miesiące: ' + r.mret.map(v => (v >= 0 ? '+' : '') + v.toFixed(1) + '%').join(' ') : ''}`); }
    }
    console.log('\n--- RSI w chwili sygnału: odpuszczanie (s) i odwracanie (f) przy wyprzedaniu/wykupieniu ---');
    for (const [lbl, a, b] of [['cały test', from, to], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of [['F', 'F bez zmian'], ['F|s35', 'F odpuszcza: short RSI<35 / long RSI>65'], ['F|s30', 'F odpuszcza: short RSI<30 / long RSI>70'], ['F|f35', 'F odwraca: long zamiast shorta przy RSI<35 (i odwrotnie)'], ['F|f30', 'F odwraca przy RSI<30 / >70'], ['tHalf', 'I bez zmian'], ['tHalf|s35', 'I odpuszcza przy RSI<35 / >65'], ['tHalf|s30', 'I odpuszcza przy RSI<30 / >70']]) {
      const r = fhSim(picks, w, a, b);
      console.log(`RSI ${lbl.padEnd(16)} ${nm.padEnd(56)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    const ext = picks.filter(x => (x.side === 'S' && x.rsi < 35) || (x.side === 'L' && x.rsi > 65));
    console.log(`RSI scenariusze „spóźnione” (short RSI<35 / long RSI>65): ${ext.length} z ${picks.length} · F śr. ${(ext.reduce((q, x) => q + x.RF, 0) / (ext.length || 1)).toFixed(2)}R · po odwróceniu śr. ${(ext.reduce((q, x) => q + x.RFf, 0) / (ext.length || 1)).toFixed(2)}R · pozostałe F śr. ${(picks.filter(x => !ext.includes(x)).reduce((q, x) => q + x.RF, 0) / Math.max(1, picks.length - ext.length)).toFixed(2)}R`);
    console.log('\n--- Konto I: wcześniejsze wejście (od razu po cenie z aplikacji, potwierdzenie decyduje, czy zostaje) ---');
    const EN = { F: 'F (kopia, bez potwierdzeń)', H: 'H (kopia + ciągnięcie)', tHalf: 'I teraz: czeka na wybicie', eCut3: 'I wcześniej: brak potw. w 3 godz. = wyjście', eCut6: 'I wcześniej: brak potw. w 6 godz. = wyjście', eBe3: 'I wcześniej: brak potw. w 3 godz. = stop na wejście' };
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of Object.entries(EN)) {
      const r = fhSim(picks, w, a, b, 2, 0);
      console.log(`ENT ${lbl.padEnd(16)} ${nm.padEnd(46)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- Wymiecenie płynności (knot poza szczyt/dołek z 20 świec i powrót do zakresu) ---');
    const SWN = { F: 'F bez zmian', 'F|SW': 'F tylko po wymieceniu (za nami)', 'F|SA': 'F bez wejść po wymieceniu przeciw', H: 'H bez zmian', 'H|SW': 'H tylko po wymieceniu', 'H|SA': 'H bez wejść po wymieceniu przeciw',
      tHalf: 'I bez zmian', swPlus: 'I + wymiecenie jako 6. punkt', swReq: 'I tylko po wymieceniu', swReqV: 'I tylko po wymieceniu z wolumenem', swBlock: 'I bez wejść po wymieceniu przeciw' };
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of Object.entries(SWN)) {
      const r = fhSim(picks, w, a, b, 2, 0);
      console.log(`SWP ${lbl.padEnd(16)} ${nm.padEnd(40)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    const sw1 = picks.filter(x => x.swW), sw2 = picks.filter(x => x.swA);
    console.log(`SWP sygnały z wymieceniem za nami: ${sw1.length} z ${picks.length} (śr. F ${(sw1.reduce((q, x) => q + x.RF, 0) / (sw1.length || 1)).toFixed(2)}R) · z wymieceniem przeciw: ${sw2.length} (śr. F ${(sw2.reduce((q, x) => q + x.RF, 0) / (sw2.length || 1)).toFixed(2)}R) · wszystkie: śr. F ${(picks.reduce((q, x) => q + x.RF, 0) / (picks.length || 1)).toFixed(2)}R`);
    console.log('\n--- Wsparcie/opór przetestowany ≥ 2 razy na drodze do celu (np. podwójny dołek pod shortem) ---');
    const LVN = { F: 'F bez zmian', 'F|LP': 'F bez wejść, gdy poziom na drodze do celu', 'F|LT': 'F bez wejść, gdy poziom przy celu', H: 'H bez zmian', 'H|LP': 'H bez wejść, gdy poziom na drodze', 'H|LT': 'H bez wejść, gdy poziom przy celu' };
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of Object.entries(LVN)) {
      const r = fhSim(picks, w, a, b, 2, 0);
      console.log(`LVL ${lbl.padEnd(16)} ${nm.padEnd(44)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    const avg = (A, f) => (A.reduce((q, x) => q + f(x), 0) / (A.length || 1)).toFixed(2);
    for (const [nm, key] of [['na drodze do celu', 'lvP'], ['przy celu', 'lvT']]) { const y = picks.filter(x => x[key]), no = picks.filter(x => !x[key]);
      console.log(`LVL scenariusze z poziomem ${nm}: ${y.length} z ${picks.length} · F śr. ${avg(y, x => x.RF)}R, H śr. ${avg(y, x => x.RH)}R, trafione ${(y.filter(x => x.RF > 0).length / (y.length || 1) * 100).toFixed(0)}% · bez poziomu: F śr. ${avg(no, x => x.RF)}R, H śr. ${avg(no, x => x.RH)}R, trafione ${(no.filter(x => x.RF > 0).length / (no.length || 1) * 100).toFixed(0)}%`); }
    console.log('\n--- Model w czasie: przewidywana szansa vs rzeczywistość (bloki 2-tygodniowe) ---');
    for (let b0 = from; b0 < to; b0 += 14 * 864e5) { const y = picks.filter(x => x.t >= b0 && x.t < b0 + 14 * 864e5); if (!y.length) continue;
      const L = y.filter(x => x.side === 'L'), S = y.filter(x => x.side === 'S'), av = (A, f) => A.length ? (A.reduce((q, x) => q + f(x), 0) / A.length) : 0;
      console.log(`CAL ${new Date(b0).toISOString().slice(5, 10)}: ${String(y.length).padStart(3)} scen. · model mówi ${(av(y, x => x.p) * 100).toFixed(1)}% · norma ${(av(y, x => x.prior) * 100).toFixed(1)}% · trafione ${(av(y, x => x.RF > 0 ? 1 : 0) * 100).toFixed(0)}% · F śr. ${av(y, x => x.RF).toFixed(2)}R · LONG ${L.length} śr. ${av(L, x => x.RF).toFixed(2)}R · SHORT ${S.length} śr. ${av(S, x => x.RF).toFixed(2)}R · BTC śr. ${av(y.filter(x => x.btc != null), x => x.btc).toFixed(2)}`); }
    console.log('\n--- Sprawdzanie pozycji przez model w trakcie (H + filtr dołka) ---');
    const FLN = [['H|LT', 'bez sprawdzania (jak teraz)'], ['Hfc|LT', 'model odwrócił zdanie → zamknij'], ['Hfb|LT', 'model odwrócił zdanie → stop na wejście'], ['Hoc|LT', 'model stracił przewagę → zamknij'], ['Hob|LT', 'model stracił przewagę → stop na wejście']];
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of FLN) {
      const r = fhSim(picks, w, a, b, 2, 0);
      console.log(`FLP ${lbl.padEnd(16)} ${nm.padEnd(40)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- Wejście bliżej stopu (zlecenie z limitem) vs od razu · wszystko z ciągnięciem zysku i filtrem dołka ---');
    const LMN = [['H|LT', 'od razu (jak teraz)'], ['Lm33|LT', 'limit 1/3 drogi do stopu, 6 godz.'], ['Lm50|LT', 'limit w połowie drogi, 6 godz.'], ['Lm50w|LT', 'limit w połowie drogi, 12 godz.'], ['Lm50r|LT', 'połowa drogi, cel 2:1 od nowego wejścia'], ['Lsup|LT', 'limit przy wsparciu/oporze (12 świec)'], ['Lsupr|LT', 'przy wsparciu, cel 2:1 od nowego wejścia']];
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of LMN) {
      const r = fhSim(picks, w, a, b, 2, 0);
      console.log(`LIM ${lbl.padEnd(16)} ${nm.padEnd(42)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · suma ${(r.avR * r.n).toFixed(1)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- Zabezpieczanie zysku przed celem (s = wejście przy wsparciu, cel 2:1 · m = limit w połowie drogi) ---');
    const PRN = [['P00', 'bez zabezpieczenia (jak teraz)'], ['P07', 'po +0,7R stop na wejście'], ['P10', 'po +1R stop na wejście'], ['P15', 'po +1,5R stop na wejście'], ['P15h', 'po +1,5R stop na +0,5R']];
    for (const v of ['s', 'm']) for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [w, nm] of PRN) {
      const r = fhSim(picks, w + v + '|LT', a, b, 2, 0);
      console.log(`PRT ${v} ${lbl.padEnd(10)} ${nm.padEnd(32)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · suma ${(r.avR * r.n).toFixed(1)}R · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- LONG-i a trend BTC (jak boty teraz: wejście z limitem + ciągnięcie + filtr dołka) ---');
    const LB = IV === '1h' ? 'Lsupr' : 'Lm50';
    const LGN = [[LB + '|LT', 'jak teraz', 0], [LB + '|LT+BL', 'LONG tylko gdy BTC nad EMA50', 0], [LB + '|LT+BL5', 'LONG tylko gdy BTC > EMA50 + 0,5 ATR', 0], [LB + '|LT+NL', 'bez LONG-ów', 0], [LB + '|LT', 'jak teraz + maks. 6 w jedną stronę', 6], [LB + '|LT+BL', 'BTC nad EMA50 + maks. 6 w jedną stronę', 6]];
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm, md] of LGN) {
      const r = fhSim(picks, w, a, b, 2, md);
      console.log(`LNG ${lbl.padEnd(16)} ${nm.padEnd(42)}: ${String(r.n).padStart(4)} tr. · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · suma ${(r.avR * r.n).toFixed(1)}R · LONG ${r.nL} tr. ${r.rL >= 0 ? '+' : ''}${r.rL.toFixed(1)}R · SHORT ${r.nS} tr. ${r.rS >= 0 ? '+' : ''}${r.rS.toFixed(1)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- Minimalny obrót coina (24 godz.) · bez i z poślizgiem wg płynności (0,05–0,4% na stronę) ---');
    const VLN = [['', 'wszystkie coiny (jak teraz)'], ['+V2', 'obrót ≥ 2 mln $'], ['+V5', 'obrót ≥ 5 mln $'], ['+V10', 'obrót ≥ 10 mln $'], ['+V25', 'obrót ≥ 25 mln $']];
    const qs = picks.map(x => x.qv).filter(v => v > 0).sort((a, b) => a - b);
    if (qs.length) console.log(`VOL obrót coinów w sygnałach: mediana ${(qs[qs.length >> 1] / 1e6).toFixed(1)} mln $ · ${(qs.filter(v => v < 2e6).length / qs.length * 100).toFixed(0)}% poniżej 2 mln $ · ${(qs.filter(v => v < 10e6).length / qs.length * 100).toFixed(0)}% poniżej 10 mln $`);
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [f, nm] of VLN) for (const sl of ['', '+SL']) {
      const r = fhSim(picks, LB + '|LT' + f + sl, a, b, 2, 0);
      console.log(`VOL ${lbl.padEnd(10)} ${nm.padEnd(28)} ${sl ? 'z poślizgiem ' : 'bez poślizgu'}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · suma ${(r.avR * r.n).toFixed(1)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    // ---- KALIBRACJA: ile model obiecuje, a ile trafia (wszystkie sygnały, cel 2:1 bez ciągnięcia – jak w zakładce Wyniki) ----
    {
      const all = []; for (const c of coins) for (const x of c.recs.fh || []) if (x.RF !== undefined && x.RF !== null && x.p != null && x.prior != null) all.push({ ...x, coin: c.coin, lift: x.p - x.prior, hit: x.RF > 0 ? 1 : 0 });
      const T = all.filter(x => x.t >= from && x.t <= to);
      console.log(`\n--- KALIBRACJA (${T.length} sygnałów) ---`);
      for (const [a0, b0] of [[0, 0.30], [0.30, 0.35], [0.35, 0.40], [0.40, 0.45], [0.45, 0.50], [0.50, 1]]) {
        const g = T.filter(x => x.p >= a0 && x.p < b0); if (!g.length) continue;
        const ap = g.reduce((q, x) => q + x.p, 0) / g.length, hr = g.reduce((q, x) => q + x.hit, 0) / g.length, pr = g.reduce((q, x) => q + x.prior, 0) / g.length;
        console.log(`CAL p ${(a0 * 100).toFixed(0)}–${(b0 * 100).toFixed(0)}%: ${String(g.length).padStart(6)} · model ${(ap * 100).toFixed(1)}% · trafia ${(hr * 100).toFixed(1)}% · norma ${(pr * 100).toFixed(1)}%`);
      }
      // współczynnik k: rzeczywista przewaga ≈ k × obiecana przewaga (dla sygnałów ponad normą)
      const fitK = arr => { let num = 0, den = 0; for (const x of arr) if (x.lift > 0) { num += (x.hit - x.prior) * x.lift; den += x.lift * x.lift; } return den ? num / den : 0; };
      const half = (from + to) / 2, K1 = fitK(T.filter(x => x.t < half)), K = fitK(T);
      console.log(`CAL k (cały test) = ${K.toFixed(2)} · k (1. połowa) = ${K1.toFixed(2)} → procent skalibrowany = norma + k × (model − norma)`);
      // symulacja zakładki Wyniki: co godzinę TOP 10 wg przewagi, 1 sygnał na coin i kierunek na czas scenariusza, cel 2:1, koszty w RF; opcjonalnie poślizg
      const slipT = q => !(q > 0) ? 0.002 : q >= 50e6 ? 0.0005 : q >= 10e6 ? 0.001 : q >= 2e6 ? 0.002 : 0.004;
      const byT2 = new Map(); for (const x of T) { if (!byT2.has(x.t)) byT2.set(x.t, []); byT2.get(x.t).push(x); }
      const times = [...byT2.keys()].sort((p, q) => p - q);
      const appSim = (f, kk, a1, b1) => { const blocked = new Map(); let n = 0, w = 0, R = 0, Rs = 0;
        for (const t of times) { if (t < a1 || t > b1) continue; let m = 0;
          for (const x of byT2.get(t).filter(x => f(x, kk)).sort((p, q) => q.lift - p.lift)) { if (m >= 10) break; const k2 = x.coin + x.side; if ((blocked.get(k2) || 0) > t) continue; blocked.set(k2, t + H * STEP); m++; n++; w += x.hit; R += x.RF; Rs += x.RF - 2 * slipT(x.qv) / Math.max(x.sf, 1e-4); } }
        return { n, hit: n ? w / n : 0, R, Rs }; };
      const pc = (x, kk) => x.prior + kk * (x.p - x.prior);
      const against = x => x.btc != null && (x.side === 'L' ? x.btc < -0.5 : x.btc > 0.5);
      const RULES = [
        ['jak teraz (przewaga ≥ 8 pkt, test zdany)', x => x.rskill !== null && x.rskill >= 0.01 && x.p > BE + 0.02 && x.lift >= liftMin && x.sf >= MINSTOP],
        ['skalibrowany > próg + 2 pkt', (x, kk) => x.sf >= MINSTOP && x.rskill !== null && x.rskill >= 0.01 && pc(x, kk) > BE + 0.02],
        ['skalibrowany > próg + 4 pkt', (x, kk) => x.sf >= MINSTOP && x.rskill !== null && x.rskill >= 0.01 && pc(x, kk) > BE + 0.04],
        ['skalibrowany > próg + 2 pkt + trend BTC', (x, kk) => x.sf >= MINSTOP && x.rskill !== null && x.rskill >= 0.01 && pc(x, kk) > BE + 0.02 && !against(x)],
        ['jak teraz + trend BTC', x => x.rskill !== null && x.rskill >= 0.01 && x.p > BE + 0.02 && x.lift >= liftMin && x.sf >= MINSTOP && !against(x)],
        ['jak teraz + trend BTC + obrót ≥ 5 mln $', x => x.rskill !== null && x.rskill >= 0.01 && x.p > BE + 0.02 && x.lift >= liftMin && x.sf >= MINSTOP && !against(x) && x.qv >= 5e6],
      ];
      // k liczone na 1. połowie i sprawdzane na 2. (uczciwy test), oraz na całości
      for (const [lbl, a1, b1, kk] of [['cały test', from, to, K], ['1. połowa', from, half, K1], ['2. połowa (k z 1. połowy)', half, to, K1]]) for (const [nm, f] of RULES) {
        const r = appSim(f, kk, a1, b1);
        console.log(`CALR ${lbl.padEnd(26)} ${nm.padEnd(42)}: ${String(r.n).padStart(5)} scen. · trafione ${(r.hit * 100).toFixed(0)}% · suma ${r.R.toFixed(1)}R · śr. ${(r.n ? r.R / r.n : 0).toFixed(2)}R · z poślizgiem ${r.Rs.toFixed(1)}R`);
      }
    }
    // ---- BADANIE SYGNAŁÓW: które proste cechy faktycznie przewidują wynik scenariusza 2:1 (progi z 1. połowy, sprawdzenie na 2.) ----
    {
      const all = []; for (const c of coins) for (const x of c.recs.fh || []) if (x.RF != null && x.tr != null && x.t >= from && x.t <= to) all.push(x);
      const half = (from + to) / 2;
      const st = g => { const n = g.length; if (!n) return { n: 0, h: 0, r: 0 }; let h = 0, r = 0; for (const x of g) { h += x.RF > 0 ? 1 : 0; r += x.RF; } return { n, h: h / n, r: r / n }; };
      const fmt = z => `${String(z.n).padStart(6)} · traf. ${(z.h * 100).toFixed(1)}% · śr. ${z.r >= 0 ? '+' : ''}${z.r.toFixed(3)}R`;
      const FEATS = [['tr', 'trend coina (EMA50, ATR)'], ['btc', 'trend BTC (EMA50, ATR)'], ['mom', 'ruch z 24 świec (ATR)'], ['rsi', 'RSI 14'], ['rg', 'pozycja w zakresie 20 świec'], ['vr', 'wolumen / średnia'], ['by', 'udział kupujących'], ['cvd', 'delta wolumenu'], ['sl', 'nachylenie EMA20'], ['atrp', 'zmienność ATR%'], ['qv', 'obrót 24h']];
      for (const side of ['L', 'S']) {
        const A = all.filter(x => x.side === side), A1 = A.filter(x => x.t < half), A2 = A.filter(x => x.t >= half);
        console.log(`\nSIG ===== ${side === 'L' ? 'LONG' : 'SHORT'} · wszystkie: 1. poł. ${fmt(st(A1))} | 2. poł. ${fmt(st(A2))}`);
        for (const [f, nm] of FEATS) {
          const v1 = A1.map(x => x[f]).filter(v => v != null && isFinite(v)).sort((p, q) => p - q); if (v1.length < 100) continue;
          const q = [0.2, 0.4, 0.6, 0.8].map(z => v1[Math.floor(z * (v1.length - 1))]);
          const bk = v => v == null || !isFinite(v) ? -1 : v <= q[0] ? 0 : v <= q[1] ? 1 : v <= q[2] ? 2 : v <= q[3] ? 3 : 4;
          const row = [0, 1, 2, 3, 4].map(b0 => { const z1 = st(A1.filter(x => bk(x[f]) === b0)), z2 = st(A2.filter(x => bk(x[f]) === b0)); return `${b0 + 1}:${(z1.r).toFixed(2)}/${(z2.r).toFixed(2)}`; });
          console.log(`SIG ${side} ${nm.padEnd(28)} kwintyle śr.R (1.poł/2.poł): ${row.join('  ')}  · progi ${q.map(v => +v.toPrecision(3)).join(', ')}`);
        }
        const S = side === 'L' ? 1 : -1;
        const COMBO = [
          ['z trendem coina', x => x.tr * S > 0], ['pod prąd trendu coina', x => x.tr * S < 0],
          ['z trendem BTC', x => x.btc != null && x.btc * S > 0.5], ['pod prąd BTC', x => x.btc != null && x.btc * S < -0.5],
          ['coin i BTC z trendem', x => x.tr * S > 0 && x.btc != null && x.btc * S > 0.5],
          ['wybicie w stronę scenariusza', x => x.brk === S], ['wybicie w przeciwną stronę', x => x.brk === -S],
          ['ruch 24 świec w stronę scenariusza > 2 ATR', x => x.mom * S > 2], ['ruch 24 świec przeciw > 2 ATR', x => x.mom * S < -2],
          ['trend coina+BTC+wybicie', x => x.tr * S > 0 && x.btc != null && x.btc * S > 0.5 && x.brk === S],
          ['obrót ≥ 5 mln $', x => x.qv >= 5e6], ['obrót < 2 mln $', x => !(x.qv >= 2e6)],
          ['model: przewaga ≥ 8 pkt', x => x.p - x.prior >= 0.08],
        ];
        for (const [nm, f] of COMBO) console.log(`SIGC ${side} ${nm.padEnd(42)} 1. poł. ${fmt(st(A1.filter(f)))} | 2. poł. ${fmt(st(A2.filter(f)))}`);
      }
    }
    // ---- TEST LOSOWYCH WEJŚĆ: czy wartość jest w prognozie, czy w wyjściu (ciągnięcie zysku) i zarządzaniu ryzykiem ----
    {
      const allT = new Map(); for (const c of coins) for (const x of c.recs.fh || []) { if (x.RF == null || x.RH == null || !(x.sf >= MINSTOP)) continue; if (!allT.has(x.t)) allT.set(x.t, []); x.coin = c.coin; x.lift = x.p - x.prior; allT.get(x.t).push(x); }
      const cntT = new Map(); for (const x of picks) cntT.set(x.t, (cntT.get(x.t) || 0) + 1);
      let seed = 1; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
      const randPicks = (sideRule) => { const out = []; const blocked = new Map();
        for (const t of [...cntT.keys()].sort((p, q) => p - q)) { const pool = (allT.get(t) || []).filter(x => sideRule(x)); const need = cntT.get(t); let m = 0, tries = 0;
          while (m < need && tries < need * 20 && pool.length) { tries++; const x = pool[Math.floor(rnd() * pool.length)]; const k2 = x.coin + x.side; if ((blocked.get(k2) || 0) > t) continue; blocked.set(k2, t + H * STEP); out.push(x); m++; } }
        return out; };
      // losowy kierunek: dla każdego coina i świecy są rekordy L i S – zostawiamy jeden losowo; z trendem BTC: tylko kierunek zgodny z BTC
      const sideRand = x => (Math.floor(x.t / STEP) + x.coin.length + (x.side === 'L' ? 0 : 1)) % 2 === 0 ? true : rnd() < 0.5;
      const sideBtc = x => x.btc != null && (x.side === 'L' ? x.btc > 0 : x.btc < 0);
      const runs = (mk, which, a1, b1, N = 15) => { const rs = []; for (let i = 0; i < N; i++) { seed = 1000 + i * 7919; const P = mk(); rs.push(fhSim(P, which, a1, b1, 2, 0)); } const sums = rs.map(r => r.avR * r.n).sort((p, q) => p - q); return { mean: sums.reduce((p, q) => p + q, 0) / sums.length, lo: sums[0], hi: sums[sums.length - 1], n: Math.round(rs.reduce((p, r) => p + r.n, 0) / rs.length), dd: rs.reduce((p, r) => p + r.dd, 0) / rs.length }; };
      console.log('\n--- TEST LOSOWYCH WEJŚĆ (ta sama liczba wejść co model, te same limity ryzyka; 15 losowań) ---');
      for (const [lbl, a1, b1] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [wn, which] of [['cel 2:1 bez ciągnięcia', 'F'], ['ciągnięcie zysku', 'H'], ['ciągnięcie + poślizg', 'H|SL']]) {
        const m = fhSim(picks, which, a1, b1, 2, 0);
        const r1 = runs(() => randPicks(sideRand), which, a1, b1), r2 = runs(() => randPicks(sideBtc), which, a1, b1);
        console.log(`RND ${lbl.padEnd(10)} ${wn.padEnd(24)} model: ${(m.avR * m.n).toFixed(1)}R (${m.n} tr., spadek ${m.dd.toFixed(0)}%) | losowo: śr. ${r1.mean.toFixed(1)}R [${r1.lo.toFixed(1)} … ${r1.hi.toFixed(1)}] | losowo z trendem BTC: śr. ${r2.mean.toFixed(1)}R [${r2.lo.toFixed(1)} … ${r2.hi.toFixed(1)}]`);
      }
    }
    // ---- TEST LOSOWYCH WEJŚĆ: czy wartość jest w prognozie, czy w wyjściu i zarządzaniu ryzykiem ----
    {
      const allT = new Map(); for (const c of coins) for (const x of c.recs.fh || []) { if (x.t < from || x.t > to || !(x.sf >= MINSTOP)) continue; if (!allT.has(x.t)) allT.set(x.t, []); allT.get(x.t).push({ ...x, coin: c.coin, lift: x.p - x.prior }); }
      const cnt = new Map(); for (const x of picks) cnt.set(x.t, (cnt.get(x.t) || 0) + 1);
      const lcg = sd => () => (sd = (sd * 1664525 + 1013904223) % 4294967296) / 4294967296;
      const randPicks = (seed, how) => { const rnd = lcg(seed), out = [], blocked = new Map();
        for (const t of [...cnt.keys()].sort((p, q) => p - q)) { const pool = allT.get(t) || []; const byCoin = new Map(); for (const x of pool) { if (!byCoin.has(x.coin)) byCoin.set(x.coin, []); byCoin.get(x.coin).push(x); }
          const cs = [...byCoin.keys()]; let need = cnt.get(t), guard = 0;
          while (need > 0 && cs.length && guard++ < 500) { const ci = Math.floor(rnd() * cs.length), coin = cs[ci]; cs.splice(ci, 1); const opts = byCoin.get(coin);
            let x; if (how === 'btc') { const want = opts[0].btc > 0 ? 'L' : 'S'; x = opts.find(o => o.side === want); } else x = opts[Math.floor(rnd() * opts.length)];
            if (!x) continue; const k2 = x.coin + x.side; if ((blocked.get(k2) || 0) > t) continue; blocked.set(k2, t + H * STEP); out.push(x); need--; } }
        return out; };
      console.log('\n--- TEST LOSOWYCH WEJŚĆ (tyle samo scenariuszy co model, w tych samych godzinach; wyjście jak u botów) ---');
      const EXITS = [[LB + '|LT', 'wejście z limitem + ciągnięcie (jak boty)'], ['H', 'wejście od razu + ciągnięcie'], ['F', 'wejście od razu, stały cel 2:1']];
      for (const [lbl, a1, b1] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to]]) for (const [ex, exn] of EXITS) for (const sl of ['', '+SL']) {
        const w = ex.includes('|') ? ex + sl : ex + '|' + sl.slice(1);
        const m = fhSim(picks, w, a1, b1, 2, 0);
        const rs = [], rb = []; for (let sd = 1; sd <= 20; sd++) { rs.push(fhSim(randPicks(sd, 'rand'), w, a1, b1, 2, 0)); rb.push(fhSim(randPicks(sd + 100, 'btc'), w, a1, b1, 2, 0)); }
        const agg = arr => { const v = arr.map(r => r.avR * r.n).sort((p, q) => p - q); return `śr. ${(v.reduce((p, q) => p + q, 0) / v.length).toFixed(1)}R (od ${v[1].toFixed(1)} do ${v[v.length - 2].toFixed(1)})`; };
        console.log(`RND ${lbl.padEnd(10)} ${exn.padEnd(42)} ${sl ? 'z poślizgiem ' : 'bez poślizgu'}: model ${(m.avR * m.n).toFixed(1)}R (${m.n} tr.) · losowe ${agg(rs)} · losowe z kierunkiem BTC ${agg(rb)}`);
      }
    }
    console.log('\n--- Sortowanie TOP 10: przewaga nad normą (jak teraz) vs oczekiwany wynik po kosztach vs to samo + kara za grę pod prąd BTC ---');
    const PK = { lift: picks, ev: pickBy('ev'), evb: pickBy('evb') }, PKN = { lift: 'przewaga nad normą (jak teraz)', ev: 'wynik po kosztach', evb: 'wynik po kosztach + trend BTC' };
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ost. 30 dni', to - 30 * 864e5, to]]) for (const key of ['lift', 'ev', 'evb']) for (const sl of ['', '+SL']) {
      const r = fhSim(PK[key], LB + '|LT' + sl, a, b, 2, 0);
      console.log(`RNK ${lbl.padEnd(11)} ${PKN[key].padEnd(32)} ${sl ? 'z poślizgiem ' : 'bez poślizgu'}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · suma ${(r.avR * r.n).toFixed(1)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- Trend BTC (EMA50, w ATR): granie z trendem zamiast pod prąd ---');
    const TRN = [['', 'bez filtra (jak teraz)'], ['+BTA', 'odrzuć wyraźnie pod prąd BTC'], ['+BT0', 'tylko w kierunku BTC'], ['+BTW', 'tylko z wyraźnym trendem BTC']];
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ost. 30 dni', to - 30 * 864e5, to]]) for (const [f, nm] of TRN) for (const sl of ['', '+SL']) {
      const r = fhSim(picks, LB + '|LT' + f + sl, a, b, 2, 0);
      console.log(`TRD ${lbl.padEnd(11)} ${nm.padEnd(30)} ${sl ? 'z poślizgiem ' : 'bez poślizgu'}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · suma ${(r.avR * r.n).toFixed(1)}R · LONG ${r.nL} ${r.rL >= 0 ? '+' : ''}${r.rL.toFixed(1)}R · SHORT ${r.nS} ${r.rS >= 0 ? '+' : ''}${r.rS.toFixed(1)}R · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- Idealny bot: elementy dokładane po kolei ---');
    const IDN = [['F', 'F kopia aplikacji (start)'], ['H', '+ ciągnięcie zysku'], ['H|LT', '+ filtr podwójnego dołka'], ['Hbe|LT', '+ stop na wejście po 3 godz. bez +0,5R'],
      ['Hbe6|LT', '  (wariant: 6 godz.)'], ['Hbe3x|LT', '  (wariant: próg +0,3R)'], ['Hbe|LT+BT', '+ zgodnie z trendem BTC (próg 0,5 ATR)'], ['Hbe|LT+BT0', '  (wariant: każdy trend BTC)'],
      ['Hbe|LT+BT+L8', '+ tylko przewaga ≥ 8 pkt'], ['Hbe|LT+BT+L10', '  (wariant: ≥ 10 pkt)'], ['Hbe|LT+BT+L8+OK', 'IDEALNY · tylko coiny OKX Europe'], ['Hbe|LT+BT+L8+KR', 'IDEALNY · tylko coiny Kraken'],
      ['F|BT', 'kontrola: F + sam trend BTC'], ['Fbe', 'kontrola: F + sam stop na wejście'], ['H|BT', 'kontrola: H + sam trend BTC']];
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of IDN) {
      const r = fhSim(picks, w, a, b, 2, 0);
      console.log(`IDB ${lbl.padEnd(16)} ${nm.padEnd(40)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    for (const sd of ['L', 'S']) { const ps = picks.filter(x => x.side === sd); for (const [nm, f] of [['BTC zgodny', x => x.btc != null && (sd === 'L' ? x.btc >= 0.5 : x.btc <= -0.5)], ['BTC neutralny', x => x.btc != null && Math.abs(x.btc) < 0.5], ['BTC przeciw', x => x.btc != null && (sd === 'L' ? x.btc <= -0.5 : x.btc >= 0.5)]]) { const y = ps.filter(f); console.log(`IDS ${sd === 'L' ? 'LONG ' : 'SHORT'} ${nm.padEnd(14)}: ${String(y.length).padStart(4)} scen. · F śr. ${(y.reduce((q, x) => q + x.RF, 0) / (y.length || 1)).toFixed(2)}R · H śr. ${(y.reduce((q, x) => q + x.RH, 0) / (y.length || 1)).toFixed(2)}R`); } }
    console.log('\n--- Szerszy stop (cel bez zmian, to samo ryzyko w $ – mniejsza pozycja) ---');
    const STN = { F: 'F stop 1× (jak teraz)', F125: 'F stop 1,25×', F15: 'F stop 1,5×', F2: 'F stop 2×', 'H|LT': 'H stop 1× + filtr dołka', 'H125|LT': 'H stop 1,25× + filtr', 'H15|LT': 'H stop 1,5× + filtr', 'H2|LT': 'H stop 2× + filtr' };
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of Object.entries(STN)) {
      const r = fhSim(picks, w, a, b, 2, 0);
      console.log(`STP ${lbl.padEnd(16)} ${nm.padEnd(26)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- Giełdy z licencją UE: tylko coiny z OKX Europe (O) albo z Krakena (K) ---');
    const VNN = { F: 'F kopia aplikacji (wszystkie coiny)', H: 'H ciągnięcie (wszystkie)', 'H|LT': 'H + filtr podwójnego dołka (obecne H)', 'F|OK': 'O = F tylko coiny OKX Europe', 'H|OK': 'O + ciągnięcie', 'H|LT+OK': 'O + ciągnięcie + filtr dołka', 'F|KR': 'K = F tylko coiny Kraken', 'H|KR': 'K + ciągnięcie', 'H|LT+KR': 'K + ciągnięcie + filtr dołka', 'F|LT+OK': 'O + filtr dołka (bez ciągnięcia)' };
    for (const [lbl, a, b] of [['cały test', from, to], ['1. połowa', from, (from + to) / 2], ['2. połowa', (from + to) / 2, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const [w, nm] of Object.entries(VNN)) {
      const r = fhSim(picks, w, a, b, 2, 0);
      console.log(`VEN ${lbl.padEnd(16)} ${nm.padEnd(40)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    console.log('\n--- Ograniczenie korelacji (te same scenariusze, różne limity) ---');
    for (const [lbl, a, b] of [['cały test', from, to], ['ostatnie 30 dni', to - 30 * 864e5, to]]) for (const w of ['F', 'H', 'tHalf']) for (const [ph, md, nm] of [[0, 0, 'bez limitu'], [2, 0, 'maks. 2/godz. w 1 kier.'], [1, 0, 'maks. 1/godz. w 1 kier.'], [2, 5, '2/godz. + maks. 5 otwartych w 1 kier.']]) {
      const r = fhSim(picks, w, a, b, ph, md);
      console.log(`KOR ${lbl.padEnd(16)} ${w.padEnd(6)} ${nm.padEnd(38)}: ${String(r.n).padStart(4)} tr. · na plus ${(r.win * 100).toFixed(0)}% · śr. ${r.avR >= 0 ? '+' : ''}${r.avR.toFixed(2)}R · ${r.geo >= 0 ? '+' : ''}${r.geo.toFixed(1)}% / mies. · maks. spadek ${r.dd.toFixed(1)}%`);
    }
    const zlib = require('zlib');
    console.log('FHDATA:' + zlib.gzipSync(JSON.stringify(picks.map(x => [x.coin, x.side, x.t, +x.RF.toFixed(3), +x.RH.toFixed(3), x.eF, x.eH, +x.lift.toFixed(3)]))).toString('base64'));
    console.log(`\nCzas: ${((Date.now() - t0) / 60000).toFixed(1)} min`); return;
  }
  if (EACCT) {
    const RW = { big: 2, equal: 1, safe: 0.5 }, BEL = { big: 1 / 3, equal: 0.5, safe: 2 / 3 };
    const ev = x => { const c = 0.002 / x.stopFrac; return x.p * (RW[x.ly] - c) - (1 - x.p) * (1 + c); };
    const model = [], daily = [];
    for (const c of coins) {
      const best = new Map();
      for (const x of c.recs.e || []) {
        if (x.type !== '24h') { daily.push({ ...x, coin: c.coin }); continue; }
        if (!(x.rskill !== null && x.rskill >= 0.01 && x.p > BEL[x.ly] + 0.02 && x.p - x.prior >= 0.08 && x.stopFrac >= 0.013)) continue;
        const e = ev(x); if (e < 0.15) continue;
        const k = x.t + x.side, o = best.get(k);
        if (!o || e > o.e + 0.03 || (Math.abs(e - o.e) <= 0.03 && x.p > o.p)) best.set(k, { ...x, e, coin: c.coin });
      }
      model.push(...best.values());
    }
    const sim = (events, from, to, maxOpen, risk) => {
      const ev2 = events.filter(x => x.t >= from && x.t <= to).sort((a, b) => a.t - b.t || (b.e || 0) - (a.e || 0));
      let open = [], closed = []; const take = [];
      for (const x of ev2) {
        open = open.filter(o => { if (o.tEnd <= x.t) { closed.push(o); return false; } return true; });
        if (open.length >= maxOpen || open.some(o => o.coin === x.coin)) continue;
        open.push(x); take.push(x);
      }
      closed.push(...open); closed.sort((a, b) => a.tEnd - b.tEnd);
      let eq = 0, peak = 0, dd = 0; for (const x of closed) { eq += x.R * risk; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
      const months = (to - from) / (30 * 864e5);
      return { take, months, perMonth: eq / months, dd };
    };
    const show = (lbl, r) => {
      console.log(`\n--- ${lbl}: ${r.months.toFixed(1)} mies., ${r.take.length} transakcji → ${r.perMonth >= 0 ? '+' : ''}${r.perMonth.toFixed(1)}% mies. (bez procentu składanego), najgłębszy spadek ${r.dd.toFixed(1)}%`);
      for (const tp of ['24h', 'wybicie', 'odbicie']) { const P = r.take.filter(x => x.type === tp); if (!P.length) continue;
        const w = P.filter(x => x.R > 0).length, av = P.reduce((a, x) => a + x.R, 0) / P.length;
        console.log(`   ${tp.padEnd(8)} ${String(P.length).padStart(4)} tr. · na plus ${(w / P.length * 100).toFixed(0)}% · średnio ${av >= 0 ? '+' : ''}${av.toFixed(2)}R${tp === '24h' ? ' · układy 2:1/1:1/1:2: ' + ['big', 'equal', 'safe'].map(l => P.filter(x => x.ly === l).length).join('/') : ''}`); }
    };
    const mFrom = Math.min(...model.map(x => x.t)), mTo = Math.max(...model.map(x => x.t), mFrom);
    console.log(`\n=== Konto E – symulacja całości (ryzyko 0,5% na pozycję, maks. 6 pozycji, 1 na coin, po kosztach) ===`);
    show(`okres testu modelu 24 godz. (${new Date(mFrom).toISOString().slice(0, 10)} – ${new Date(mTo).toISOString().slice(0, 10)}): wszystkie trzy części`, sim([...model, ...daily], mFrom, mTo, 6, 0.5));
    show('ten sam okres: tylko 24 godz.', sim(model, mFrom, mTo, 6, 0.5));
    const dFrom = Math.min(...daily.map(x => x.t)), dTo = Math.max(...daily.map(x => x.t));
    show(`tylko trend dzienny, cała historia (${new Date(dFrom).toISOString().slice(0, 10)} – ${new Date(dTo).toISOString().slice(0, 10)})`, sim(daily, dFrom, dTo, 6, 0.5));
    const half = (dFrom + dTo) / 2;
    show('trend dzienny – 1. połowa', sim(daily, dFrom, half, 6, 0.5));
    show('trend dzienny – 2. połowa', sim(daily, half, dTo, 6, 0.5));
    console.log(`\nCzas: ${((Date.now() - t0) / 60000).toFixed(1)} min`); return;
  }
  if (REV || TREND || PUMP || PULL) {
    const VARS = PULL ? PULL_VARIANTS : PUMP ? PUMP_VARIANTS : TREND ? TREND_VARIANTS : REV_VARIANTS;
    const ALL = coins.flatMap(c => (c.recs.rev || []).map(x => ({ ...x, coin: c.coin }))).sort((a, b) => a.t - b.t);
    for (const vn of Object.keys(VARS)) { const all = ALL.filter(x => x.v === vn);
    const tEnd = all.length ? all[all.length - 1].t : 0;
    const row = (lbl, P) => { const w = P.filter(x => x.r > 0).length, av = P.reduce((a, x) => a + x.r, 0) / (P.length || 1);
      console.log(`${lbl.padEnd(34)} ${String(P.length).padStart(5)} transakcji · na plus ${(w / (P.length || 1) * 100).toFixed(0)}% · średnio ${av >= 0 ? '+' : ''}${av.toFixed(2)}R po kosztach`); };
    const days = all.length ? (tEnd - all[0].t) / 864e5 : 0;
    console.log(`\n=== ${PULL ? 'W trendzie na odbiciu' : PUMP ? 'Short po wystrzale' : TREND ? 'Z trendem' : 'Odwrócenie trendu'} – wersja ${vn} · ${coins.length} coinów · ok. ${days.toFixed(0)} dni ===`);
    row('wszystkie', all); row('LONG', all.filter(x => x.side === 'L')); row('SHORT', all.filter(x => x.side === 'S'));
    const h = all.length >> 1; row('1. połowa okresu', all.slice(0, h)); row('2. połowa okresu', all.slice(h));
    row('ostatnie 3 tygodnie', all.filter(x => x.t >= tEnd - 21 * 864e5));
    if (TREND || PUMP || PULL) { const R = all.map(x => x.r).sort((a, b) => a - b); console.log(`największa wygrana ${R.length ? R[R.length - 1].toFixed(1) : 0}R · średni czas ${(all.reduce((a, x) => a + x.bars, 0) / (all.length || 1)).toFixed(0)} świec · suma ${R.reduce((a, b) => a + b, 0).toFixed(0)}R`); }
    else console.log(`średni stosunek cel/stop: ${(all.reduce((a, x) => a + x.rr, 0) / (all.length || 1)).toFixed(2)}`); }
    console.log(`\nCzas: ${((Date.now() - t0) / 60000).toFixed(1)} min`); return;
  }
  if (EXITS) {
    const cr = coins.filter(c => c.recs[PROD]).map(c => ({ coin: c.coin, L: c.recs[PROD].L.filter(r => r.ex), S: c.recs[PROD].S.filter(r => r.ex) }));
    const byT = new Map();
    for (const c of cr) for (const side of ['L', 'S']) for (const r of c[side]) {
      if (!byT.has(r.t)) byT.set(r.t, new Map()); const m = byT.get(r.t); const prev = m.get(c.coin);
      const cand = { coin: c.coin, side, ...r, lift: r.p - r.prior };
      if (cand.rskill !== null && cand.rskill >= 0.01 && cand.p > BE + 0.02 && cand.lift >= 0.05 && (!prev || cand.lift > prev.lift)) m.set(c.coin, cand);
    }
    const times = [...byT.keys()].sort((a, b) => a - b); const blocked = new Map(); const picks = [];
    for (const t of times) { const cs = [...byT.get(t).values()].sort((a, b) => b.lift - a.lift); let n = 0;
      for (const x of cs) { if (n >= 10) break; const key = x.coin + x.side; if ((blocked.get(key) || 0) > t) continue; blocked.set(key, t + H * STEP); x.rank = n; n++; picks.push(x); } }
    console.log(`\nSposoby zamykania · model ${PROD} · ${picks.length} scenariuszy TOP 10 (2:1, z kosztami 0,1% na stronę)`);
    const costs = picks.map(x => x.cost).sort((a, b) => a - b);
    console.log(`Koszty w R: mediana ${costs[costs.length >> 1].toFixed(3)} · 90% scenariuszy poniżej ${costs[Math.floor(costs.length * 0.9)].toFixed(3)} · max ${costs[costs.length - 1].toFixed(2)}`);
    for (const [lbl, sel] of [['wszystkie', () => true], ['koszt < 0,15R (stop dalej niż ~1,3%)', x => x.cost < 0.15]]) {
      const P = picks.filter(sel); console.log(`--- ${lbl}: ${P.length} scen. ---`);
      EXIT_NAMES.forEach((nm, q) => {
        const R = P.map(x => x.ex[q]), G = P.map(x => x.ex[q] + x.cost); const av = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
        const h1 = R.slice(0, R.length >> 1), h2 = R.slice(R.length >> 1);
        console.log(`${nm.padEnd(48)} netto ${av(R) >= 0 ? '+' : ''}${av(R).toFixed(3)}R | bez kosztów ${av(G) >= 0 ? '+' : ''}${av(G).toFixed(3)}R | na plus ${(R.filter(v => v > 0).length / (R.length || 1) * 100).toFixed(0)}% | połowy ${av(h1).toFixed(2)} / ${av(h2).toFixed(2)}`);
      });
    }
    // ---- Odległość stopu × ostrzejsza selekcja: trafienia i średni wynik po kosztach ----
    {
      const sels = [['TOP 10 (teraz)', x => true], ['TOP 5', x => x.rank < 5], ['TOP 3', x => x.rank < 3], ['przewaga ≥ 8 pkt', x => x.lift >= 0.08], ['przewaga ≥ 10 pkt', x => x.lift >= 0.10], ['skill ≥ 3%', x => x.rskill >= 0.03]];
      console.log(`\n=== Stop i cel (w ATR) × selekcja · trafienia | średnio R po kosztach | liczba (stop min. 1,3%) ===`);
      console.log('selekcja'.padEnd(20) + WIDE.map(([a, b]) => `stop ${a}/cel ${b}`.padEnd(26)).join(''));
      for (const [sn, sf] of sels) {
        let line = sn.padEnd(20);
        for (const [sl, tp] of WIDE) {
          const P = picks.filter(x => sf(x) && x.alt && x.sf * sl >= 0.013);
          const R = P.map(x => x.alt[sl + '/' + tp]); const w = R.filter(v => v > 0).length;
          const av = R.reduce((a, b) => a + b, 0) / (R.length || 1);
          line += `${(w / (R.length || 1) * 100).toFixed(0)}% ${av >= 0 ? '+' : ''}${av.toFixed(2)}R n${R.length}`.padEnd(26);
        }
        console.log(line);
      }
    }
    // ---- Long vs short, całość i ostatnie ~3 tygodnie (stop min. 1,3%, cel 2:1, po kosztach) ----
    {
      const tEnd = picks.length ? picks[picks.length - 1].t : 0, recent = tEnd - 21 * 864e5;
      const row = (lbl, P) => { const R = P.map(x => x.alt['1/2']); const w = R.filter(v => v > 0).length; const av = R.reduce((a, b) => a + b, 0) / (R.length || 1);
        console.log(`${lbl.padEnd(46)} ${String(R.length).padStart(4)} scen. · na plus ${(w / (R.length || 1) * 100).toFixed(0)}% · średnio ${av >= 0 ? '+' : ''}${av.toFixed(2)}R`); };
      console.log(`\n=== LONG vs SHORT (zielone, stop ≥ 1,3%) ===`);
      const liveFrom = Date.parse('2026-11-14T12:00:00Z'), liveTo = Date.parse('2026-11-16T19:40:00Z');
      console.log('--- okres, w którym grał bot na żywo (14.11 12:00 – 16.11 20:40, przed poprawkami) ---');
      for (const [sn, sf] of [['przewaga ≥ 5 pkt (jak bot wtedy)', x => true], ['przewaga ≥ 8 pkt', x => x.lift >= 0.08]]) for (const side of ['L', 'S', 'LS'])
        row(`${sn} · ${side === 'LS' ? 'razem' : side === 'L' ? 'LONG' : 'SHORT'}`, picks.filter(x => sf(x) && side.includes(x.side) && x.t >= liveFrom && x.t <= liveTo && x.alt && x.sf >= 0.013));
      const lp = picks.filter(x => x.t >= liveFrom && x.t <= liveTo);
      console.log('coiny w teście w tym okresie: ' + [...new Set(lp.map(x => x.coin.split(':')[1] + (x.side === 'L' ? '↑' : '↓')))].slice(0, 40).join(' '));
      for (const [sn, sf] of [['przewaga ≥ 5 pkt', x => true], ['przewaga ≥ 8 pkt', x => x.lift >= 0.08]]) for (const side of ['L', 'S']) for (const [pn, pf] of [['cały test', x => true], ['ostatnie 3 tyg.', x => x.t >= recent]]) {
        row(`${sn} · ${side === 'L' ? 'LONG ' : 'SHORT'} · ${pn}`, picks.filter(x => sf(x) && x.side === side && pf(x) && x.alt && x.sf >= 0.013));
      }
    }
    // ---- Symulacja portfela jak w bocie: limit pozycji, łączna dźwignia, koszty rynkowe vs zlecenia z limitem ----
    {
      const cand = new Map(); for (const x of picks) { if (!cand.has(x.t)) cand.set(x.t, []); cand.get(x.t).push(x); }
      const span = (times[times.length - 1] - times[0]) / (30 * 864e5);
      const sim = (maxN, lev, q, fee, maxDir = 99) => {
        let open = [], sumR = 0, n = 0, peak = 0, dd = 0; const closedR = [];
        for (const t of times) {
          open = open.filter(o => { if (o.end <= t) { closedR.push([o.end, o.r]); return false; } return true; });
          for (const x of cand.get(t) || []) {
            if (open.length >= maxN) break;
            if (x.sf < 0.013) continue;                                // stop min. 1,3% jak w aplikacji
            if (open.some(o => o.coin === x.coin)) continue;
            if (open.filter(o => o.side === x.side).length >= maxDir) continue; // limit pozycji w jednym kierunku
            const need = 0.01 / x.sf, used = open.reduce((a, o) => a + o.notional, 0);
            const frac = Math.min(1, (lev - used) / need); if (frac < 0.3) continue;
            const r = frac * (x.gross[q] - fee / x.sf);
            open.push({ coin: x.coin, side: x.side, end: t + x.bars[q] * STEP, r, notional: need * frac }); n++;
          }
        }
        for (const o of open) closedR.push([o.end, o.r]);
        closedR.sort((a, b) => a[0] - b[0]);
        for (const [, r] of closedR) { sumR += r; peak = Math.max(peak, sumR); dd = Math.max(dd, peak - sumR); }
        return { n, perMonth: sumR / span, nPer: n / span, dd };
      };
      console.log(`\n=== Limit pozycji w jednym kierunku (maks. 8 pozycji, dźwignia 3×, zlecenia rynkowe) ===`);
      for (const [q, qn] of [[0, 'zamknięcie na celu'], [3, 'ciągnięcie zysku']]) for (const md of [99, 6, 5, 4]) {
        const r = sim(8, 3, q, 0.002, md);
        console.log(`${qn.padEnd(19)} · ${md === 99 ? 'bez limitu' : 'maks. ' + md + ' w 1 stronę'} → ${r.nPer.toFixed(0).padStart(3)} transakcji/mies. · ${r.perMonth >= 0 ? '+' : ''}${r.perMonth.toFixed(1)}% mies. · najgłębszy spadek ${r.dd.toFixed(1)}%`);
      }
      console.log(`\n=== Portfel jak w bocie (ryzyko 1%/pozycję, okres ${span.toFixed(1)} mies.) ===`);
      for (const [q, qn] of [[0, 'zamknięcie na celu'], [3, 'ciągnięcie zysku']]) for (const [fee, fn] of [[0.002, 'zlecenia rynkowe 0,2%'], [0.0011, 'zlecenia z limitem ~0,11%']])
        for (const [mx, lv] of [[5, 3], [8, 3], [10, 3], [8, 5]]) {
          const r = sim(mx, lv, q, fee);
          console.log(`${qn.padEnd(19)} · ${fn.padEnd(26)} · max ${String(mx).padStart(2)} poz., dźwignia ${lv}× → ${r.nPer.toFixed(0).padStart(3)} transakcji/mies. · ${r.perMonth >= 0 ? '+' : ''}${r.perMonth.toFixed(1)}% mies. · najgłębszy spadek ${r.dd.toFixed(1)}%`);
        }
    }
    if (false) EXIT_NAMES.forEach((nm, q) => {
      const R = picks.map(x => x.ex[q]); const avg = R.reduce((a, b) => a + b, 0) / (R.length || 1);
      const plus = R.filter(v => v > 0).length / (R.length || 1); const sorted = [...R].sort((a, b) => a - b);
      // połowy okresu – czy wynik jest stabilny w czasie
      const h1 = R.slice(0, R.length >> 1), h2 = R.slice(R.length >> 1); const av = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
      console.log(`${nm.padEnd(48)} średnio ${avg >= 0 ? '+' : ''}${avg.toFixed(3)}R | na plus ${(plus * 100).toFixed(0)}% | najlepsza +${sorted[sorted.length - 1].toFixed(1)}R | 1. połowa ${av(h1).toFixed(3)} · 2. połowa ${av(h2).toFixed(3)}`);
    });
    console.log(`\nCzas: ${((Date.now() - t0) / 60000).toFixed(1)} min`); return;
  }
  const variants = {};
  for (const name of ['base', 'btc', 'btcext', 'mtf', 'mtfbtc', 'mtfbtcext', 'breadth', 'btcbreadth']) {
    const cr = coins.filter(c => c.recs[name]).map(c => ({ coin: c.coin, L: c.recs[name].L, S: c.recs[name].S }));
    if (cr.length) variants[name] = cr;
  }
  // wersje skalibrowane dla modeli z aplikacji
  for (const name of ['mtfbtc', 'btc', 'btcext', 'base']) if (variants[name] && (name === { '1h': 'mtfbtc', '4h': 'btc', '7d': 'btc', '7dd': 'btcext', '3dd': 'btcext', '4dd': 'btcext', '5dd': 'btcext', '6dd': 'btcext', '8dd': 'btcext', '10dd': 'btcext', '1d4': 'btc', '2d4': 'btc', '1d': 'btcext', '30d': 'btcext' }[IV])) variants[name + '+kalibracja'] = calibrate(variants[name], H);

  const byLift = (a, b) => b.lift - a.lift || b.p - a.p;
  const byP = (a, b) => b.p - a.p;
  const passed = x => x.rskill !== null && x.rskill > 0;
  const top = x => x.rskill !== null && x.rskill >= 0.01 && x.p > BE + 0.02 && x.lift >= 0.05;
  const against = x => x.bt !== null && x.bt !== undefined && ((x.side === 'L' && x.bt < -0.5) || (x.side === 'S' && x.bt > 0.5));
  const withBtcOrFlat = x => x.bt === null || x.bt === undefined || !((x.side === 'L' && x.bt < -0.5) || (x.side === 'S' && x.bt > 0.5));
  const withBtc = x => x.bt !== null && x.bt !== undefined && ((x.side === 'L' && x.bt > 0.5) || (x.side === 'S' && x.bt < -0.5));
  const rules = {
    'APLIKACJA (test zdany, p>próg, wg przewagi)': { filter: x => passed(x) && x.p > BE + 0.02, sort: byLift, top: 10 },
    'jw. ale wg procentu': { filter: x => passed(x) && x.p > BE + 0.02, sort: byP, top: 10 },
    'jw. + przewaga ≥5 pkt': { filter: x => passed(x) && x.p > BE + 0.02 && x.lift >= 0.05, sort: byLift, top: 10 },
    'jw. + przewaga ≥8 pkt': { filter: x => passed(x) && x.p > BE + 0.02 && x.lift >= 0.08, sort: byLift, top: 10 },
    'test mocniej zdany (skill ≥1%)': { filter: x => x.rskill !== null && x.rskill >= 0.01 && x.p > BE + 0.02, sort: byLift, top: 10 },
    'bez testu (tylko p>próg)': { filter: x => x.p > BE + 0.02, sort: byLift, top: 10 },
    'TOP 5 zamiast 10': { filter: x => passed(x) && x.p > BE + 0.02, sort: byLift, top: 5 },
    'p ≥ 45%': { filter: x => passed(x) && x.p >= 0.45, sort: byLift, top: 10 },
    'przewaga ≥5 pkt + skill ≥1%': { filter: x => x.rskill !== null && x.rskill >= 0.01 && x.p > BE + 0.02 && x.lift >= 0.05, sort: byLift, top: 10 },
    'NOWY TOP (≥5 pkt + skill ≥1%)': { filter: top, sort: byLift, top: 10 },
    'NOWY TOP bez scenariuszy pod prąd BTC': { filter: x => top(x) && !against(x), sort: byLift, top: 10 },
    'NOWY TOP + p ≥ 60%': { filter: x => top(x) && x.p >= 0.6, sort: byLift, top: 10 },
    'NOWY TOP + p ≥ 55%': { filter: x => top(x) && x.p >= 0.55, sort: byLift, top: 10 },
    'NOWY TOP, BTC silny trend (|t|>2) – tylko w jego stronę': { filter: x => top(x) && !(x.bt !== null && x.bt !== undefined && ((x.side === 'L' && x.bt < -2) || (x.side === 'S' && x.bt > 2))), sort: byLift, top: 10 },
    'NOWY TOP z trendem coina': { filter: x => top(x) && x.ct !== null && ((x.side === 'L' && x.ct > 0) || (x.side === 'S' && x.ct < 0)), sort: byLift, top: 10 },
    'NOWY TOP z trendem coina i BTC': { filter: x => top(x) && x.ct !== null && withBtcOrFlat(x) && ((x.side === 'L' && x.ct > 0) || (x.side === 'S' && x.ct < 0)), sort: byLift, top: 10 },
    'NOWY TOP zgodnie z nastrojem rynku': { filter: x => top(x) && x.br !== null && ((x.side === 'L' && x.br > 0) || (x.side === 'S' && x.br < 0)), sort: byLift, top: 10 },
    'NOWY TOP tylko zgodnie z BTC': { filter: x => top(x) && withBtc(x), sort: byLift, top: 10 },
    'APLIKACJA bez pod prąd BTC': { filter: x => passed(x) && x.p > BE + 0.02 && !against(x), sort: byLift, top: 10 },
    'przewaga ≥6 pkt': { filter: x => passed(x) && x.p > BE + 0.02 && x.lift >= 0.06, sort: byLift, top: 10 },
  };
  console.log(`\nUkład ${MODE} (cel ${LEV[0]}×ATR, stop ${LEV[1]}×ATR) · próg opłacalności ${(BE * 100).toFixed(0)}% · wynik R: cel +${RW}, stop −1, brak rozstrzygnięcia 0`);
  for (const [vn, cr] of Object.entries(variants)) {
    console.log(`\n=== MODEL: ${vn} ===`);
    for (const [rn, rule] of Object.entries(rules)) {
      if (!/^NOWY TOP|^APLIKACJA/.test(rn)) continue;
      const r = simulate(cr, rule, H);
      console.log(`${rn.padEnd(46)} scenariuszy ${String(r.n).padStart(5)} | trafione ${(r.hit * 100).toFixed(1)}% | średnio ${r.avgR >= 0 ? '+' : ''}${r.avgR.toFixed(3)}R`);
    }
  }
  console.log(`\nCzas: ${((Date.now() - t0) / 60000).toFixed(1)} min`);
}

// ---------- Tryb auto: porównanie stałych układów z automatycznym wyborem ----------
function autoReport(coins, H, t0) {
  const RWL = { big: 2, equal: 1, safe: 0.5 }, BEL = { big: 1 / 3, equal: 0.5, safe: 2 / 3 };
  const ev = x => x.p * (x.rw + 1) - 1;   // oczekiwany wynik w R przy tej szansie
  const names = [...new Set(coins.flatMap(c => Object.keys(c.recs).map(k => k.split('|')[0])))];
  const top = x => x.rskill !== null && x.rskill >= 0.01 && x.p > x.be + 0.02 && x.p - x.prior >= 0.05;
  const trend = x => x.ct !== null && ((x.side === 'L' && x.ct > 0) || (x.side === 'S' && x.ct < 0));
  for (const nm of names) {
    // kandydaci: czas → coin → lista (układ × kierunek)
    const byT = new Map();
    for (const c of coins) for (const ly of ['big', 'equal', 'safe']) {
      const R = c.recs[nm + '|' + ly]; if (!R) continue;
      for (const side of ['L', 'S']) for (const r of R[side]) {
        if (!byT.has(r.t)) byT.set(r.t, new Map()); const m = byT.get(r.t);
        if (!m.has(c.coin)) m.set(c.coin, []);
        m.get(c.coin).push({ coin: c.coin, side, ly, rw: RWL[ly], be: BEL[ly], ...r, lift: r.p - r.prior });
      }
    }
    const times = [...byT.keys()].sort((a, b) => a - b);
    const sim = (allow, pick, sort, extra = () => true) => {
      const blocked = new Map(); let win = 0, loss = 0, none = 0, sumR = 0; const used = { big: 0, equal: 0, safe: 0 };
      for (const t of times) {
        const cands = [];
        for (const list of byT.get(t).values()) {
          const ok = list.filter(x => allow(x.ly) && top(x) && extra(x)); if (!ok.length) continue;
          cands.push(ok.sort(pick)[0]);
        }
        cands.sort(sort); let taken = 0;
        for (const x of cands) {
          if (taken >= 10) break; const key = x.coin + x.side; if ((blocked.get(key) || 0) > t) continue;
          blocked.set(key, t + H * STEP); taken++; used[x.ly]++;
          if (x.y === 1) { win++; sumR += x.rw; } else if (x.y === -1) { loss++; sumR -= 1; } else none++;
        }
      }
      const n = win + loss + none;
      return { n, hit: win + loss ? win / (win + loss) : 0, avgR: n ? sumR / n : 0, used };
    };
    const byLift = (a, b) => b.lift - a.lift || b.p - a.p, byEV = (a, b) => ev(b) - ev(a) || b.lift - a.lift;
    const rows = [
      ['stały 2:1', l => l === 'big', byLift, byLift],
      ['stały 1:1', l => l === 'equal', byLift, byLift],
      ['stały 1:2', l => l === 'safe', byLift, byLift],
      ['AUTO: najlepszy układ coina, TOP wg zysku', () => true, byEV, byEV],
      ['AUTO: najlepszy układ coina, TOP wg przewagi', () => true, byEV, byLift],
      ['AUTO tylko 2:1 lub 1:1, wg zysku', l => l !== 'safe', byEV, byEV],
    ];
    console.log(`\n=== MODEL: ${nm} · horyzont ${IV} ===`);
    for (const tr of [false, true]) {
      if (tr) console.log('--- tylko scenariusze zgodne z trendem coina ---');
      for (const [label, allow, pick, sort] of rows) {
        const r = sim(allow, pick, sort, tr ? trend : undefined);
        console.log(`${label.padEnd(44)} scen. ${String(r.n).padStart(5)} | trafione ${(r.hit * 100).toFixed(1)}% | średnio ${r.avgR >= 0 ? '+' : ''}${r.avgR.toFixed(3)}R | układy 2:1/1:1/1:2: ${r.used.big}/${r.used.equal}/${r.used.safe}`);
      }
    }
  }
  console.log(`\nCzas: ${((Date.now() - t0) / 60000).toFixed(1)} min`);
}

if (isMainThread) main().catch(e => { console.error(e); process.exit(1); });
else worker();

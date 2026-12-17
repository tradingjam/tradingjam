// Silnik analizy – wspólny dla aplikacji (telefon) i skanera (serwer GitHub).
// Dla każdego coina i interwału osobno trenuje model na historii tego coina
// i liczy prawdopodobieństwo 3 scenariuszy: wzrost / spadek / konsolidacja.

// Interwał -> horyzont scenariusza (H świec) i wielkość ruchu (m × ATR)
const CFG = {
  // trainWin: model uczy się tylko na ostatnich N świecach (1.12.2026: 1200 świec ≈ 50 dni – backtest 1h: +0,10R zamiast +0,03R, lepiej w obu połowach testu)
  '1h': { label: '1h', H: 24, m: 2, horizonTxt: '24 godz.', trainWin: 1200 },
  '4h': { label: '4h', H: 18, m: 2, horizonTxt: '3 dni', trainWin: 1200 }, // 1200 świec 4h ≈ 200 dni (backtest: 2. połowa +0,14R zamiast −0,18R)
  '1d': { label: '1D', H: 14, m: 2, horizonTxt: '14 dni' },
  // 30 dni ze świec dziennych: cel/stop skalowane √(30/14) ≈ 1,46 – ruch realny na miesiąc
  '30d': { label: '1D', H: 30, m: 2 * 1.46, horizonTxt: '30 dni', scale: 1.46, bars: '1d' },
  // 7 dni (15.12.2026, tylko do backtestu – pomysł Pawła): świece 4h, 42 świece; cel/stop skalowane jak pierwiastek z czasu (√(42/18) ≈ 1,53)
  '7d': { label: '4h', H: 42, m: 2 * 1.53, horizonTxt: '7 dni', scale: 1.53, bars: '4h' },
  // 17.12.2026: krótsze horyzonty na świecach 4h – tylko backtest
  '1d4': { label: '4h', H: 6, m: 2 * 0.577, horizonTxt: '24 godz.', scale: 0.577, bars: '4h', trainWin: 1200 },
  '2d4': { label: '4h', H: 12, m: 2 * 0.816, horizonTxt: '2 dni', scale: 0.816, bars: '4h', trainWin: 1200 },
  // 7 dni ze świec dziennych (jak 14 dni, tylko krótszy horyzont; cel/stop × √(7/14) ≈ 0,71)
  '7dd': { label: '1D', H: 7, m: 2 * 0.71, horizonTxt: '7 dni', scale: 0.71, bars: '1d' },
  // 3 dni ze świec dziennych – tylko do backtestu (cel/stop × √(3/14) ≈ 0,46)
  '3dd': { label: '1D', H: 3, m: 2 * 0.46, horizonTxt: '3 dni', scale: 0.46, bars: '1d' },
  '4dd': { label: '1D', H: 4, m: 2 * 0.535, horizonTxt: '4 dni', scale: 0.535, bars: '1d' }, // 16.12.2026: tylko backtest
  '5dd': { label: '1D', H: 5, m: 2 * 0.598, horizonTxt: '5 dni', scale: 0.598, bars: '1d' }, // 17.12.2026: tylko backtest
  '6dd': { label: '1D', H: 6, m: 2 * 0.655, horizonTxt: '6 dni', scale: 0.655, bars: '1d' }, // 17.12.2026: tylko backtest
  '8dd': { label: '1D', H: 8, m: 2 * 0.756, horizonTxt: '8 dni', scale: 0.756, bars: '1d' }, // 17.12.2026: tylko backtest
  '10dd': { label: '1D', H: 10, m: 2 * 0.845, horizonTxt: '10 dni', scale: 0.845, bars: '1d' }, // 17.12.2026: tylko backtest
};
// 14 dni ze świec 4h – dla coinów z krótką historią dzienną. 84 świece = 14 dni,
// zmienność 4h × √6 ≈ zmienność dzienna, więc ruch skalujemy o 2,45.
const ALT_CFG = {
  '1d4h': { label: '4h', H: 84, m: 2 * 2.45, horizonTxt: '14 dni', scale: 2.45 },
  // 3 dni dla młodego coina: 72 świece 1h, cel/stop skalowane √4 = 2 (ATR 1h → ATR 4h)
  '4h1h': { label: '1h', H: 72, m: 2 * 2, horizonTxt: '3 dni', scale: 2 },
  '30d4h': { label: '4h', H: 180, m: 2 * 2.45 * 1.46, horizonTxt: '30 dni', scale: 2.45 * 1.46 },
};
const MIN_DAILY = 200; // min. liczba świec dziennych dla zwykłej prognozy 14 dni
const VALID_N = 1000;    // ile ostatnich sytuacji do testu skuteczności
const REFIT_EVERY = 200; // co ile świec model jest douczany w teście
// Tryb „Bezpieczny cel”: bliższy cel (1× ATR), dalszy stop (2× ATR) – wyższa szansa trafienia, gorszy stosunek zysku do ryzyka
const SAFE = { target: 1, stop: 2, thr: 0.65 };
// Tryb „Duży cel” (2:1): cel 2× ATR, stop 1× ATR – rzadziej trafia, ale wygrana jest 2× większa od straty
const BIG = { target: 2, stop: 1, thr: 0.40 };
const BREAK_EVEN = SAFE.stop / (SAFE.target + SAFE.stop); // 66,7% – próg opłacalności przy celu 1:2
// Próg opłacalności = stop / (cel + stop)
const MODE_BE = { safe: BREAK_EVEN, big: BIG.stop / (BIG.target + BIG.stop), equal: 0.5 };
const MODE_RR = { safe: '1:2', big: '2:1', equal: '1:1' };
const HISTORY = 3000;    // ile świec historii pobierać na interwał
const WARMUP = 60;
const REGIME_X = 4;
const TREND_MIN = 0.5;     // min. odległość od EMA50 (w ATR), żeby mówić o wyraźnym trendzie        // historia: min. 4× wzrost (lub spadek do 1/4) = „jeden trend”       // świece na rozgrzanie wskaźników
const EDGE_MIN = 0.15;   // próg przewagi P(wzrost) - P(spadek) dla sygnału

function parseKlines(raw) {
  const t = [], o = [], h = [], l = [], c = [], v = [], tb = [];
  for (const r of raw) {
    t.push(r[0]); o.push(+r[1]); h.push(+r[2]); l.push(+r[3]);
    c.push(+r[4]); v.push(+r[5]); tb.push(+r[9]); // r[9] = wolumen kupujących (taker buy)
  }
  return { t, o, h, l, c, v, tb };
}

function ema(a, n) {
  const k = 2 / (n + 1); const out = new Array(a.length); let e = a[0];
  for (let i = 0; i < a.length; i++) { e = i === 0 ? a[0] : a[i] * k + e * (1 - k); out[i] = e; }
  return out;
}
function smaArr(a, n) {
  const out = new Array(a.length).fill(NaN); let s = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) out[i] = s / n; }
  return out;
}
function rsiArr(c, n = 14) {
  const out = new Array(c.length).fill(NaN); let g = 0, lo = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1]; const up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up; lo += dn; if (i === n) { g /= n; lo /= n; out[i] = lo === 0 ? 100 : 100 - 100 / (1 + g / lo); } }
    else { g = (g * (n - 1) + up) / n; lo = (lo * (n - 1) + dn) / n; out[i] = lo === 0 ? 100 : 100 - 100 / (1 + g / lo); }
  }
  return out;
}
function atrArr(h, l, c, n = 14) {
  const out = new Array(c.length).fill(NaN); let a = 0;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    if (i <= n) { a += tr; if (i === n) { a /= n; out[i] = a; } }
    else { a = (a * (n - 1) + tr) / n; out[i] = a; }
  }
  return out;
}

// Cechy opisujące "jak wygląda wykres" w danej świecy
// Kontekst rynku (BTC) w tej samej świecy: trend BTC (odległość od EMA50 w ATR) i ruch z ostatnich 6 świec
function btcContext(kb) {
  if (!kb || !kb.c || kb.c.length < 60) return null;
  const e50 = ema(kb.c, 50), atr = atrArr(kb.h, kb.l, kb.c, 14); const t = [], v = [];
  for (let i = 6; i < kb.c.length; i++) {
    const a = atr[i]; if (!(a > 0)) continue;
    t.push(kb.t[i]); v.push([(kb.c[i] - e50[i]) / a, (kb.c[i] - kb.c[i - 6]) / a]);
  }
  return { t, v };
}
// ctx: kontekst BTC ({t, v} – bierzemy ostatnią świecę BTC nie późniejszą niż świeca coina)
// k4: świece 4h tego samego coina – dla modelu 1h dokładamy trend, RSI i nachylenie z ostatniej ZAMKNIĘTEJ świecy 4h
function buildFeatures(k, ctx, k4) {
  const f4 = k4 ? buildFeatures(k4).raw : null; let j4 = 0, jb = 0;
  const { h, l, c, v, tb } = k; const n = c.length;
  const e20 = ema(c, 20), e50 = ema(c, 50), atr = atrArr(h, l, c, 14), rsi = rsiArr(c, 14), vs = smaArr(v, 20);
  const F = new Array(n).fill(null); const raw = new Array(n).fill(null);
  for (let i = WARMUP; i < n; i++) {
    const a = atr[i]; if (!(a > 0)) continue;
    let sv6 = 0, st6 = 0, sv12 = 0, sd12 = 0;
    for (let j = i - 5; j <= i; j++) { sv6 += v[j]; st6 += tb[j]; }
    for (let j = i - 11; j <= i; j++) { sv12 += v[j]; sd12 += 2 * tb[j] - v[j]; }
    let hi = -Infinity, lo = Infinity;
    for (let j = i - 19; j <= i; j++) { if (h[j] > hi) hi = h[j]; if (l[j] < lo) lo = l[j]; }
    const v3 = (v[i] + v[i - 1] + v[i - 2]) / 3;
    const r = {
      trend: (c[i] - e50[i]) / a,              // odległość od EMA50 w ATR
      slope: (e20[i] - e20[i - 5]) / a,        // nachylenie EMA20
      rsi: rsi[i],
      volRatio: vs[i] > 0 ? v3 / vs[i] : 1,    // wolumen vs średnia
      buy: sv6 > 0 ? st6 / sv6 : 0.5,          // udział kupujących (taker buy)
      cvd: sv12 > 0 ? sd12 / sv12 : 0,         // delta wolumenu kupno-sprzedaż
      range: hi > lo ? (c[i] - lo) / (hi - lo) : 0.5, // pozycja w zakresie 20 świec
      atr: a,
    };
    raw[i] = r;
    F[i] = [r.trend, r.slope, r.rsi / 100, Math.log(Math.max(r.volRatio, 1e-3)), r.buy - 0.5, r.cvd, r.range];
    if (k4) {
      while (j4 + 1 < k4.t.length && k4.t[j4 + 1] + 4 * 36e5 <= k.t[i] + 36e5) j4++;
      const r4 = k4.t[j4] + 4 * 36e5 <= k.t[i] + 36e5 ? f4[j4] : null;
      if (!r4) { F[i] = null; raw[i] = null; continue; }
      F[i].push(r4.trend, r4.rsi / 100, r4.slope);
    }
    if (ctx) {
      while (jb + 1 < ctx.t.length && ctx.t[jb + 1] <= k.t[i]) jb++;
      if (!ctx.t.length || ctx.t[jb] > k.t[i]) { F[i] = null; raw[i] = null; continue; }
      const b = ctx.v[jb]; F[i].push(...b); r.btcTrend = b[0];
    }
  }
  return { F, raw };
}

// Co się wydarzyło po każdej świecy: 1 = najpierw +mUp·ATR, -1 = najpierw -mDn·ATR, 0 = ani to, ani to
function outcomes(k, raw, H, m, mDn) {
  if (mDn === undefined) mDn = m;
  const { h, l, c } = k; const n = c.length; const Y = new Array(n).fill(null);
  for (let i = 0; i < n - H; i++) {
    const r = raw[i]; if (!r) continue;
    const up = c[i] + m * r.atr, dn = c[i] - mDn * r.atr; let y = 0;
    for (let j = i + 1; j <= i + H; j++) {
      const hu = h[j] >= up, hd = l[j] <= dn;
      if (hu && hd) { y = 0; break; }
      if (hu) { y = 1; break; }
      if (hd) { y = -1; break; }
    }
    Y[i] = y;
  }
  return Y;
}

function zscore(F) {
  const rows = F.filter(Boolean); const d = rows[0].length;
  const mu = new Array(d).fill(0), sd = new Array(d).fill(0);
  for (const r of rows) for (let q = 0; q < d; q++) mu[q] += r[q] / rows.length;
  for (const r of rows) for (let q = 0; q < d; q++) sd[q] += (r[q] - mu[q]) ** 2 / rows.length;
  for (let q = 0; q < d; q++) sd[q] = Math.sqrt(sd[q]) || 1;
  return F.map(r => (r ? r.map((x, q) => (x - mu[q]) / sd[q]) : null));
}

// Normalizacja bez zaglądania w przyszłość: średnia i rozrzut liczone tylko z wierszy do indeksu `upto` włącznie.
// W teście walk-forward każde douczenie modelu używa statystyk z danych dostępnych w chwili douczenia.
function zstats(F, upto) {
  let d = 0, cnt = 0; for (let i = 0; i <= upto && i < F.length; i++) if (F[i]) { d = F[i].length; break; }
  const mu = new Array(d).fill(0), sd = new Array(d).fill(0);
  for (let i = 0; i <= upto && i < F.length; i++) if (F[i]) { cnt++; for (let q = 0; q < d; q++) mu[q] += F[i][q]; }
  if (!cnt) return null;
  for (let q = 0; q < d; q++) mu[q] /= cnt;
  for (let i = 0; i <= upto && i < F.length; i++) if (F[i]) for (let q = 0; q < d; q++) sd[q] += (F[i][q] - mu[q]) ** 2;
  for (let q = 0; q < d; q++) sd[q] = Math.sqrt(sd[q] / cnt) || 1;
  return { mu, sd };
}
const applyZ = (F, st) => F.map(r => (r && st ? r.map((x, q) => (x - st.mu[q]) / st.sd[q]) : null));
// fz(t) → tablica Z znormalizowana statystykami z wierszy ≤ t (z pamięcią podręczną)
function foldZ(F) { const cache = new Map(); return t => { if (!cache.has(t)) cache.set(t, applyZ(F, zstats(F, t))); return cache.get(t); }; }

function baseRates(Y, idx) {
  let u = 0, dn = 0, nn = 0;
  for (const i of idx) { if (Y[i] === 1) u++; else if (Y[i] === -1) dn++; else nn++; }
  const t = idx.length || 1; return [u / t, dn / t, nn / t];
}

// Model dobrany do coina: regresja logistyczna (3 scenariusze) trenowana na historii TEGO coina
const L2 = 0.3, ITERS = 200, LR = 0.5;
function fitModel(Z, Y, idx, init, l2 = L2) {
  const d = Z[idx[0]].length; const n = idx.length; const prior = baseRates(Y, idx);
  const W = init ? init.map(r => r.slice()) : [0, 1, 2].map(c => {
    const r = new Array(d + 1).fill(0); r[d] = Math.log(Math.max(prior[c], 0.02)); return r;
  });
  const G = [0, 1, 2].map(() => new Array(d + 1).fill(0)); const z = [0, 0, 0];
  for (let it = 0; it < ITERS; it++) {
    for (const g of G) g.fill(0);
    for (const i of idx) {
      const x = Z[i]; const y = Y[i] === 1 ? 0 : Y[i] === -1 ? 1 : 2;
      for (let c = 0; c < 3; c++) { let s = W[c][d]; for (let q = 0; q < d; q++) s += W[c][q] * x[q]; z[c] = s; }
      const mx = Math.max(z[0], z[1], z[2]); const e0 = Math.exp(z[0] - mx), e1 = Math.exp(z[1] - mx), e2 = Math.exp(z[2] - mx);
      const S = e0 + e1 + e2; const p = [e0 / S, e1 / S, e2 / S];
      for (let c = 0; c < 3; c++) { const gc = p[c] - (c === y ? 1 : 0); const Gc = G[c]; for (let q = 0; q < d; q++) Gc[q] += gc * x[q]; Gc[d] += gc; }
    }
    for (let c = 0; c < 3; c++) for (let q = 0; q <= d; q++) W[c][q] -= LR * (G[c][q] / n + (q < d ? l2 * W[c][q] : 0));
  }
  return { W, prior };
}
function predictP(model, x) {
  const { W } = model; const d = x.length; const z = [0, 1, 2].map(c => { let s = W[c][d]; for (let q = 0; q < d; q++) s += W[c][q] * x[q]; return s; });
  const mx = Math.max(...z); const e = z.map(v => Math.exp(v - mx)); const S = e[0] + e[1] + e[2];
  return e.map(v => v / S);
}

function brier(p, y) {
  const t = [y === 1 ? 1 : 0, y === -1 ? 1 : 0, y === 0 ? 1 : 0];
  return (p[0] - t[0]) ** 2 + (p[1] - t[1]) ** 2 + (p[2] - t[2]) ** 2;
}

// Model kierunkowy dla trybu „Bezpieczny cel”. Y: 1 = cel pierwszy, -1 = stop pierwszy, 0 = nic
function dirModel(Z, Y, labelled, cur, H, thr, F) {
  const fz = typeof F === 'function' ? F : F ? foldZ(F) : null; let Zc = Z;
  let skill = null, hiHit = null, hiN = 0, nVal = 0;
  if (labelled.length >= 500) {
    const vs = labelled.slice(Math.max(300 + H, labelled.length - VALID_N));
    let bm = 0, bb = 0, hits = 0, cnt = 0, model = null, fittedAt = -Infinity;
    for (const t of vs) {
      if (t - fittedAt >= REFIT_EVERY) { if (fz) Zc = fz(t); model = fitModel(Zc, Y, labelled.filter(i => i <= t - H), model && model.W); fittedAt = t; }
      const p = predictP(model, Zc[t]);
      bm += brier(p, Y[t]); bb += brier(model.prior, Y[t]);
      if (p[0] >= thr) { cnt++; if (Y[t] === 1) hits++; }
    }
    skill = bb > 0 ? 1 - bm / bb : 0; hiN = cnt; hiHit = cnt ? hits / cnt : null; nVal = vs.length;
  }
  const model = fitModel(Z, Y, labelled); const p = predictP(model, Z[cur]);
  return { p: p[0], prior: model.prior[0], skill, hiHit, hiN, nVal, weak: skill === null || skill <= 0 };
}

function analyze(k, iv, ctx, k4) {
  const cfg = CFG[iv] || ALT_CFG[iv];
  const { H, m, horizonTxt, label } = cfg; const scale = cfg.scale || 1;
  const n = k.c.length; const cur = n - 2; // ostatnia ZAMKNIĘTA świeca
  const { F, raw } = buildFeatures(k, ctx, k4);
  if (!F[cur]) return { error: 'Za mało danych' };
  const Z = zscore(F); const fz = foldZ(F); // fz: normalizacja walk-forward (bez danych z przyszłości)
  const Y = outcomes(k, raw, H, m);
  const labelled = [];
  for (let i = 0; i <= cur - H; i++) if (Z[i] && Y[i] !== null) labelled.push(i);
  if (labelled.length < 120) return { error: 'Za krótka historia coina' };
  const TW = cfg.trainWin || 0; // okno nauki modelu (0 = cała historia)

  // Test skuteczności (walk-forward): model uczy się tylko na przeszłości i przewiduje kolejne sytuacje
  let skill = null, dirHit = null, dirN = 0, nVal = 0;
  if (labelled.length >= 500) {
    const vs = labelled.slice(Math.max(300 + H, labelled.length - VALID_N)); // min. 300 świec nauki przed testem
    let bm = 0, bb = 0, hits = 0, cnt = 0;
    let model = null, fittedAt = -Infinity; let Zc = Z;
    for (const t of vs) {
      if (t - fittedAt >= REFIT_EVERY) {
        const train = labelled.filter(i => i <= t - H && (!TW || i > t - H - TW));
        Zc = fz(t); // normalizacja tylko z danych do chwili douczenia
        model = fitModel(Zc, Y, train, model && model.W); fittedAt = t;
      }
      const p = predictP(model, Zc[t]);
      bm += brier(p, Y[t]); bb += brier(model.prior, Y[t]);
      const e = p[0] - p[1];
      if (Math.abs(e) >= EDGE_MIN) { cnt++; if ((e > 0 && Y[t] === 1) || (e < 0 && Y[t] === -1)) hits++; }
    }
    skill = bb > 0 ? 1 - bm / bb : 0; dirN = cnt; dirHit = cnt > 0 ? hits / cnt : null; nVal = vs.length;
  }

  const model = fitModel(Z, Y, TW ? labelled.filter(i => i > cur - H - TW) : labelled);
  const p = predictP(model, Z[cur]); const prior = model.prior;
  const edge = p[0] - p[1];
  const signal = edge >= EDGE_MIN ? 'KUPNO' : edge <= -EDGE_MIN ? 'SPRZEDAŻ' : 'NEUTRALNY';
  const weak = skill === null || skill <= 0; // test na historii nie wykazał przewagi
  const r = raw[cur]; const price = k.c[cur];
  // Tryb „Bezpieczny cel”: osobne modele dla LONG i SHORT
  const lab = YY => labelled.filter(i => YY[i] !== null);
  const tg = SAFE.target * scale, st = SAFE.stop * scale;
  const YL = outcomes(k, raw, H, tg, st);
  const YS = outcomes(k, raw, H, st, tg).map(y => (y === null ? null : -y));
  const safe = {
    long: dirModel(Z, YL, lab(YL), cur, H, SAFE.thr, fz),
    short: dirModel(Z, YS, lab(YS), cur, H, SAFE.thr, fz),
    levels: { longT: price + tg * r.atr, longS: price - st * r.atr, shortT: price - tg * r.atr, shortS: price + st * r.atr },
  };
  // Tryb „Duży cel” (2:1)
  const tgB = BIG.target * scale, stB = BIG.stop * scale;
  const YLb = outcomes(k, raw, H, tgB, stB);
  const YSb = outcomes(k, raw, H, stB, tgB).map(y => (y === null ? null : -y));
  const big = {
    long: dirModel(Z, YLb, lab(YLb), cur, H, BIG.thr, fz),
    short: dirModel(Z, YSb, lab(YSb), cur, H, BIG.thr, fz),
    levels: { longT: price + tgB * r.atr, longS: price - stB * r.atr, shortT: price - tgB * r.atr, shortS: price + stB * r.atr },
  };
  // Zmiana trendu: czy w ciągu H świec cena zamknie się po drugiej stronie średniej EMA50
  let brk = { side: null };
  if (Math.abs(r.trend) >= TREND_MIN) {
    const side = r.trend > 0 ? 1 : -1;
    const YB = new Array(n).fill(null);
    for (let i = 0; i <= cur - H; i++) {
      const ri = raw[i]; if (!ri || Math.sign(ri.trend) !== side || Math.abs(ri.trend) < TREND_MIN) continue;
      let y = 0;
      for (let j = i + 1; j <= i + H; j++) { const rj = raw[j]; if (rj && Math.sign(rj.trend) === -side) { y = 1; break; } }
      YB[i] = y;
    }
    const labB = labelled.filter(i => YB[i] !== null);
    const e50 = price - r.trend * r.atr;
    if (labB.length >= 60) {
      const m = dirModel(Z, YB, labB, cur, H, 0.5, fz);
      brk = { side: side > 0 ? 'up' : 'down', level: e50, ...m, nHist: labB.length };
    } else brk = { side: side > 0 ? 'up' : 'down', level: e50, p: null, nHist: labB.length };
  }
  // Historia z jednego trendu: coin w całej historii głównie rósł (albo spadał), a teraz idzie w drugą stronę
  let hiC = -Infinity, loC = Infinity;
  for (let i = WARMUP; i <= cur; i++) { if (k.c[i] > hiC) hiC = k.c[i]; if (k.c[i] < loC) loC = k.c[i]; }
  const c0 = k.c[WARMUP];
  let regime = null;
  if (hiC / c0 >= REGIME_X && r.trend < -0.5 && price < hiC * 0.7) regime = { dir: 'up', x: hiC / c0, fromTop: price / hiC - 1 };
  else if (loC / c0 <= 1 / REGIME_X && r.trend > 0.5 && price > loC * 1.4) regime = { dir: 'down', x: loC / c0, fromTop: price / loC - 1 };
  // Średnie kroczące do pokazania (te same co na giełdach: MA5/10/30) + EMA używane przez model
  const sma = nn => { let t = 0; for (let i = cur - nn + 1; i <= cur; i++) t += k.c[i]; return t / nn; };
  const ma = cur >= 50 ? { ma5: sma(5), ma10: sma(10), ma30: sma(30), ema20: ema(k.c, 20)[cur], ema50: ema(k.c, 50)[cur] } : null;
  return {
    ma,
    brk,
    regime,
    src: ALT_CFG[iv] ? ALT_CFG[iv].label : null,
    safe, big,
    iv, label, horizonTxt, H, m, price,
    probs: { up: p[0], down: p[1], side: p[2] }, prior: { up: prior[0], down: prior[1], side: prior[2] },
    edge, signal, weak, skill, dirHit, dirN, nVal, nTrain: labelled.length,
    levels: { up: price + m * r.atr, down: price - m * r.atr }, raw: r, reasons: reasons(r),
  };
}

// Opis wykresu prostym językiem (dla początkujących)
function reasons(r, est) {
  const out = [];
  out.push(r.trend > 0.5 ? `Trend wzrostowy – cena jest wyraźnie powyżej swojej średniej z ostatnich 50 świec`
    : r.trend < -0.5 ? `Trend spadkowy – cena jest wyraźnie poniżej swojej średniej z ostatnich 50 świec`
      : 'Brak wyraźnego trendu – cena kręci się wokół swojej średniej');
  out.push(r.rsi > 70 ? `Rynek „przegrzany” (RSI ${r.rsi.toFixed(0)}) – po mocnych wzrostach często przychodzi korekta`
    : r.rsi < 30 ? `Rynek „wyprzedany” (RSI ${r.rsi.toFixed(0)}) – po mocnych spadkach często przychodzi odbicie`
      : `Siła ruchu neutralna (RSI ${r.rsi.toFixed(0)}) – ani przegrzany, ani wyprzedany`);
  out.push(r.volRatio > 1.5 ? `Duże zainteresowanie – obroty ${r.volRatio.toFixed(1)}× wyższe niż zwykle`
    : r.volRatio < 0.7 ? `Małe zainteresowanie – obroty tylko ${r.volRatio.toFixed(1)}× zwykłych`
      : `Normalne obroty (${r.volRatio.toFixed(1)}× średniej)`);
  const bp = r.buy * 100;
  out.push((bp > 53 ? `Przewagę mają kupujący` : bp < 47 ? `Przewagę mają sprzedający` : `Kupujący i sprzedający w równowadze`)
    + ` – ${bp.toFixed(0)}% ostatnich transakcji to zakupy${est ? ' (szacunek)' : ''}`);
  out.push(r.range > 0.85 ? `Cena przy szczycie z ostatnich 20 świec`
    : r.range < 0.15 ? `Cena przy dołku z ostatnich 20 świec`
      : `Cena w środku zakresu z ostatnich 20 świec (${(r.range * 100).toFixed(0)}% drogi od dołka do szczytu)`);
  return out;
}

// Czynniki, z których korzysta model (do opisu w aplikacji)
const FACTORS = [
  ['Średnia krocząca (EMA 50)', 'jak daleko cena jest od swojej średniej – trend'],
  ['Nachylenie średniej (EMA 20)', 'czy krótki trend przyspiesza, czy hamuje'],
  ['RSI 14', 'czy rynek jest przegrzany albo wyprzedany'],
  ['Wolumen', 'czy obroty są większe czy mniejsze niż zwykle'],
  ['Presja kupujących', 'jaka część ostatnich transakcji to zakupy'],
  ['Delta wolumenu (CVD)', 'czy przez ostatnie 12 świec przeważało kupowanie czy sprzedawanie'],
  ['Pozycja w zakresie', 'czy cena jest przy szczycie czy przy dołku z ostatnich 20 świec'],
  ['Trend Bitcoina (24 godz., 3 dni i 14 dni)', 'czy cały rynek, czyli BTC, rośnie czy spada'],
  ['Trend z wyższego interwału (24 godz.)', 'trend, RSI i nachylenie średniej ze świec 4h'],
  ['Długi trend i siła coina (14 dni)', 'odległość od średniej z 200 dni, położenie w zakresie 3 miesięcy, siła coina względem BTC z 30 dni i czy zmienność jest wyższa niż zwykle'],
];

// Dodatkowe wskaźniki dla 14 i 30 dni (świece dzienne): trend BTC + odległość od EMA200, położenie w zakresie
// 90 dni, siła coina względem BTC z 30 dni, zmienność teraz vs zwykle (ATR14 / ATR100).
// W backteście (120 coinów) podniosły wynik TOP 10 na 14 dni z +0,10R do +0,19R.
function extCtx(k, btcK, btcCtx) {
  const n = k.c.length, tr = new Array(n).fill(0); let e = k.c[0]; const a = 2 / 201;
  const out = { t: [], v: [] }; let jb = 0, jc = 0, s14 = 0, s100 = 0;
  const btcAt = tt => { while (jc + 1 < btcK.t.length && btcK.t[jc + 1] <= tt) jc++; return btcK.t[jc] <= tt ? btcK.c[jc] : null; };
  const b30 = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    tr[i] = i ? Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - k.c[i - 1]), Math.abs(k.l[i] - k.c[i - 1])) : k.h[i] - k.l[i];
    s14 += tr[i] - (i >= 14 ? tr[i - 14] : 0); s100 += tr[i] - (i >= 100 ? tr[i - 100] : 0);
    e = i ? a * k.c[i] + (1 - a) * e : e;
    b30[i] = btcAt(k.t[i]);
    if (i < 200) continue;
    while (jb + 1 < btcCtx.t.length && btcCtx.t[jb + 1] <= k.t[i]) jb++;
    if (btcCtx.t[jb] > k.t[i]) continue;
    const b0 = b30[i], bp = b30[i - 30]; if (!b0 || !bp) continue;
    let hi = -Infinity, lo = Infinity; for (let j = i - 89; j <= i; j++) { if (k.h[j] > hi) hi = k.h[j]; if (k.l[j] < lo) lo = k.l[j]; }
    const pos = hi > lo ? (k.c[i] - lo) / (hi - lo) - 0.5 : 0;
    const rs = Math.log(k.c[i] / k.c[i - 30]) - Math.log(b0 / bp);
    const vr = s100 > 0 ? (s14 / 14) / (s100 / 100) - 1 : 0;
    out.t.push(k.t[i]); out.v.push([...btcCtx.v[jb], Math.max(-1, Math.min(3, k.c[i] / e - 1)), pos, Math.max(-2, Math.min(2, rs)), Math.max(-1, Math.min(3, vr))]);
  }
  return out;
}

// Wskaźniki długiego trendu ze świec dziennych dołożone do kontekstu BTC dla 24 godz. i 3 dni.
// Wartość dnia jest dostępna dopiero po zamknięciu świecy dziennej (bez zaglądania w przyszłość).
function withDailyExt(ctx, kd, btcD) {
  if (!ctx || !kd || !btcD || kd.c.length < 260) return ctx;
  const ext = extCtx(kd, btcD, btcContext(btcD)); if (ext.t.length < 30) return ctx;
  const et = ext.t.map(t => t + 864e5), ev = ext.v.map(v => v.slice(2));
  const out = { t: [], v: [] }; let j = -1;
  for (let i = 0; i < ctx.t.length; i++) {
    while (j + 1 < et.length && et[j + 1] <= ctx.t[i]) j++;
    if (j < 0) continue;
    out.t.push(ctx.t[i]); out.v.push([...ctx.v[i], ...ev[j]]);
  }
  return out.t.length ? out : ctx;
}

// Sygnał „z trendem” na świecach dziennych (backtest 17.11.2026: ok. 75 coinów, 8 lat, 2100 transakcji,
// +0,12R po kosztach, dodatnio w obu połówkach okresu). Ostatnia ZAMKNIĘTA świeca (n − 2):
// LONG gdy zamknięcie > najwyższy szczyt z 55 poprzednich świec, cena nad EMA50 i EMA20 rośnie; SHORT lustrzanie.
// Stop 3×ATR (min. 1,3%), potem ciągnięty: najlepsze dzienne zamknięcie − 3×ATR; bez stałego celu, maks. 42 dni.
const TREND_SIG = { N: 55, m: 3, maxDays: 42 };
function trendSignal(k) {
  const n = k.c.length, i = n - 2; if (i < TREND_SIG.N + 60) return null;
  const { raw } = buildFeatures(k); const r = raw[i]; if (!r || !(r.atr > 0)) return null;
  let hi = -Infinity, lo = Infinity; for (let j = i - TREND_SIG.N; j < i; j++) { if (k.h[j] > hi) hi = k.h[j]; if (k.l[j] < lo) lo = k.l[j]; }
  let side = null;
  if (k.c[i] > hi && r.trend > 0 && r.slope > 0) side = 'LONG'; else if (k.c[i] < lo && r.trend < 0 && r.slope < 0) side = 'SHORT';
  const px = k.c[i];
  if (side) { const d = Math.max(TREND_SIG.m * r.atr, px * 0.013); return { side, kind: 'wybicie', t: k.t[i], price: px, stopPct: +(d / px * 100).toFixed(3), trailPct: +(d / px * 100).toFixed(3), atr: r.atr }; }
  // Odbicie w trendzie (backtest 18.11.2026: 75 coinów, 8 lat, ok. 2100 transakcji, +0,10R po kosztach, obie połówki na plus):
  // trend (≥ 1 ATR od EMA50, EMA20 w tę samą stronę), świeca dotknęła EMA20 i zamknęła się po stronie trendu,
  // wolumen poniżej średniej, RSI 40–60. Stop za świecą + 0,5 ATR (min. 1,3%), potem ciągnięty 2 ATR na zamknięciach dnia.
  let e20 = k.c[0]; const a = 2 / 21; for (let j = 1; j <= i; j++) e20 = a * k.c[j] + (1 - a) * e20;
  if (r.trend <= -1 && r.slope < 0 && k.h[i] >= e20 && px < e20 && r.volRatio < 1 && r.rsi >= 40 && r.rsi <= 60) side = 'SHORT';
  else if (r.trend >= 1 && r.slope > 0 && k.l[i] <= e20 && px > e20 && r.volRatio < 1 && r.rsi >= 40 && r.rsi <= 60) side = 'LONG';
  if (!side) return null;
  const d = Math.max(side === 'LONG' ? px - k.l[i] + 0.5 * r.atr : k.h[i] - px + 0.5 * r.atr, px * 0.013);
  return { side, kind: 'odbicie w trendzie', t: k.t[i], price: px, stopPct: +(d / px * 100).toFixed(3), trailPct: +(2 * r.atr / px * 100).toFixed(3), atr: r.atr };
}

// ---------- Wynik w zwartej postaci (do JSON i do UI) ----------
const r4 = x => (x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const sig = x => (x === null || !isFinite(x) ? null : +x.toPrecision(6));
const cDir = d => ({ p: r4(d.p), prior: r4(d.prior), skill: r4(d.skill), hiHit: r4(d.hiHit), hiN: d.hiN, nVal: d.nVal, weak: d.weak });
const cMode = m => (m ? {
  long: cDir(m.long), short: cDir(m.short),
  levels: { longT: sig(m.levels.longT), longS: sig(m.levels.longS), shortT: sig(m.levels.shortT), shortS: sig(m.levels.shortS) },
} : null);
function compact(a) {
  if (!a || a.error) return { error: a ? a.error : 'Brak danych' };
  const R = a.raw;
  return {
    label: a.label, horizonTxt: a.horizonTxt, m: r4(a.m), price: sig(a.price), src: a.src || null,
    brk: a.brk ? (a.brk.side ? { side: a.brk.side, level: sig(a.brk.level), p: r4(a.brk.p), prior: r4(a.brk.prior), skill: r4(a.brk.skill), hiHit: r4(a.brk.hiHit), hiN: a.brk.hiN || 0, weak: a.brk.p === null || a.brk.p === undefined ? true : a.brk.weak, nHist: a.brk.nHist } : { side: null }) : null,
    ma: a.ma ? { ma5: sig(a.ma.ma5), ma10: sig(a.ma.ma10), ma30: sig(a.ma.ma30), ema20: sig(a.ma.ema20), ema50: sig(a.ma.ema50) } : null,
    regime: a.regime ? { dir: a.regime.dir, x: r4(a.regime.x), fromTop: r4(a.regime.fromTop) } : null,
    probs: { up: r4(a.probs.up), down: r4(a.probs.down), side: r4(a.probs.side) },
    prior: { up: r4(a.prior.up), down: r4(a.prior.down), side: r4(a.prior.side) },
    edge: r4(a.edge), signal: a.signal, weak: a.weak, skill: r4(a.skill),
    dirHit: r4(a.dirHit), dirN: a.dirN, nVal: a.nVal, nTrain: a.nTrain,
    levels: { up: sig(a.levels.up), down: sig(a.levels.down) },
    safe: cMode(a.safe), big: cMode(a.big),
    raw: { trend: r4(R.trend), slope: r4(R.slope), rsi: r4(R.rsi), volRatio: r4(R.volRatio), buy: r4(R.buy), cvd: r4(R.cvd), range: r4(R.range), atr: sig(R.atr) },
  };
}

// Scenariusz dla trybu: 'safe' (cel 1 ATR / stop 2 ATR) lub 'equal' (±2 ATR).
// side: 'long' | 'short' wymusza kierunek; bez niego wybierany jest mocniejszy.
// Zysk w R przy trafionym celu i oczekiwany wynik scenariusza (p × wygrana − (1−p) × strata)
const RW_OF = { big: 2, equal: 1, safe: 0.5 };
const evOf = d => (d && d.p !== null ? d.p * (RW_OF[d.mode] + 1) - 1 : -1);
const passesTop = d => !d.weak && d.p > (MODE_BE[d.mode] || 0.5) + 0.02 && (d.skill || 0) >= 0.01 && liftOf(d) >= 0.05;
// Tryb auto: model sam wybiera układ (2:1, 1:1, 1:2) z najwyższym oczekiwanym wynikiem –
// najpierw spośród układów, które zdały test, potem spośród pozostałych sprawdzonych
function autoOf(a, side) {
  const c = ['big', 'equal', 'safe'].map(m => dirOf(a, m, side)).filter(d => d && d.p !== null && !d.tooWide);
  if (!c.length) return dirOf(a, 'big', side);
  const good = c.filter(passesTop), ok = c.filter(d => !d.weak);
  const pool = good.length ? good : ok.length ? ok : c;
  const best = pool.reduce((x, y) => (evOf(y) > evOf(x) ? y : x));
  return { ...best, auto: true, ev: evOf(best) };
}
function dirOf(a, mode = 'equal', side = null) {
  if (!a || a.error) return null;
  if (mode === 'auto') {
    if (side) return autoOf(a, side);
    const L = autoOf(a, 'long'), S = autoOf(a, 'short');
    if (!L || !S) return L || S;
    const gl = passesTop(L), gs = passesTop(S);
    if (gl !== gs) return gl ? L : S;
    if (L.weak !== S.weak) return L.weak ? S : L;
    return evOf(L) >= evOf(S) ? L : S;
  }
  const mk = (dir, p, hist, target, stop, weak, skill, hiHit, hiN, nVal, md) => ({
    dir, p, hist, target, stop, weak, skill, hiHit, hiN, nVal, mode: md,
    movePct: (target / a.price - 1) * 100, stopPct: (stop / a.price - 1) * 100,
    // cel lub stop poniżej 10% ceny (np. stop −141%) – ruchy zbyt duże na ten horyzont
    tooWide: !(Math.min(target, stop) > a.price * 0.1),
  });
  if (mode === 'safe' || mode === 'big') {
    const S = a[mode]; if (!S) return null;
    const L = S.long, Sh = S.short;
    const lo = mk('LONG', L.p, L.prior, S.levels.longT, S.levels.longS, L.weak, L.skill, L.hiHit, L.hiN, L.nVal, mode);
    const sh = mk('SHORT', Sh.p, Sh.prior, S.levels.shortT, S.levels.shortS, Sh.weak, Sh.skill, Sh.hiHit, Sh.hiN, Sh.nVal, mode);
    if (side === 'long') return lo;
    if (side === 'short') return sh;
    if (lo.weak !== sh.weak) return lo.weak ? sh : lo;
    return lo.p >= sh.p ? lo : sh;
  }
  const long = side ? side === 'long' : a.probs.up >= a.probs.down;
  return mk(long ? 'LONG' : 'SHORT', long ? a.probs.up : a.probs.down, long ? a.prior.up : a.prior.down,
    long ? a.levels.up : a.levels.down, long ? a.levels.down : a.levels.up,
    a.weak, a.skill, a.dirHit, a.dirN, a.nVal, 'equal');
}

// TOP N: najwyższe prawdopodobieństwo; scenariusze bez potwierdzonej przewagi idą na koniec
// Ekstremalny ruch w 24h – historia coina słabo opisuje taką sytuację
const EXTREME_PCT = 40;
const isExtreme = c => Math.abs(c.chg || 0) >= EXTREME_PCT;
// Niska płynność: mały obrót z 24h – pojedyncze knoty łatwo wybijają stop
const LOW_QV = 2e5;
const isIlliquid = c => c && c.qv > 0 && c.qv < LOW_QV;
// Powód braku zaufania: 'short' = za krótka historia do testu, 'noedge' = test nie wykazał przewagi
const weakWhy = d => (!d || !d.weak ? null : d.skill === null || d.skill === undefined ? 'short' : 'noedge');

// Opis statystyczny (neutralny – bez poleceń kupna/sprzedaży): { level, text }
function verdict(d, coin, a) {
  if (d && d.tooWide) return { level: 'avoid', text: `Za duże ruchy na ten horyzont – ${coin.base} zmienia się tak gwałtownie, że cel i stop wypadłyby poza sensowny zakres (stop poniżej zera). Tej statystyki nie da się tu uczciwie pokazać – sprawdź krótszy horyzont.` };
  if (!d) return { level: 'none', text: 'Brak danych.' };
  const be = MODE_BE[d.mode] || 0.5;
  const pc = Math.round(d.p * 100), bc = Math.round(be * 100);
  if (isExtreme(coin)) return { level: 'avoid', text: 'Ekstremalna zmienność – cena zmieniła się o 40% lub więcej w 24h. Historia coina nie opisuje takiej sytuacji, statystyka jest tu niewiarygodna.' };
  if (a && a.regime) return { level: 'avoid', text: `Historia z jednego trendu – dane ${coin.base} pochodzą głównie z okresu silnych ${a.regime.dir === 'up' ? 'wzrostów' : 'spadków'}, a teraz cena idzie w drugą stronę. Statystyka (${d.dir} ${pc}%) może być mocno skrzywiona.` };
  if (weakWhy(d) === 'short') return { level: 'none', text: 'Za młody coin – nie da się sprawdzić, czy ten procent coś znaczy.' };
  if (weakWhy(d) === 'noedge') return { level: 'none', text: 'Wykres nic tu nie mówi – ten procent nie jest lepszy od zwykłej średniej.' };
  if (d.p > be + 0.02) return { level: 'go', text: `Statystycznie: przewaga scenariusza ${d.dir} – ${pc}% przy progu opłacalności ${bc}%.` };
  if (d.p >= be - 0.005) return { level: 'weak', text: `Statystycznie: ${d.dir} ${pc}% – na granicy progu opłacalności ${bc}% (za mały zapas, by mówić o przewadze).` };
  return { level: 'weak', text: `Żaden scenariusz nie przekracza progu opłacalności ${bc}% (najwyżej ${d.dir} ${pc}%). Statystyka nie podpowiada ani longa, ani shorta.` };
}

// ---------- Reguły aplikacji v2 (9.12.2026) ----------
// Tylko TOP 10 w aplikacji i nowa historia wyników (history2.json). Boty i stara historia zostają na regułach v1 (domyślne w rankTop).
// Backtest 9.12.2026 (rok danych, z poślizgiem, wejście od razu, cel 2:1):
//  24 godz.: wszystkie zielone 38% trafień, −45R → tylko z wyraźnym trendem BTC + bez małej zmienności + obrót ≥ 5 mln $: 39–41%, ok. 0R (ostatnie 60 dni +7R)
//  3 dni:    40%, −16R → bez gry pod prąd BTC: 44%, +5,5R, spadek konta 31% → 13%
//  14 dni:   bez zmian (za mało danych do testu)
const RULES2_T = Date.UTC(2026, 11, 9, 8, 0);
const R2_ATRP_1H = 1.46, R2_QV_1H = 5e6;
const btcTrendOf = (coins, iv) => { const b = coins && (coins.find(c => c.ex === 'binance' && c.base === 'BTC') || coins.find(c => c.base === 'BTC')); const r = b && b.res && b.res[iv]; return r && r.raw && typeof r.raw.trend === 'number' ? r.raw.trend : null; };
function rules2Fail(r, bt) {
  const L = r.d.dir === 'LONG';
  if (r.iv === '1h') {
    // 15.12.2026: bez wymogu trendu BTC na 24 godz. – w backteście rocznym (stop 1,5× + ciągnięcie) filtr pogarszał wynik w obu połowach
    const a = r.a, atrp = a && a.raw && a.raw.atr > 0 && a.price > 0 ? a.raw.atr / a.price * 100 : null;
    if (atrp !== null && atrp < R2_ATRP_1H) return 'na 24 godz. za mała zmienność coina';
    if (!(r.coin.qv >= R2_QV_1H)) return 'na 24 godz. obrót poniżej 5 mln $';
  }
  if (r.iv === '4h' && bt !== null && bt !== undefined && (L ? bt < -0.5 : bt > 0.5)) return 'na 3 dni bez gry pod prąd trendu BTC';
  return null;
}
// 17.12.2026: na 24 godz. bez SHORT w dolnej ćwiartce zakresu 20 świec i bez LONG w górnej (backtest roczny: −0,04R → +0,05R,
// lepiej w obu połowach roku, spadki 21% → 10%). Na 7 i 14 dniach filtr szkodził, więc tylko '1h'.
const EDGE_IV = { '1h': 0.25 };
function edgeBlock(r) {
  const e = EDGE_IV[r.iv], rg = r.a && r.a.raw ? r.a.raw.range : null;
  if (e === undefined || typeof rg !== 'number' || !r.d) return false;
  return r.d.dir === 'SHORT' ? rg <= e : rg >= 1 - e;
}
function rankTop(coins, iv, dir = 'all', n = 10, mode = 'equal', opts = {}) {
  const rows = [];
  const bt = opts.rules === 2 ? (opts.btcTrend !== undefined ? opts.btcTrend : btcTrendOf(coins, iv)) : null;
  for (const c of coins) {
    const a = c.res && c.res[iv];
    if ((opts.dirBy === 'lift' || iv === '7dd') && dir === 'all') { // 7 dni: kierunek wg przewagi, jak w backteście
      // 12.12.2026 (audyt, pomiar w cieniu): oba kierunki oceniane osobno, wybór wg grupy, potem przewagi nad normą
      const cand = ['long', 'short'].map(sd => dirOf(a, mode, sd)).filter(d => d && d.p !== null).map(d => {
        const r = { coin: c, a, d, iv }; r.tier = rankTier(r); r.lift = liftOf(d);
        if (opts.rules === 2 && r.tier === 0) { const f = rules2Fail(r, bt); if (f) { r.tier = 1; r.rule2 = f; } }
        if (opts.edge && r.tier === 0 && edgeBlock(r)) { r.tier = 1; r.rule2 = 'cena przy brzegu zakresu 20 świec – na 24 godz. nie wchodzimy w tę stronę'; }
        return r;
      });
      cand.sort((x, y) => (x.tier - y.tier) || (y.lift - x.lift) || (y.d.p - x.d.p));
      if (cand[0]) rows.push({ coin: c, a, d: cand[0].d, iv });
      continue;
    }
    const d = dirOf(a, mode, dir === 'all' ? null : dir); if (!d || d.p === null) continue;
    rows.push({ coin: c, a, d, iv });
  }
  // Kolejność: 0 = wiarygodny i powyżej progu, 1 = wiarygodny pod progiem, 2 = z ostrzeżeniem.
  // W grupie: największa przewaga nad normą („teraz − normalnie”), potem wyższy procent.
  for (const r of rows) { r.tier = rankTier(r); r.lift = liftOf(r.d); if (opts.rules === 2 && r.tier === 0) { const f = rules2Fail(r, bt); if (f) { r.tier = 1; r.rule2 = f; } } if (opts.edge && r.tier === 0 && edgeBlock(r)) { r.tier = 1; r.rule2 = 'cena przy brzegu zakresu 20 świec – na 24 godz. nie wchodzimy w tę stronę'; } }
  // tryb auto: w grupie wg oczekiwanego wyniku (w backteście lepiej niż wg przewagi na 14 dni)
  rows.sort((x, y) => (x.tier - y.tier) || (mode === 'auto' ? evOf(y.d) - evOf(x.d) : 0) || (y.lift - x.lift) || (y.d.p - x.d.p));
  return rows.slice(0, n);
}
const TOP_SKILL = 0.01, TOP_LIFT = 0.05;
// 24 godz. i 3 dni: ostrzejszy próg przewagi (+8 pkt). Backtest 16.11.2026 (110 coinów, TOP 10, po kosztach):
// 24 godz. 44% → 49% trafień, +0,18R → +0,34R; 3 dni 43% → 51%, +0,21R → +0,46R; ok. 3× mniej scenariuszy.
const TOP_LIFT_IV = { '1h': 0.08, '4h': 0.08, '7dd': 0.08 }; // 7 dni: próg jak w backteście (15.12.2026)
const liftMin = iv => TOP_LIFT_IV[iv] || TOP_LIFT;
// Stop bliżej niż 1,3% ceny: prowizje i poślizg (ok. 0,2% w obie strony) zjadają zysk.
// W backteście 24 godz. takie scenariusze wychodziły mocno na minus po kosztach.
const MIN_STOP_PCT = 1.3;
const tightStop = d => !!d && d.stopPct !== undefined && Math.abs(d.stopPct) < MIN_STOP_PCT;
const UNPROVEN_IV = new Set();
// 14 dni: w backteście przewagę dawały tylko scenariusze zgodne z trendem coina (cena po tej samej stronie EMA50)
const withCoinTrend = r => r.a && r.a.raw && ((r.d.dir === 'LONG' && r.a.raw.trend > 0) || (r.d.dir === 'SHORT' && r.a.raw.trend < 0));
const liftOf = d => (d && d.p !== null && d.hist !== null && d.hist !== undefined ? d.p - d.hist : 0);
function rankTier(r) {
  if (r.d.weak || r.d.tooWide || isExtreme(r.coin) || isIlliquid(r.coin) || (r.a && r.a.regime)) return 2;
  // 14 i 30 dni: backtest nie potwierdził przewagi – bez zielonych scenariuszy
  if (UNPROVEN_IV.has(r.iv)) return 1;
  if (r.iv === '1d' && !withCoinTrend(r)) return 1;
  if (tightStop(r.d)) return 1;
  // TOP: test wyraźnie zdany (skill ≥ 1%) i przewaga nad normą ≥ 5 pkt – w backteście najlepsza zasada wyboru
  return r.d.p > (MODE_BE[r.d.mode] || 0.5) + 0.02 && (r.d.skill || 0) >= TOP_SKILL && liftOf(r.d) >= liftMin(r.iv) ? 0 : 1;
}
// Krótki powód miejsca w TOP 10 (do wyświetlenia przy coinie)
function rankReason(r) {
  const lift = Math.round(liftOf(r.d) * 100);
  const liftTxt = lift > 0 ? `+${lift} pkt ponad normę` : lift < 0 ? `${lift} pkt poniżej normy` : 'na poziomie normy';
  if (r.tier === 2) {
    const why = r.d.tooWide ? '⚠ za duże ruchy na ten horyzont' : isExtreme(r.coin) ? '⚡ ekstremalny ruch' : r.a && r.a.regime ? '⚠ historia z jednego trendu' : isIlliquid(r.coin) ? '💧 mały obrót' : weakWhy(r.d) === 'short' ? '⚠ za młody coin' : '⚠ wykres nic tu nie mówi';
    return { good: false, text: `Na końcu listy: ${why}` };
  }
  if (r.rule2) return { good: false, text: `Niżej na liście: ${liftTxt} · ${r.rule2}` };
  if (r.tier === 0) return { good: true, text: `Dlaczego tu: ${liftTxt} · powyżej progu · test na historii zdany ✓` };
  if (UNPROVEN_IV.has(r.iv)) return { good: false, text: `${liftTxt} · horyzont bez potwierdzonej przewagi w teście na historii` };
  if (r.iv === '1d' && !withCoinTrend(r)) return { good: false, text: `Niżej na liście: ${liftTxt} · pod prąd trendu coina (na 14 dni liczą się tylko scenariusze zgodne z trendem)` };
  if (tightStop(r.d)) return { good: false, text: `Niżej na liście: ${liftTxt} · stop tylko ${Math.abs(r.d.stopPct).toFixed(1)}% od ceny – prowizje zjadłyby zysk` };
  const why = !(r.d.p > (MODE_BE[r.d.mode] || 0.5) + 0.02) ? 'pod progiem opłacalności' : liftOf(r.d) < liftMin(r.iv) ? `przewaga poniżej +${Math.round(liftMin(r.iv) * 100)} pkt` : 'test zdany tylko na granicy';
  return { good: false, text: `Niżej na liście: ${liftTxt} · ${why}` };
}

// ---------- Kategorie coinów ----------
const CATS = {
  meme: { label: 'Memecoin', color: '#f472b6' },
  ai: { label: 'AI', color: '#a78bfa' },
  l1: { label: 'Layer 1', color: '#60a5fa' },
  l2: { label: 'Layer 2', color: '#38bdf8' },
  defi: { label: 'DeFi', color: '#34d399' },
  gaming: { label: 'Gaming', color: '#fbbf24' },
  rwa: { label: 'RWA', color: '#f59e0b' },
  depin: { label: 'DePIN', color: '#2dd4bf' },
  exchange: { label: 'Token giełdy', color: '#fb923c' },
  other: { label: 'Inne', color: '#8a97ab' },
};
// Pewne przypisania dla znanych coinów (mają pierwszeństwo przed danymi z CoinGecko)
const STATIC_CATS = {
  l1: 'BTC ETH SOL XRP ADA AVAX DOT TRX TON SUI APT NEAR SEI ATOM HBAR ALGO XLM LTC BCH ETC KAS TIA EGLD XTZ ICP VET FTM S BERA MOVE',
  l2: 'ARB OP POL MATIC STRK MNT ZK METIS MANTA BLAST LINEA SCR',
  meme: 'DOGE SHIB PEPE WIF BONK FLOKI TRUMP PENGU FARTCOIN POPCAT MOG BRETT NEIRO TURBO MEW BOME DOGS PNUT GOAT MOODENG SPX BABYDOGE MEME PEOPLE',
  ai: 'FET RENDER TAO VIRTUAL AI16Z WLD ARKM GRT AIXBT IO AKT OLAS NMR AGIX OCEAN',
  defi: 'UNI AAVE LINK MKR SKY LDO CRV PENDLE JUP RAY CAKE ENA HYPE INJ DYDX GMX COMP SNX SUSHI 1INCH JTO ETHFI EIGEN',
  rwa: 'ONDO OM PLUME CFG POLYX',
  depin: 'FIL AR HNT IOTX THETA STORJ GLM',
  gaming: 'AXS SAND MANA GALA BEAM RON IMX ILV YGG PIXEL',
  exchange: 'BNB OKB CRO BGB LEO KCS GT',
};
const STATIC_MAP = {};
for (const [k, list] of Object.entries(STATIC_CATS)) for (const sym of list.split(' ')) STATIC_MAP[sym] = k;
const cleanBase = b => String(b).toUpperCase().replace(/^(1000000|1000|1M)(?=[A-Z])/, '');
// cg: opcjonalna mapa symbol -> kategoria z CoinGecko (dostarcza skaner)
function catOf(base, cg) {
  const b = cleanBase(base);
  return STATIC_MAP[b] || (cg && cg[b]) || 'other';
}

// ---------- Historia wyników: rozliczanie zapisanych scenariuszy ----------
const HORIZON_MS = { '1h': 24 * 36e5, '4h': 72 * 36e5, '7d': 7 * 864e5, '7dd': 7 * 864e5, '3dd': 3 * 864e5, '4dd': 4 * 864e5, '5dd': 5 * 864e5, '6dd': 6 * 864e5, '8dd': 8 * 864e5, '10dd': 10 * 864e5, '1d4': 864e5, '2d4': 2 * 864e5, '1d': 14 * 864e5, '30d': 30 * 864e5 };
// path: świece 1h { t, h, l, c } (t = czas otwarcia), tylko zamknięte. Zasady (metoda 2, od 16.11.2026):
// • świeca, w której zapisano scenariusz: liczymy w niej tylko stop (nie wiemy, czy ruch był przed, czy po zapisie –
//   wariant ostrożny); cel dopiero od pierwszej pełnej świecy po zapisie,
// • gdy w jednej świecy padają cel i stop – liczymy stop,
// • liczą się tylko świece kończące się najpóźniej o czasie końca scenariusza (ruch po końcu nie zalicza celu),
// • po czasie: wynik z zamknięcia ostatniej świecy przed końcem; brak danych → „expired” z noData, bez wymyślania ceny.
function resolvePick(pk, path, now = Date.now()) {
  if (!pk || pk.status !== 'open' || !path || !path.t) return pk;
  const long = pk.dir === 'LONG'; const B = 36e5;
  let last = null;
  for (let i = 0; i < path.t.length; i++) {
    const t = path.t[i];
    if (t + B <= pk.t) continue;            // świeca skończona przed zapisem
    if (t + B > pk.end) break;              // świeca kończy się po końcu scenariusza
    if (t + B > now) break;                 // świeca jeszcze trwa
    const entryBar = t < pk.t;
    const hitS = long ? path.l[i] <= pk.stop : path.h[i] >= pk.stop;
    const hitT = !entryBar && (long ? path.h[i] >= pk.target : path.l[i] <= pk.target);
    if (!entryBar) last = i;
    if (hitS) return { ...pk, status: 'loss', closedAt: t + B, r: -1 };
    if (hitT) return { ...pk, status: 'win', closedAt: t + B, r: +(Math.abs(pk.target - pk.price) / Math.abs(pk.price - pk.stop)).toFixed(2) };
  }
  const lastT = path.t.length ? path.t[path.t.length - 1] : 0;
  if (now >= pk.end && lastT + B >= pk.end) {
    if (last === null) return { ...pk, status: 'expired', closedAt: pk.end, r: 0, noData: true };
    const exit = path.c[last];
    const r = ((long ? exit - pk.price : pk.price - exit) / Math.abs(pk.price - pk.stop));
    return { ...pk, status: 'expired', closedAt: pk.end, r: +r.toFixed(2) };
  }
  return pk;
}
// Ten sam scenariusz rozegrany „z ciągnięciem zysku” (jak boty): wejście po cenie z zapisu, ten sam stop,
// po dojściu do celu stop idzie 1R za najlepszą ceną, pozycja trwa najwyżej 2× dłużej niż scenariusz.
// Wynik w polach rt (R), rtAt (czas zamknięcia), rtHow. Nie zmienia r ani status (wynik aplikacji liczony jak dotąd).
function resolveTrail(pk, path, now = Date.now(), mult = 2) {
  if (!pk || pk.rt !== undefined || pk.noData || !path || !path.t || !(pk.price > 0) || !(pk.stop > 0)) return pk;
  const long = pk.dir === 'LONG', B = 36e5, rd = Math.abs(pk.price - pk.stop), end = pk.t + mult * (pk.end - pk.t);
  let stop = pk.stop, best = pk.price, trailing = false, last = null;
  for (let i = 0; i < path.t.length; i++) {
    const t = path.t[i];
    if (t + B <= pk.t) continue;
    if (t + B > end || t + B > now) break;
    const entryBar = t < pk.t;
    if (long ? path.l[i] <= stop : path.h[i] >= stop) {
      const gap = !entryBar && (long ? path.o && path.o[i] < stop : path.o && path.o[i] > stop);
      const px = gap ? path.o[i] : stop;
      return { ...pk, rt: +((long ? px - pk.price : pk.price - px) / rd).toFixed(2), rtAt: t + B, rtHow: trailing ? 'trail' : 'stop' };
    }
    if (!entryBar) {
      last = i;
      best = long ? Math.max(best, path.h[i]) : Math.min(best, path.l[i]);
      if (long ? best >= pk.target : best <= pk.target) { const ns = long ? best - rd : best + rd; if (long ? ns > stop : ns < stop) { stop = ns; trailing = true; } }
    }
  }
  const lastT = path.t.length ? path.t[path.t.length - 1] : 0;
  if (now >= end && lastT + B >= end && last !== null) { const px = path.c[last]; return { ...pk, rt: +((long ? px - pk.price : pk.price - px) / rd).toFixed(2), rtAt: end, rtHow: 'time' }; }
  if (now > end + 3 * 864e5) return { ...pk, rt: null, rtAt: end, rtHow: 'nodata' };
  return pk;
}
// 16.12.2026 (prośba Pawła): sprawozdanie przy ucięciu po czasie – co by było, gdyby trzymać pozycję 2× dłużej
// (ten sam stop i ciągnięcie zysku, limit 4× horyzont zamiast 2×). rtx = wynik w R przy dłuższym trzymaniu.
function resolveHold(pk, path, now = Date.now()) {
  if (!pk || pk.rtHow !== 'time' || pk.rtx !== undefined) return pk;
  const r = resolveTrail({ ...pk, rt: undefined, rtAt: undefined, rtHow: undefined }, path, now, 4);
  if (typeof r.rt === 'number') return { ...pk, rtx: r.rt, rtxAt: r.rtAt, rtxHow: r.rtHow };
  if (now > pk.t + 4 * (pk.end - pk.t) + 3 * 864e5) return { ...pk, rtx: null };
  return pk;
}
// Jeden scenariusz na coin + kierunek + horyzont w oknie horyzontu (pierwszy wpis) – bez tego ten sam
// sygnał wybity stopem i powtórzony godzinę później liczyłby się kilka razy
function dedupeHistory(list) {
  const last = new Map(); const out = [];
  for (const p of [...list].sort((a, b) => a.t - b.t)) {
    const k = p.ex + p.sym + p.iv + p.dir; const prev = last.get(k);
    if (prev !== undefined && p.t < prev + (HORIZON_MS[p.iv] || 0)) continue;
    last.set(k, p.t); out.push(p);
  }
  return out;
}
// Podsumowanie: liczba trafień i wynik w „jednostkach ryzyka” (R): cel 2:1 = +2R, stop = −1R
function historyStats(list0, iv) {
  const list = dedupeHistory(list0);
  const cl = list.filter(p => p.iv === iv && p.status !== 'open' && !p.noData);
  const win = cl.filter(p => p.status === 'win').length, loss = cl.filter(p => p.status === 'loss').length;
  const exp = cl.length - win - loss;
  const sumR = cl.reduce((a, p) => a + (p.r || 0), 0);
  return { n: cl.length, win, loss, exp, open: list.filter(p => p.iv === iv && p.status === 'open').length, hit: win + loss ? win / (win + loss) : null, sumR };
}

// Podsumowanie wersji z ciągnięciem zysku: tylko scenariusze, dla których rt jest już policzone
function trailStats(list0, iv) {
  const cl = dedupeHistory(list0).filter(p => p.iv === iv && typeof p.rt === 'number');
  return { n: cl.length, win: cl.filter(p => p.rt > 0).length, sumR: cl.reduce((a, p) => a + p.rt, 0), pending: dedupeHistory(list0).filter(p => p.iv === iv && p.rt === undefined && !p.noData).length };
}
// Rozbicie wyników na grupy (przewaga, kierunek, zgodność z BTC, giełda)
function historyBreakdown(list0, iv) {
  const list = dedupeHistory(list0);
  const cl = list.filter(p => p.iv === iv && p.status !== 'open' && !p.noData);
  const grp = (label, f) => { const g = cl.filter(f); const w = g.filter(p => p.status === 'win').length, l = g.filter(p => p.status === 'loss').length; return { label, n: g.length, hit: w + l ? w / (w + l) : null, sumR: g.reduce((a, p) => a + (p.r || 0), 0) }; };
  const withBtc = p => p.btcTrend !== null && p.btcTrend !== undefined;
  const sameBtc = p => withBtc(p) && ((p.dir === 'LONG' && p.btcTrend > 0.5) || (p.dir === 'SHORT' && p.btcTrend < -0.5));
  const againstBtc = p => withBtc(p) && ((p.dir === 'LONG' && p.btcTrend < -0.5) || (p.dir === 'SHORT' && p.btcTrend > 0.5));
  return [
    { title: 'Przewaga nad normą', rows: [grp('+5 pkt i więcej', p => p.lift !== undefined && p.lift >= 0.05), grp('poniżej +5 pkt', p => p.lift !== undefined && p.lift < 0.05)] },
    { title: 'Kierunek', rows: [grp('LONG', p => p.dir === 'LONG'), grp('SHORT', p => p.dir === 'SHORT')] },
    { title: 'Względem trendu BTC', rows: [grp('zgodnie z BTC', sameBtc), grp('pod prąd BTC', againstBtc), grp('BTC bez trendu', p => withBtc(p) && !sameBtc(p) && !againstBtc(p))] },
    { title: 'Giełda', rows: [grp('Binance', p => p.ex === 'binance'), grp('BingX', p => p.ex === 'bingx'), grp('OKX', p => p.ex === 'okx')] },
  ].map(s => ({ ...s, rows: s.rows.filter(r => r.n > 0) })).filter(s => s.rows.length);
}

// Wnętrze modelu – do eksperymentów (scripts/backtest-top.js)
const _internal = { buildFeatures, zscore, zstats, applyZ, foldZ, outcomes, fitModel, predictP, brier, baseRates };

// Jak powstaje procent – krótko, do aplikacji i poradnika
const HOW_P = [
  'Odczytuje, co teraz pokazują wskaźniki z listy powyżej – wszystkie naraz, nie jeden.',
  'Sprawdza w historii tego coina, jak często przy podobnym układzie wskaźników cena doszła najpierw do celu, a nie do stopu.',
  'Nie stosuje sztywnych reguł z podręcznika (np. „RSI 70 = spadek”) – znaczenie każdego wskaźnika ustala historia danego coina.',
  'Wynik jest sprawdzany na danych, których model nie widział przy nauce – tylko wtedy scenariusz może być zielony.',
  'Dlatego procent może czasem kłócić się z tym, co widać na wykresie.',
];

// ---------- Analiza przegranej: co prawdopodobnie nie wyszło (świece 1h coina + BTC 1h) ----------
// Ta sama logika co analiza strat botów w Telegramie. Zwraca listę kodów: [kod, liczby...]; tekst składa aplikacja.
const lastClosedBefore = (k, t) => { let q = k.t.length - 1; while (q >= 0 && k.t[q] + 36e5 > t) q--; return q; };
function indAt1h(k, q) {
  if (!k || !k.c || q < 55) return null;
  const c = k.c, a = 2 / 51; let e50 = c[0]; for (let i = 1; i <= q; i++) e50 += a * (c[i] - e50);
  let atr = 0; for (let i = q - 13; i <= q; i++) atr += Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - c[i - 1]), Math.abs(k.l[i] - c[i - 1])); atr /= 14;
  let g = 0, l = 0; for (let i = q - 13; i <= q; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
  let hi = -Infinity, lo = Infinity; for (let i = q - 19; i <= q; i++) { hi = Math.max(hi, k.h[i]); lo = Math.min(lo, k.l[i]); }
  return { trend: atr > 0 ? (c[q] - e50) / atr : 0, rsi: l === 0 ? 100 : 100 - 100 / (1 + g / l), pos: hi > lo ? (c[q] - lo) / (hi - lo) : 0.5 };
}
function lossWhy(p, k, bk) {
  if (!k || !k.t || !k.t.length || !(p.price > 0) || !(p.stop > 0) || !p.closedAt) return null;
  const L = p.dir === 'LONG', unit = Math.abs(p.price - p.stop) || 1, held = (p.closedAt - p.t) / 36e5, isStop = p.status === 'loss';
  let i0 = -1, i1 = -1; for (let i = 0; i < k.t.length; i++) { if (i0 < 0 && k.t[i] + 36e5 > p.t) i0 = i; if (k.t[i] < p.closedAt) i1 = i; }
  if (i0 < 0 || i1 < i0) return null;
  let mfe = 0; for (let i = Math.min(i0 + 1, i1); i <= i1; i++) mfe = Math.max(mfe, L ? k.h[i] - p.price : p.price - k.l[i]);
  const mR = Math.max(0, mfe / unit), r1 = x => Math.round(x * 10) / 10, w = [];
  let bm = null; if (bk && bk.t && bk.c) { const a = lastClosedBefore(bk, p.t), b = lastClosedBefore(bk, p.closedAt + 36e5); if (a >= 0 && b >= 0) bm = (bk.c[b] / bk.c[a] - 1) * 100; }
  if (mR >= 1) w.push(['near', r1(mR)]);
  else if (isStop && held <= 2 && mR < 0.3) w.push(['fast', Math.max(1, Math.round(held)), r1(mR)]);
  if (isStop) { const cb = k.c[i1]; if (L ? cb > p.stop : cb < p.stop) w.push(['wick']); }
  if (bm !== null && (L ? bm <= -0.8 : bm >= 0.8)) w.push(['btc', r1(Math.abs(bm))]);
  const xe = i0 > 0 ? indAt1h(k, i0 - 1) : null;
  if (xe) {
    if (L ? xe.trend < -1 : xe.trend > 1) w.push(['against', r1(Math.abs(xe.trend))]);
    if (L ? xe.rsi >= 70 : xe.rsi <= 30) w.push(['rsi', Math.round(xe.rsi)]);
    if (L ? xe.pos >= 0.85 : xe.pos <= 0.15) w.push(['edge']);
  }
  if (isStop && k.v && i1 >= 20) { let a = 0; for (let i = i1 - 20; i < i1; i++) a += (k.v[i] || 0) / 20; if (a > 0 && k.v[i1] > 2 * a) w.push(['vol', r1(k.v[i1] / a)]); }
  if (p.status === 'expired') w.push(['time', Math.round(held)]);
  if (bm !== null && Math.abs(bm) < 0.8 && !w.some(x => x[0] === 'btc')) w.push(['btcflat', r1(bm)]);
  if (!w.length || (w.length === 1 && w[0][0] === 'btcflat')) w.unshift(['none']);
  return w;
}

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

// ---------- 18.12.2026: scenariusze „Trend” (wybicie kanału 20 dni na świecach dziennych, jak konto W) ----------
// T_A5 (🟢 z trendem rynku): kierunek zgodny z BTC (SMA100) i rynek w ruchu (wydajność ruchu BTC z 40 dni ≥ 0,15); stop ciągnięty 3 ATR za zamknięciem.
// T_A1 (⚪ samo wybicie): bez potwierdzenia BTC; wyjście, gdy zamknięcie dnia przebije kanał 10 dni.
// Stop startowy 2 ATR (średni dzienny ruch z 20 dni), bez stałego celu i bez limitu czasu. Koszt 0,2% za stronę w wyniku (R).
const T_DAY = 864e5, T_COST = 0.002;
function donchAt(k, i, n = 20, x = 10) {
  if (i < Math.max(n, x) + 1) return null;
  const hi = (m, j = i) => Math.max(...k.h.slice(j - m, j)), lo = (m, j = i) => Math.min(...k.l.slice(j - m, j));
  let a = null; for (let j = Math.max(1, i - 120); j <= i; j++) { const tr = Math.max(k.h[j] - k.l[j], Math.abs(k.h[j] - k.c[j - 1]), Math.abs(k.l[j] - k.c[j - 1])); a = a === null ? tr : (a * 19 + tr) / 20; }
  return { c: k.c[i], atr: a, hi: hi(n), lo: lo(n), hiX: hi(x), loX: lo(x), up: k.c[i] > hi(n), dn: k.c[i] < lo(n) };
}
function btcRegime(k, now = Date.now()) {
  let i = k.t.length - 1; while (i >= 0 && k.t[i] + T_DAY > now) i--;
  if (i < 101) return { up: null, er: null };
  const sma = k.c.slice(i - 99, i + 1).reduce((q, x) => q + x, 0) / 100; let sm = 0; for (let j = i - 39; j <= i; j++) sm += Math.abs(k.c[j] - k.c[j - 1]);
  return { up: k.c[i] > sma, er: sm ? +(Math.abs(k.c[i] - k.c[i - 40]) / sm).toFixed(3) : 0 };
}
// rozliczenie otwartego scenariusza trendu na świecach dziennych (ostatnia, niezamknięta świeca – tylko sprawdzenie stopu)
function donchSettle(p, k, now = Date.now()) {
  if (!k || !k.t || p.status !== 'open') return p;
  const L = p.dir === 'LONG', unit = Math.abs(p.price - p.stop0); if (!(unit > 0)) return p;
  let stop = p.stop, best = p.best ?? p.price, out = null, how = null, at = null;
  for (let j = 0; j < k.t.length; j++) {
    if (k.t[j] <= p.day) continue; const closed = k.t[j] + T_DAY <= now;
    if (k.t[j] + T_DAY <= p.t) continue; // świeca przed wejściem
    if (L ? k.l[j] <= stop : k.h[j] >= stop) { const gap = k.t[j] >= p.t && (L ? k.o[j] < stop : k.o[j] > stop); out = gap ? k.o[j] : stop; how = stop !== p.stop0 && (L ? stop > p.stop0 : stop < p.stop0) ? 'trail' : 'stop'; at = Math.min(now, k.t[j] + T_DAY); break; }
    if (!closed) break;
    best = L ? Math.max(best, k.c[j]) : Math.min(best, k.c[j]);
    if (p.rule === 'A5') { const ns = L ? k.c[j] - 3 * p.atr : k.c[j] + 3 * p.atr; if (L ? ns > stop : ns < stop) stop = ns; }
    else if (j >= 10) { const lo = Math.min(...k.l.slice(j - 10, j)), hi = Math.max(...k.h.slice(j - 10, j)); if (L ? k.c[j] < lo : k.c[j] > hi) { out = k.c[j]; how = 'channel'; at = k.t[j] + T_DAY; break; } }
  }
  const last = k.c[k.c.length - 1], cost = 2 * T_COST * p.price / unit;
  if (out !== null) { const r = (L ? out - p.price : p.price - out) / unit - cost; return { ...p, status: 'closed', exit: out, closedAt: at, how, r: +r.toFixed(2), best, stop }; }
  return { ...p, stop, best, cur: +(((L ? last - p.price : p.price - last) / unit) - cost).toFixed(2), last, checkedAt: now };
}
module.exports = { donchAt, btcRegime, donchSettle, T_COST, patternsAt, lossWhy, resolveTrail, resolveHold, trailStats, RULES2_T, rules2Fail, btcTrendOf, trendSignal, TREND_SIG, HOW_P, tightStop, MIN_STOP_PCT, withDailyExt, extCtx, evOf, RW_OF, UNPROVEN_IV, dedupeHistory, _internal, historyBreakdown, btcContext, HORIZON_MS, resolvePick, historyStats, rankReason, liftOf, LOW_QV, isIlliquid, REGIME_X, FACTORS, BIG, MODE_BE, MODE_RR, verdict, ALT_CFG, MIN_DAILY, EXTREME_PCT, isExtreme, weakWhy, SAFE, BREAK_EVEN, CATS, catOf, cleanBase, CFG, HISTORY, VALID_N, EDGE_MIN, parseKlines, analyze, reasons, compact, dirOf, rankTop };

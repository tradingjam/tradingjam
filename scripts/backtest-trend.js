// 17.12.2026 – test nowych metod (prośba Pawła): podążanie za trendem (wybicie kanału Donchiana)
// i ranking siły coinów (momentum), z filtrem nastroju rynku (BTC nad/pod średnią 100 dni).
// Świece dzienne, top coiny z Binance, koszty: prowizja 0,1% za stronę + poślizg 0,1% za stronę.
// Wejście po otwarciu następnego dnia (czyli po zamknięciu dnia sygnału) – bez zaglądania w przyszłość.
const X = require('../app/exchanges.js');
const E = require('../app/engine.js');
const N = +(process.env.N_COINS || 70), COST = +(process.env.COST || 0.002); // koszt jednej strony (prowizja + poślizg)
const DAY = 864e5;

const sma = (a, n, i) => { if (i < n - 1) return null; let s = 0; for (let j = i - n + 1; j <= i; j++) s += a[j]; return s / n; };
function atr(k, n) { const out = new Array(k.c.length).fill(null); let a = null; for (let i = 1; i < k.c.length; i++) { const tr = Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - k.c[i - 1]), Math.abs(k.l[i] - k.c[i - 1])); a = a === null ? tr : (a * (n - 1) + tr) / n; if (i >= n) out[i] = a; } return out; }
const hi = (k, i, n) => { let m = -Infinity; for (let j = i - n; j < i; j++) m = Math.max(m, k.h[j]); return m; };
const lo = (k, i, n) => { let m = Infinity; for (let j = i - n; j < i; j++) m = Math.min(m, k.l[j]); return m; };

// ---------- A: wybicie kanału (trend) – symulacja portfela ----------
function trendSim(coins, regime, o) {
  const days = [...new Set(coins.flatMap(c => c.k.t))].sort((a, b) => a - b).filter(t => t >= o.from);
  let eq = 1000, peak = 1000, dd = 0; const open = new Map(), trades = [], curve = [];
  for (const d of days) {
    // 1) zarządzanie otwartymi pozycjami na świecy dnia d
    for (const [id, p] of [...open]) {
      const c = p.c, i = c.ix.get(d); if (i === undefined) continue;
      const L = p.side === 'LONG'; let exit = null;
      if (L ? c.k.l[i] <= p.stop : c.k.h[i] >= p.stop) exit = (L ? Math.min(c.k.o[i], p.stop) : Math.max(c.k.o[i], p.stop));
      else {
        if (o.exitN && i >= o.exitN && (L ? c.k.c[i] < lo(c.k, i, o.exitN) : c.k.c[i] > hi(c.k, i, o.exitN))) exit = c.k.c[i];
        if (o.loose && c.atr[i] && i >= o.loose) { const tl = L ? c.k.c[i] - o.trailATR * c.atr[i] : c.k.c[i] + o.trailATR * c.atr[i], ch = L ? lo(c.k, i + 1, o.loose) : hi(c.k, i + 1, o.loose); const ns = L ? Math.min(tl, ch) : Math.max(tl, ch); if (L ? ns > p.stop : ns < p.stop) p.stop = ns; }
        else if (o.trailATR && c.atr[i]) { const ns = L ? c.k.c[i] - o.trailATR * c.atr[i] : c.k.c[i] + o.trailATR * c.atr[i]; if (L ? ns > p.stop : ns < p.stop) p.stop = ns; }
        if (o.maxDays && (d - p.t) / DAY >= o.maxDays) exit = c.k.c[i];
      }
      if (exit !== null) {
        const gross = (L ? exit - p.entry : p.entry - exit) / p.unit, cost = (2 * COST * p.entry) / p.unit, r = gross - cost;
        eq += r * p.risk; trades.push({ r, rw: r * (p.mult ?? 1), t: p.t, d, side: p.side, days: (d - p.t) / DAY, coin: c.base || c.sym.replace(/USDT$/, ''), str: p.str }); open.delete(id);
      }
    }
    // 2) nowe sygnały z zamknięcia dnia d → wejście po cenie zamknięcia (≈ otwarcie d+1)
    const reg = regime.get(d); const sig = [];
    for (const c of coins) {
      if (open.has(c.sym)) continue; const i = c.ix.get(d); if (i === undefined || i < Math.max(o.entryN, 30) + 1 || !c.atr[i]) continue;
      if (c.qv && c.qv[i] < 2e6) continue; // płynność: obrót dzienny ≥ 2 mln $
      const up = c.k.c[i] > hi(c.k, i, o.entryN), dn = c.k.c[i] < lo(c.k, i, o.entryN);
      let side = up ? 'LONG' : dn ? 'SHORT' : null; if (!side) continue;
      if (o.longOnly && side === 'SHORT') continue;
      if (o.regime && reg !== undefined && ((side === 'LONG' && !reg) || (side === 'SHORT' && reg))) continue;
      const strength = Math.abs(c.k.c[i] - (up ? hi(c.k, i, o.entryN) : lo(c.k, i, o.entryN))) / c.atr[i];
      sig.push({ c, i, side, strength });
    }
    sig.sort((a, b) => b.strength - a.strength);
    for (const s of sig) {
      if (open.size >= o.maxOpen) break;
      const ls = [...open.values()].filter(p => p.side === s.side).length; if (o.maxSide && ls >= o.maxSide) continue;
      const entry = s.c.k.c[s.i], unit = o.stopATR * s.c.atr[s.i]; if (!(unit > 0) || unit / entry > 0.5) continue;
      const L = s.side === 'LONG';
      const mult = o.chop ? o.chop(s.c, s.i, d, trades) : 1; if (!(mult > 0)) continue;
      open.set(s.c.sym, { c: s.c, side: s.side, entry, unit, stop: L ? entry - unit : entry + unit, t: d, risk: eq * o.risk * mult, mult, str: s.strength });
    }
    peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); curve.push([d, eq]);
  }
  return { trades, eq, dd, curve };
}

// ---------- B: ranking siły coinów – co 7 dni LONG najsilniejsze, SHORT najsłabsze ----------
function momSim(coins, regime, o) {
  const days = [...new Set(coins.flatMap(c => c.k.t))].sort((a, b) => a - b).filter(t => t >= o.from);
  let eq = 1000, peak = 1000, dd = 0, book = [], wk = [], curve = [];
  for (let n = 0; n + 7 < days.length; n += 7) {
    const d = days[n], d2 = days[n + 7], reg = regime.get(d);
    const rk = [];
    for (const c of coins) { const i = c.ix.get(d), j = c.ix.get(d2); if (i === undefined || j === undefined || i < o.look + 1) continue; if (c.qv && c.qv[i] < 2e6) continue; rk.push({ c, mom: c.k.c[i] / c.k.c[i - o.look] - 1, ret: c.k.c[j] / c.k.c[i] - 1, vol: c.vol[i] }); }
    if (rk.length < 20) continue;
    rk.sort((a, b) => b.mom - a.mom);
    let longs = rk.slice(0, o.n), shorts = o.short ? rk.slice(-o.n) : [];
    if (o.regime && reg !== undefined) { if (reg) shorts = []; else longs = []; }
    const legs = [...longs.map(x => ({ ...x, s: 1 })), ...shorts.map(x => ({ ...x, s: -1 }))];
    if (!legs.length) { wk.push(0); curve.push([d2, eq]); continue; }
    // waga: równo, albo odwrotnie do zmienności (spokojne coiny większe)
    const w = legs.map(x => o.volW && x.vol ? 1 / x.vol : 1), ws = w.reduce((a, b) => a + b, 0);
    const ids = new Set(legs.map(x => x.c.sym + x.s)); const turnover = legs.filter(x => !book.includes(x.c.sym + x.s)).length / legs.length + book.filter(b => !ids.has(b)).length / Math.max(1, book.length);
    let ret = 0; legs.forEach((x, q) => { ret += (w[q] / ws) * o.gross * x.s * Math.max(-0.95, x.ret); });
    ret -= turnover * o.gross * COST;
    book = [...ids]; eq *= 1 + ret; wk.push(ret);
    peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); curve.push([d2, eq]);
  }
  return { eq, dd, wk, curve };
}

function erD(c, n) { const o = new Array(c.length).fill(null); for (let i = n; i < c.length; i++) { let s = 0; for (let j = i - n + 1; j <= i; j++) s += Math.abs(c[j] - c[j - 1]); o[i] = s ? Math.abs(c[i] - c[i - n]) / s : 0; } return o; }
function adxD(k, n) { const o = new Array(k.c.length).fill(null); let tr = 0, pd = 0, md = 0, adx = null, dxs = []; for (let i = 1; i < k.c.length; i++) { const up = k.h[i] - k.h[i - 1], dn = k.l[i - 1] - k.l[i]; const t = Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - k.c[i - 1]), Math.abs(k.l[i] - k.c[i - 1]));
  tr = tr - tr / n + t; pd = pd - pd / n + (up > dn && up > 0 ? up : 0); md = md - md / n + (dn > up && dn > 0 ? dn : 0); if (i < n) continue; const dip = 100 * pd / tr, dim = 100 * md / tr, dx = dip + dim ? 100 * Math.abs(dip - dim) / (dip + dim) : 0;
  if (adx === null) { dxs.push(dx); if (dxs.length === n) adx = dxs.reduce((a, b) => a + b, 0) / n; } else adx = (adx * (n - 1) + dx) / n; o[i] = adx; } return o; }
const pct = x => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
function retSince(curve, t) { const a = curve.find(([d]) => d >= t); const b = curve[curve.length - 1]; return a && b ? b[1] / a[1] - 1 : null; }

async function main() {
  let bn = (await X.binanceTickers()).filter(t => t.qv >= 3e6).sort((a, b) => b.qv - a.qv).slice(0, N);
  if (process.env.VENUE === 'kraken') { // tylko coiny dostępne na Kraken (jak konto W)
    const kr = new Set((await require('../bot/venues.js').VENUES.kraken.tickers()).map(t => E.cleanBase(t.base)));
    bn = bn.filter(t => kr.has(E.cleanBase(t.base))); console.log(`Tylko coiny z Krakena: ${bn.length}`);
  }
  const coins = [];
  for (const t of bn) {
    try {
      const k = await X.getKlines('binance', t.sym, '1d', 1500); if (!k || k.c.length < 200) continue;
      const a = atr(k, 20), ix = new Map(k.t.map((x, i) => [x, i]));
      const qv = k.v ? k.v.map((v, i) => v * k.c[i]) : null;
      const vol = k.c.map((_, i) => { if (i < 30) return null; let s = 0; for (let j = i - 29; j <= i; j++) { const r = Math.log(k.c[j] / k.c[j - 1]); s += r * r; } return Math.sqrt(s / 30); });
      coins.push({ sym: t.sym, base: t.base, k, atr: a, ix, qv, vol, er20: erD(k.c, 20), er40: erD(k.c, 40), adx: adxD(k, 14) });
    } catch (e) { }
  }
  const btc = coins.find(c => c.sym === 'BTCUSDT') || { k: await X.binanceKlines('BTCUSDT', '1d', 1500) };
  const regime = new Map(); btc.k.t.forEach((t, i) => { const m = sma(btc.k.c, 100, i); if (m) regime.set(t, btc.k.c[i] > m); });
  const last = Math.max(...coins.map(c => c.k.t[c.k.t.length - 1]));
  const from = Date.UTC(2023, 0, 1), y1 = last - 365 * DAY, mid = from + (last - from) / 2;
  console.log(`Coinów: ${coins.length} · okres testu: od 1.01.2023 do ${new Date(last).toISOString().slice(0, 10)} · koszty 0,2% za stronę (prowizja+poślizg)`);
  console.log(`Uwaga: coiny to dzisiejszy top ${N} z Binance – coiny, które w tym czasie upadły, nie są w teście (wynik może być trochę zawyżony).\n`);

  console.log('=== A) PODĄŻANIE ZA TRENDEM: wybicie kanału na świecach dziennych (ryzyko 1% na pozycję, maks. 10 pozycji) ===');
  const base = { from, risk: 0.01, maxOpen: 10, stopATR: 2 };
  const VA = [
    ['A1 wybicie 20 dni, wyjście 10 dni, L+S', { entryN: 20, exitN: 10 }],
    ['A2 to samo, tylko LONG', { entryN: 20, exitN: 10, longOnly: true }],
    ['A3 A1 + filtr BTC (LONG nad SMA100, SHORT pod)', { entryN: 20, exitN: 10, regime: true }],
    ['A4 wybicie 55 dni, wyjście 20 dni + filtr BTC', { entryN: 55, exitN: 20, regime: true }],
    ['A5 wybicie 20 dni, ciągnięty stop 3 ATR + filtr BTC', { entryN: 20, trailATR: 3, regime: true }],
    ['A6 A3, maks. 5 w jedną stronę', { entryN: 20, exitN: 10, regime: true, maxSide: 5 }],
    ['A7 A3, maks. 60 dni w pozycji', { entryN: 20, exitN: 10, regime: true, maxDays: 60 }],
  ];
  for (const [name, v] of (process.env.ONLY ? [] : VA)) {
    const r = trendSim(coins, regime, { ...base, ...v }); const tr = r.trades;
    const avg = a => a.length ? a.reduce((s, x) => s + x.r, 0) / a.length : 0;
    const win = tr.filter(x => x.r > 0).length / Math.max(1, tr.length);
    const h1 = tr.filter(x => x.t < mid), h2 = tr.filter(x => x.t >= mid), ly = tr.filter(x => x.t >= y1);
    const L = tr.filter(x => x.side === 'LONG'), S = tr.filter(x => x.side === 'SHORT');
    const big = tr.length ? Math.max(...tr.map(x => x.r)) : 0;
    console.log(`${name}\n   transakcji ${tr.length} · wygrane ${(win * 100).toFixed(0)}% · średnio ${avg(tr).toFixed(2)}R (1. połowa ${avg(h1).toFixed(2)}R, 2. połowa ${avg(h2).toFixed(2)}R, ostatni rok ${avg(ly).toFixed(2)}R na ${ly.length}) · LONG ${avg(L).toFixed(2)}R/${L.length}, SHORT ${avg(S).toFixed(2)}R/${S.length} · najlepsza +${big.toFixed(1)}R · śr. ${(tr.reduce((s, x) => s + x.days, 0) / Math.max(1, tr.length)).toFixed(0)} dni\n   konto 1000 $ → ${r.eq.toFixed(0)} $ · ostatni rok ${pct(retSince(r.curve, y1))} · największy spadek ${(r.dd * 100).toFixed(0)}%`);
  }

  if (process.env.ONLY === 'bench') {
    // 20.12.2026: punkt odniesienia BEZ modelu dla 7 i 14 dni – prosty pullback z trendem.
    // LONG: BTC nad EMA50, coin nad EMA50 i EMA20 > EMA50, cena blisko EMA20 (≤ 1 ATR), RSI(14) < próg; SHORT lustrzanie.
    // Wyjście jak u botów: stop 1,5 ATR, cel 2:1 (3 ATR), po celu stop ciągnięty 1R za najlepszym zamknięciem, limit czasu 2× horyzont. Jedna pozycja na coin.
    const ema = (a, n) => { const k = 2 / (n + 1), o = []; let e = a[0]; for (let i = 0; i < a.length; i++) { e = i ? a[i] * k + e * (1 - k) : a[i]; o.push(e); } return o; };
    const rsi = (c, n) => { const o = new Array(c.length).fill(50); let g = 0, l = 0; for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1]; if (i <= n) { g += Math.max(d, 0) / n; l += Math.max(-d, 0) / n; } else { g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; } if (i >= n) o[i] = l ? 100 - 100 / (1 + g / l) : 100; } return o; };
    const bE = ema(btc.k.c, 50), bIx = new Map(btc.k.t.map((t, i) => [t, i]));
    for (const c of coins) { c.e20 = ema(c.k.c, 20); c.e50 = ema(c.k.c, 50); c.r14 = rsi(c.k.c, 14); }
    const run = (o) => { const tr = [];
      for (const c of coins) { const k = c.k; let busy = 0;
        for (let i = 60; i < k.c.length - 1; i++) { if (k.t[i] < from || k.t[i] < busy) continue; const a = c.atr[i]; if (!a) continue;
          if (c.qv && c.qv[i] < 2e6) continue;
          const bi = bIx.get(k.t[i]); if (bi === undefined) continue; const bUp = btc.k.c[bi] > bE[bi];
          const up = k.c[i] > c.e50[i] && c.e20[i] > c.e50[i], dn = k.c[i] < c.e50[i] && c.e20[i] < c.e50[i];
          const near = Math.abs(k.c[i] - c.e20[i]) <= o.near * a;
          let side = null;
          if ((!o.btc || bUp) && up && near && (o.rsi ? c.r14[i] < o.rsi : true)) side = 1;
          else if ((!o.btc || !bUp) && dn && near && (o.rsi ? c.r14[i] > 100 - o.rsi : true)) side = -1;
          if (!side || (o.long && side < 0)) continue;
          const e = k.c[i], unit = 1.5 * a, tgt = e + side * 2 * unit; let stop = e - side * unit, best = e, hit = false, out = null, j = i + 1;
          for (; j < k.c.length && j <= i + o.H * 2; j++) {
            if (side > 0 ? k.l[j] <= stop : k.h[j] >= stop) { out = side > 0 ? Math.min(stop, k.o[j]) : Math.max(stop, k.o[j]); break; }
            if (!hit && (side > 0 ? k.h[j] >= tgt : k.l[j] <= tgt)) hit = true;
            best = side > 0 ? Math.max(best, k.c[j]) : Math.min(best, k.c[j]);
            if (hit) { const ns = best - side * unit; if (side > 0 ? ns > stop : ns < stop) stop = ns; }
            if (!hit && j === i + o.H && !o.trail) { out = k.c[j]; break; }
          }
          if (out === null) { if (j >= k.c.length) break; out = k.c[Math.min(j, k.c.length - 1)]; }
          const R = side * (out - e) / unit - 2 * COST * e / unit; tr.push({ t: k.t[i], R, side }); busy = k.t[Math.min(j, k.c.length - 1)];
        } }
      return tr; };
    const mid = from + (Date.now() - from) / 2;
    for (const [H, hn] of [[7, '7 dni'], [14, '14 dni']]) for (const [nm, o] of [['z BTC + trend coina + blisko EMA20 + RSI<45', { btc: 1, near: 1, rsi: 45 }], ['to samo bez RSI', { btc: 1, near: 1 }], ['bez warunku BTC', { btc: 0, near: 1, rsi: 45 }], ['tylko LONG', { btc: 1, near: 1, rsi: 45, long: 1 }]]) {
      const tr = run({ ...o, H, trail: 1 }); const avg = a => a.length ? a.reduce((q, x) => q + x.R, 0) / a.length : 0; const h1 = tr.filter(x => x.t < mid), h2 = tr.filter(x => x.t >= mid);
      const yrs = {}; for (const x of tr) { const y = new Date(x.t).getUTCFullYear(); (yrs[y] = yrs[y] || []).push(x); }
      console.log(`BENCH ${hn} · ${nm}: ${tr.length} tr. · na plus ${(tr.filter(x => x.R > 0).length / Math.max(1, tr.length) * 100).toFixed(0)}% · śr. ${avg(tr).toFixed(2)}R · suma ${(avg(tr) * tr.length).toFixed(0)}R · 1. poł. ${avg(h1).toFixed(2)}R, 2. poł. ${avg(h2).toFixed(2)}R · lata: ${Object.entries(yrs).map(([y, a]) => `${y} ${avg(a).toFixed(2)}R/${a.length}`).join(', ')}`);
    }
    return;
  }
  if (process.env.ONLY === 'endeixa') {
    // Odtworzenie zasad Endeixa (17.12.2026, z ich strony): co niedzielę 20 największych kontraktów (tu: top 20 wg obrotu z 30 dni),
    // sortowanie po wyniku z 28 dni, top 5 LONG, dół 5 SHORT; wielkość wg zmienności (spokojne większe), dźwignia do 2×, cel 30% zmienności rocznie;
    // połowa wielkości, gdy Nasdaq słaby; stop 2 tygodniowe zmienności, cel 3; reszta zamykana w następną niedzielę.
    let nq = null;
    try { const https = require('https'); const txt = await new Promise((res, rej) => { setTimeout(() => rej(new Error('timeout')), 20000); const rq = https.get('https://stooq.com/q/d/l/?s=%5Endq&i=d', r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); }); rq.on('error', rej); rq.setTimeout(20000, () => rq.destroy(new Error('timeout'))); });
      const rows = txt.trim().split('\n').slice(1).map(l => l.split(',')).filter(r => r.length >= 5 && +r[4] > 0); if (rows.length > 300) nq = rows.map(r => [Date.parse(r[0] + 'T00:00:00Z'), +r[4]]); } catch (e) { }
    if (!nq) try { const https = require('https'); const txt = await new Promise((res, rej) => { setTimeout(() => rej(new Error('timeout')), 20000); const rq = https.get('https://fred.stlouisfed.org/graph/fredgraph.csv?id=NASDAQCOM', { headers: { 'User-Agent': 'Mozilla/5.0' } }, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); }); rq.on('error', rej); rq.setTimeout(20000, () => rq.destroy(new Error('timeout'))); });
      const rows = txt.trim().split('\n').slice(1).map(l => l.split(',')).filter(r => r.length >= 2 && +r[1] > 0); if (rows.length > 300) nq = rows.map(r => [Date.parse(r[0] + 'T00:00:00Z'), +r[1]]); } catch (e) { }
    console.log(nq ? `Nasdaq: ${nq.length} dni danych (słaby = poniżej średniej 100 dni – założenie, strona nie podaje definicji)` : 'Nasdaq: brak danych – wariant z filtrem Nasdaq pominięty');
    const nqWeak = t => { if (!nq) return false; let i = -1; for (let j = 0; j < nq.length && nq[j][0] <= t; j++) i = j; if (i < 100) return false; const m = nq.slice(i - 99, i + 1).reduce((q, x) => q + x[1], 0) / 100; return nq[i][1] < m; };
    const C2 = 0.0015; // koszt jednej strony (prowizja + poślizg) na największych coinach
    const dvol = (c, i, n) => { let s = 0, s2 = 0, k = 0; for (let j = i - n + 1; j <= i; j++) { if (j < 1) continue; const r = c.k.c[j] / c.k.c[j - 1] - 1; s += r; s2 += r * r; k++; } const m = s / k; return Math.sqrt(Math.max(0, s2 / k - m * m)); };
    const run = o => {
      const days = btc.k.t.filter(t => t >= Date.UTC(2020, 8, 1) && new Date(t).getUTCDay() === 0); // świece niedzielne
      let eq = 1000, peak = 1000, dd = 0; const curve = [[days[0], 1000]], weeks = []; let prevW = new Map();
      for (const sun of days) {
        const pool = coins.filter(c => { const i = c.ix.get(sun); return i !== undefined && i >= 60 && c.ix.get(sun + 7 * DAY) !== undefined; }).map(c => { const i = c.ix.get(sun); let qv = 0; for (let j = i - 29; j <= i; j++) qv += c.k.v[j] * c.k.c[j]; return { c, i, qv }; })
          .sort((a, b) => b.qv - a.qv).slice(0, 20);
        if (pool.length < 15) continue;
        pool.forEach(x => { x.mom = x.c.k.c[x.i] / x.c.k.c[x.i - 28] - 1; x.vd = dvol(x.c, x.i, 30); });
        pool.sort((a, b) => b.mom - a.mom);
        const legs = [...pool.slice(0, 5).map(x => ({ ...x, s: 1 })), ...pool.slice(-5).map(x => ({ ...x, s: -1 }))];
        // wagi: odwrotnie do zmienności, przeskalowane do 30% zmienności rocznej portfela (z ostatnich 60 dni), dźwignia ≤ 2×
        let w = legs.map(x => o.volW ? 1 / Math.max(x.vd, 1e-4) : 1); const ws = w.reduce((a, b) => a + b, 0); w = w.map(v => v / ws);
        if (o.target) { const pr = []; for (let d = 1; d <= 60; d++) { let r = 0; legs.forEach((x, q) => { const j = x.i - 60 + d; if (j > 0) r += w[q] * x.s * (x.c.k.c[j] / x.c.k.c[j - 1] - 1); }); pr.push(r); }
          const m = pr.reduce((a, b) => a + b, 0) / pr.length, sd = Math.sqrt(pr.reduce((a, b) => a + (b - m) ** 2, 0) / pr.length) * Math.sqrt(365); const sc = Math.min(2, sd > 0 ? o.target / sd : 1); w = w.map(v => v * sc); }
        else w = w.map(v => v * (o.gross || 1));
        if (o.nasdaq && nqWeak(sun)) w = w.map(v => v / 2);
        // tydzień: stop 2 i cel 3 tygodniowe zmienności, sprawdzane na świecach dziennych (gdy oba tego samego dnia – stop)
        let ret = 0; const turn = [];
        legs.forEach((x, q) => {
          const wv = x.vd * Math.sqrt(7), e = x.c.k.c[x.i]; let out = null;
          for (let d = 1; d <= 7; d++) { const j = x.i + d; if (j >= x.c.k.c.length) break;
            if (o.sl) { const stop = e * (1 - x.s * 2 * wv), tp = e * (1 + x.s * 3 * wv);
              if (x.s > 0 ? x.c.k.l[j] <= stop : x.c.k.h[j] >= stop) { out = x.s > 0 ? Math.min(stop, x.c.k.o[j]) : Math.max(stop, x.c.k.o[j]); break; }
              if (x.s > 0 ? x.c.k.h[j] >= tp : x.c.k.l[j] <= tp) { out = x.s > 0 ? Math.max(tp, x.c.k.o[j]) : Math.min(tp, x.c.k.o[j]); break; } }
            if (d === 7) out = x.c.k.c[j]; }
          if (out === null) out = e;
          const r = Math.max(-0.95, x.s * (out / e - 1)) - 2 * C2; ret += w[q] * r;
        });
        eq *= 1 + ret; weeks.push([sun, ret]); peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); curve.push([sun + 7 * DAY, eq]);
      }
      return { eq, dd, weeks, curve };
    };
    const V = [['Endeixa 1:1 (wagi wg zmienności, cel 30% rocznie, stop 2 / cel 3, filtr Nasdaq)', { volW: true, target: 0.30, sl: true, nasdaq: true }],
      ['to samo bez filtra Nasdaq', { volW: true, target: 0.30, sl: true }],
      ['bez stopu i celu (tylko zamknięcie w niedzielę)', { volW: true, target: 0.30, nasdaq: true }],
      ['najprościej: równe wagi, 100% kapitału, stop 2 / cel 3', { gross: 1, sl: true }]];
    for (const [name, o] of V) {
      if (o.nasdaq && !nq) continue;
      const r = run(o); const yrs = {}, mon = {};
      for (const [t, x] of r.weeks) { const y = new Date(t).getUTCFullYear(), m = new Date(t).toISOString().slice(0, 7); yrs[y] = (yrs[y] ?? 1) * (1 + x); mon[m] = (mon[m] ?? 1) * (1 + x); }
      const ms = Object.entries(mon).map(([m, v]) => [m, v - 1]).sort((a, b) => a[1] - b[1]);
      const qs = {}; for (const [m, v] of Object.entries(mon)) { const q = m.slice(0, 4) + ' Q' + (Math.floor((+m.slice(5) - 1) / 3) + 1); qs[q] = (qs[q] ?? 1) * v; }
      const qa = Object.entries(qs).map(([q, v]) => [q, v - 1]).sort((a, b) => a[1] - b[1]);
      console.log(`ENDX ${name}\n   1000 $ (wrzesień 2020) → ${r.eq.toFixed(0)} $ · największy spadek konta ${(r.dd * 100).toFixed(0)}% · tygodni ${r.weeks.length}, na plus ${(r.weeks.filter(x => x[1] > 0).length / r.weeks.length * 100).toFixed(0)}% · miesięcy na minusie ${ms.filter(x => x[1] < 0).length} z ${ms.length}`
        + `\n   lata: ${Object.entries(yrs).map(([y, v]) => `${y} ${pct(v - 1)}`).join(' · ')}`
        + `\n   najgorsze miesiące: ${ms.slice(0, 5).map(([m, v]) => `${m} ${pct(v)}`).join(' · ')}`
        + `\n   najlepsze miesiące: ${ms.slice(-5).reverse().map(([m, v]) => `${m} ${pct(v)}`).join(' · ')}`
        + `\n   najgorsze kwartały: ${qa.slice(0, 4).map(([q, v]) => `${q} ${pct(v)}`).join(' · ')} · najlepsze: ${qa.slice(-3).reverse().map(([q, v]) => `${q} ${pct(v)}`).join(' · ')}`);
    }
    return;
  }
  if (process.env.ONLY === 'combo') {
    // Wspólna symulacja konta W (17.12.2026): trend A1 (0,5%) + trend A5+C6 (0,5%) + scenariusze 7 dni (1%) + 14 dni (1%).
    // Jedno konto 1000 $, maks. 10 pozycji, łączne ryzyko ≤ 10%, dzienny limit straty 6%, na coinie maks. jedna pozycja z każdej części.
    const fs = require('fs');
    const btcC = coins.find(c => c.sym === 'BTCUSDT'); const btcEr = t => { const i = btcC && btcC.ix.get(t); return i === undefined ? null : btcC.er40[i]; };
    const C6 = (c, i, d) => { const e = btcEr(d); return e !== null && e < 0.15 ? 0 : 1; };
    const big = { ...base, maxOpen: 1000 };
    const tA = trendSim(coins, regime, { ...big, entryN: 20, exitN: 10 }).trades.filter(x => x.rw !== 0);
    const tB = trendSim(coins, regime, { ...big, entryN: 20, trailATR: 3, regime: true, chop: C6 }).trades;
    const ld = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { console.log('brak pliku ' + f); return []; } };
    const s7 = ld(process.env.D7 || 'out/d7.json'), s14 = ld(process.env.D14 || 'out/d14.json');
    const ev = [
      ...tA.map(x => ({ part: 'A1', coin: x.coin, t: x.t + DAY, end: x.d + DAY, R: x.r, rp: 0.005, str: x.str })),
      ...tB.map(x => ({ part: 'A5', coin: x.coin, t: x.t + DAY, end: x.d + DAY, R: x.r, rp: 0.005, str: x.str })),
      ...(() => { const k5 = new Set(tB.map(x => x.coin + '|' + x.t)); return tA.map(x => ({ part: 'A1f', coin: x.coin, t: x.t + DAY, end: x.d + DAY, R: x.r, rp: k5.has(x.coin + '|' + x.t) ? 0.005 : 0.01, str: x.str })); })(),
      ...(() => { const k5 = new Set(tB.map(x => x.coin + '|' + x.t)); return tA.map(x => ({ part: 'A1f2', coin: x.coin, t: x.t + DAY, end: x.d + DAY, R: x.r, rp: k5.has(x.coin + '|' + x.t) ? 0.01 : 0.02, str: x.str })); })(),
      ...tB.map(x => ({ part: 'A52', coin: x.coin, t: x.t + DAY, end: x.d + DAY, R: x.r, rp: 0.01, str: x.str })),
      ...tB.map(x => ({ part: 'A5x', coin: x.coin, t: x.t + DAY, end: x.d + DAY, R: x.r, rp: 0.01, str: x.str })),
      ...s7.map(x => ({ part: '7d', coin: x.coin, t: x.t, end: x.end, R: x.R, rp: 0.01 })),
      ...s14.map(x => ({ part: '14d', coin: x.coin, t: x.t, end: x.end, R: x.R, rp: 0.01 })),
    ];
    const sStart = Math.min(...[...s7, ...s14].map(x => x.t)), sEnd = Math.max(...[...s7, ...s14].map(x => x.t));
    console.log(`Scenariusze 7 dni: ${s7.length}, 14 dni: ${s14.length} (z Krakena, od ${new Date(sStart).toISOString().slice(0, 10)} do ${new Date(sEnd).toISOString().slice(0, 10)}) · trend A1: ${tA.length}, A5+C6: ${tB.length}`);
    const sim = (parts, startT, L = {}) => {
      const maxPos = L.maxPos || 10, cap = L.cap || 0.10;
      const E2 = ev.filter(x => parts.includes(x.part) && x.t >= startT).sort((a, b) => a.t - b.t || (b.str || 0) - (a.str || 0));
      let bal = 1000, peak = 1000, dd = 0, day = '', dayStart = 1000, halted = false, skipped = 0; const open = [], done = [], curve = [[startT, 1000]];
      const closeUntil = t => { open.sort((a, b) => a.end - b.end); while (open.length && open[0].end <= t) { const o = open.shift(); bal += o.risk * o.R; done.push(o); curve.push([o.end, bal]); peak = Math.max(peak, bal); dd = Math.max(dd, 1 - bal / peak); } };
      for (const x of E2) {
        closeUntil(x.t);
        const d = new Date(x.t).toISOString().slice(0, 10); if (d !== day) { day = d; dayStart = bal; halted = false; }
        if (!halted && (dayStart - bal) / dayStart >= 0.06) halted = true;
        if (halted || open.length >= maxPos || open.some(o => o.coin === x.coin && o.part === x.part) || open.reduce((a, o) => a + o.risk, 0) + bal * x.rp > bal * cap + 1e-9) { skipped++; continue; }
        open.push({ ...x, risk: bal * x.rp });
      }
      closeUntil(Infinity);
      return { bal, dd, done, curve, skipped };
    };
    const startT = Math.max(Date.UTC(2023, 0, 1), sStart);
    console.log(`Wspólny okres: od ${new Date(startT).toISOString().slice(0, 10)}\n`);
    const ALL = ['A1', 'A5', '7d', '14d'];
    const CV = [['Tylko trend H1, limity 10 poz./10%', ['A1', 'A5'], {}], ['Tylko trend H1, 20 poz./10%', ['A1', 'A5'], { maxPos: 20 }], ['Tylko scenariusze 7 i 14 dni, 10 poz./10%', ['7d', '14d'], {}],
      ['KONTO W: wszystko, 10 poz./10% (jak teraz)', ALL, {}], ['KONTO W: wszystko, 20 poz./10%', ALL, { maxPos: 20 }], ['KONTO W: wszystko, 20 poz./15%', ALL, { maxPos: 20, cap: 0.15 }], ['KONTO W: wszystko, 30 poz./20%', ALL, { maxPos: 30, cap: 0.20 }],
      ['Trend A5+C6 sam (1%), 10 poz.', ['A5x'], {}],
      ['ZMIANA: tylko trend, A1 pełne 1% gdy A5 nie wchodzi', ['A1f', 'A5'], {}],
      ['ZMIANA: KONTO W, A1 pełne 1% gdy A5 nie wchodzi, 10 poz./10%', ['A1f', 'A5', '7d', '14d'], {}],
      ['2%: KONTO W, trend 2% na pozycję, limit 10 poz./ryzyko 10%', ['A1f2', 'A52', '7d', '14d'], {}],
      ['2%: KONTO W, trend 2% na pozycję, limit 10 poz./ryzyko 20%', ['A1f2', 'A52', '7d', '14d'], { cap: 0.20 }],
      ['2%: tylko trend 2%, 10 poz./20%', ['A1f2', 'A52'], { cap: 0.20 }], ['A5+C6 (0,5%) + 7 i 14 dni, 20 poz./10%', ['A5', '7d', '14d'], { maxPos: 20 }]];
    for (const [name, parts, L] of CV) {
      const r = sim(parts, startT, L); const rows = [];
      for (const y of [2023, 2024, 2025, 2026]) {
        const a = Date.UTC(y, 0, 1), b = Date.UTC(y + 1, 0, 1), cy = r.curve.filter(([t]) => t >= a && t < b); if (!cy.length) continue;
        const prev = r.curve.filter(([t]) => t < a).pop(), e0 = prev ? prev[1] : 1000, e1 = cy[cy.length - 1][1]; let pk = e0, d2 = 0; for (const [, e] of cy) { pk = Math.max(pk, e); d2 = Math.max(d2, 1 - e / pk); }
        const dn = r.done.filter(o => o.end >= a && o.end < b);
        const by = parts.map(pp => { const g = dn.filter(o => o.part === pp); return `${pp} ${g.reduce((q, o) => q + o.risk * o.R, 0) >= 0 ? '+' : ''}${g.reduce((q, o) => q + o.risk * o.R, 0).toFixed(0)} $`; }).join(', ');
        rows.push(`${y}: ${e0.toFixed(0)} $ → ${e1.toFixed(0)} $ (${e1 >= e0 ? '+' : ''}${(e1 - e0).toFixed(0)} $, ${pct(e1 / e0 - 1)}) · pozycji ${dn.length}, na plus ${(dn.filter(o => o.R > 0).length / Math.max(1, dn.length) * 100).toFixed(0)}% · spadek w roku ${(d2 * 100).toFixed(0)}% · [${by}]`);
      }
      console.log(`COMBO ${name}\n   ` + rows.join('\n   ') + `\n   razem: 1000 $ → ${r.bal.toFixed(0)} $ · ${r.done.length} pozycji, na plus ${(r.done.filter(o => o.R > 0).length / Math.max(1, r.done.length) * 100).toFixed(0)}% · pominięte przez limity ${r.skipped} · spadek maks. ${(r.dd * 100).toFixed(0)}%\n`);
    }
    return;
  }
  if ((process.env.ONLY || '').startsWith('years')) {
    const btcC = coins.find(c => c.sym === 'BTCUSDT'); const btcEr = t => { const i = btcC && btcC.ix.get(t); return i === undefined ? null : btcC.er40[i]; };
    const C6 = (c, i, d) => { const e = btcEr(d); return e !== null && e < 0.15 ? 0 : 1; };
    const V = process.env.HYB ? [['A1 (obecnie w W)', { entryN: 20, exitN: 10 }], ['A5 + C6', { entryN: 20, trailATR: 3, regime: true, chop: C6 }],
      ['H2 wejścia A5+C6, wyjście jak A1 (kanał 10 dni)', { entryN: 20, exitN: 10, regime: true, chop: C6 }],
      ['H3 wejścia A5+C6, stop luźniejszy z (3 ATR, kanał 10 dni)', { entryN: 20, trailATR: 3, loose: 10, regime: true, chop: C6 }],
      ['H4 jak H3, ale bez filtra BTC (LONG i SHORT zawsze), z C6', { entryN: 20, trailATR: 3, loose: 10, chop: C6 }],
      ['H5 wejścia A5+C6, stop ciągnięty 4 ATR', { entryN: 20, trailATR: 4, regime: true, chop: C6 }],
      ['H6 jak A5+C6, ryzyko 1,5%', { entryN: 20, trailATR: 3, regime: true, chop: C6, risk: 0.015 }]]
      : [['A1 (obecnie w W)', { entryN: 20, exitN: 10 }], ['A1 + C6', { entryN: 20, exitN: 10, chop: C6 }], ['A5', { entryN: 20, trailATR: 3, regime: true }], ['A5 + C6', { entryN: 20, trailATR: 3, regime: true, chop: C6 }]];
    const yrs = r => { const out = {}; for (const y of [2023, 2024, 2025, 2026]) { const a = Date.UTC(y, 0, 1), b = Date.UTC(y + 1, 0, 1), cy = r.curve.filter(([d]) => d >= a && d < b); if (!cy.length) continue; const prev = r.curve.filter(([d]) => d < a).pop(); out[y] = [prev ? prev[1] : 1000, cy[cy.length - 1][1], cy]; } return out; };
    if (process.env.HYB) { // H1: dwa konta po 500 $ – A1 i A5+C6 równolegle
      const ra = trendSim(coins, regime, { ...base, entryN: 20, exitN: 10 }), rb = trendSim(coins, regime, { ...base, entryN: 20, trailATR: 3, regime: true, chop: C6 });
      const mb = new Map(rb.curve); const curve = ra.curve.map(([d, e]) => [d, (e + (mb.get(d) ?? e)) / 2]); let pk = 0, dd = 0; for (const [, e] of curve) { pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); }
      const Y = yrs({ curve }); console.log('YEARS H1 pół na pół: 500 $ na A1 + 500 $ na A5+C6 (osobno)\n   ' + Object.entries(Y).map(([y, [e0, e1, cy]]) => { let p2 = e0, d2 = 0; for (const [, e] of cy) { p2 = Math.max(p2, e); d2 = Math.max(d2, 1 - e / p2); } return `${y}: ${e0.toFixed(0)} $ → ${e1.toFixed(0)} $ (${e1 >= e0 ? '+' : ''}${(e1 - e0).toFixed(0)} $, ${pct(e1 / e0 - 1)}) · spadek w roku ${(d2 * 100).toFixed(0)}%`; }).join('\n   ') + `\n   razem: 1000 $ → ${curve[curve.length - 1][1].toFixed(0)} $ · spadek maks. ${(dd * 100).toFixed(0)}%`);
    }
    for (const [name, v] of V) {
      const r = trendSim(coins, regime, { ...base, ...v }); const rows = [];
      for (const y of [2023, 2024, 2025, 2026]) {
        const a = Date.UTC(y, 0, 1), b = Date.UTC(y + 1, 0, 1), cy = r.curve.filter(([d]) => d >= a && d < b); if (!cy.length) continue;
        const prev = r.curve.filter(([d]) => d < a).pop(), e0 = prev ? prev[1] : 1000, e1 = cy[cy.length - 1][1];
        let pk = e0, dd = 0; for (const [, e] of cy) { pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); }
        const tr = r.trades.filter(x => x.d >= a && x.d < b);
        rows.push(`${y}: ${e0.toFixed(0)} $ → ${e1.toFixed(0)} $ (${e1 >= e0 ? '+' : ''}${(e1 - e0).toFixed(0)} $, ${pct(e1 / e0 - 1)}) · transakcji ${tr.length}, na plus ${(tr.filter(x => x.r > 0).length / Math.max(1, tr.length) * 100).toFixed(0)}% · spadek w roku ${(dd * 100).toFixed(0)}%`);
      }
      console.log(`YEARS ${name}\n   ` + rows.join('\n   ') + `\n   razem: 1000 $ → ${r.eq.toFixed(0)} $ · ${r.trades.length} transakcji · śr. ${(r.trades.reduce((q, x) => q + x.r, 0) / Math.max(1, r.trades.length)).toFixed(2)}R · spadek maks. ${(r.dd * 100).toFixed(0)}%`);
    }
    const bc = btcC.k; for (const y of [2023, 2024, 2025, 2026]) { const i0 = bc.t.findIndex(t => t >= Date.UTC(y, 0, 1)), i1 = bc.t.findIndex(t => t >= Date.UTC(y + 1, 0, 1)); const e = i1 < 0 ? bc.c.length - 1 : i1 - 1; console.log(`YEARS BTC ${y}: ${pct(bc.c[e] / bc.c[Math.max(0, i0 - 1)] - 1)}`); }
    return;
  }
  if (process.env.ONLY === 'chop') {
    const btcC = coins.find(c => c.sym === 'BTCUSDT');
    const btcEr = t => { const i = btcC && btcC.ix.get(t); return i === undefined ? null : btcC.er40[i]; };
    const streak = (tr, n) => tr.length >= n && tr.slice(-n).every(x => x.r < 0);
    const CH = [
      ['bez filtra', null],
      ['C1 pomiń, gdy ADX coina < 20 (rynek boczny)', (c, i) => c.adx[i] !== null && c.adx[i] < 20 ? 0 : 1],
      ['C2 połowa ryzyka, gdy ADX coina < 20', (c, i) => c.adx[i] !== null && c.adx[i] < 20 ? 0.5 : 1],
      ['C3 pomiń, gdy wydajność ruchu coina z 40 dni < 0,15', (c, i) => c.er40[i] !== null && c.er40[i] < 0.15 ? 0 : 1],
      ['C4 połowa ryzyka, gdy wydajność ruchu coina z 40 dni < 0,15', (c, i) => c.er40[i] !== null && c.er40[i] < 0.15 ? 0.5 : 1],
      ['C5 połowa ryzyka, gdy cały rynek (BTC, 40 dni) boczny < 0,15', (c, i, d) => { const e = btcEr(d); return e !== null && e < 0.15 ? 0.5 : 1; }],
      ['C6 pomiń, gdy cały rynek (BTC, 40 dni) boczny < 0,15', (c, i, d) => { const e = btcEr(d); return e !== null && e < 0.15 ? 0 : 1; }],
      ['C7 połowa ryzyka po 4 stratach z rzędu (aż do pierwszej wygranej)', (c, i, d, tr) => streak(tr, 4) ? 0.5 : 1],
      ['C8 połowa ryzyka po 6 stratach z rzędu', (c, i, d, tr) => streak(tr, 6) ? 0.5 : 1],
    ];
    for (const [bn, bv] of [['A1 (20/10, jak konto W)', { entryN: 20, exitN: 10 }], ['A5 (20, stop ciągnięty 3 ATR + filtr BTC)', { entryN: 20, trailATR: 3, regime: true }]]) {
      console.log(`\n=== FILTR RYNKU BOCZNEGO – baza ${bn} ===`);
      for (const [name, f] of CH) {
        const r = trendSim(coins, regime, { ...base, ...bv, chop: f }), tr = r.trades, avg = a => a.length ? a.reduce((s, x) => s + x.rw, 0) / a.length : 0;
        const ly = tr.filter(x => x.t >= y1), h1 = tr.filter(x => x.t < mid), h2 = tr.filter(x => x.t >= mid);
        console.log(`${name.padEnd(66)} ${String(tr.length).padStart(4)} tr. · na plus ${(tr.filter(x => x.r > 0).length / Math.max(1, tr.length) * 100).toFixed(0)}% · śr. ${avg(tr).toFixed(2)}R (1. poł. ${avg(h1).toFixed(2)}, 2. poł. ${avg(h2).toFixed(2)}, rok ${avg(ly).toFixed(2)}) · 1000 $ → ${r.eq.toFixed(0)} $ · ostatni rok ${pct(retSince(r.curve, y1))} · spadek maks. ${(r.dd * 100).toFixed(0)}%`);
      }
    }
    return;
  }
  console.log('\n=== B) RANKING SIŁY: co 7 dni LONG najsilniejsze, SHORT najsłabsze (cały kapitał w grze) ===');
  const VB = [
    ['B1 LONG top 5 + SHORT dół 5, siła z 28 dni', { look: 28, n: 5, short: true, gross: 1 }],
    ['B2 tylko LONG top 5 (28 dni)', { look: 28, n: 5, gross: 1 }],
    ['B3 tylko LONG top 5 + filtr BTC (poza nim gotówka)', { look: 28, n: 5, gross: 1, regime: true }],
    ['B4 L/S top/dół 5 + filtr BTC (LONG nad SMA100, SHORT pod)', { look: 28, n: 5, short: true, gross: 1, regime: true }],
    ['B5 B4, siła z 14 dni', { look: 14, n: 5, short: true, gross: 1, regime: true }],
    ['B6 B4, waga wg zmienności, 50% kapitału', { look: 28, n: 5, short: true, gross: 0.5, regime: true, volW: true }],
  ];
  for (const [name, v] of VB) {
    const r = momSim(coins, regime, { from, ...v }); const n = r.wk.length, m = r.wk.reduce((a, b) => a + b, 0) / Math.max(1, n);
    const sd = Math.sqrt(r.wk.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, n)); const half = Math.floor(n / 2);
    const g = a => a.reduce((e, x) => e * (1 + x), 1) - 1;
    console.log(`${name}\n   tygodni ${n} · na plus ${(r.wk.filter(x => x > 0).length / Math.max(1, n) * 100).toFixed(0)}% · śr. tydzień ${pct(m)} · 1. połowa ${pct(g(r.wk.slice(0, half)))}, 2. połowa ${pct(g(r.wk.slice(half)))} · Sharpe ${(sd ? m / sd * Math.sqrt(52) : 0).toFixed(2)}\n   konto 1000 $ → ${r.eq.toFixed(0)} $ · ostatni rok ${pct(retSince(r.curve, y1))} · największy spadek ${(r.dd * 100).toFixed(0)}%`);
  }
  const bh = btc.k.c, bi = btc.k.t.findIndex(t => t >= from), by = btc.k.t.findIndex(t => t >= y1);
  console.log(`\nDla porównania: samo trzymanie BTC od 1.01.2023 ${pct(bh[bh.length - 1] / bh[bi] - 1)}, w ostatnim roku ${pct(bh[bh.length - 1] / bh[by] - 1)}.`);
}
main().catch(e => { console.error(e); process.exit(1); });

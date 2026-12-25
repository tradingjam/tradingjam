// 25.12.2026 (prośba Pawła): czy ucinać shorty, gdy BTC mocno rośnie? Część trendowa kont W i W2 (A1 + A5+C6). Tylko badanie.
const X = require('../app/exchanges.js');
const E = require('../app/engine.js');
const N = +(process.env.N_COINS || 150), COST = +(process.env.COST || 0.0025); // koszt jednej strony (prowizja + poślizg)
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
        if (exit === null && o.cut && o.cut(d, p)) { exit = c.k.c[i]; p.cut = 1; }
      }
      if (exit !== null) {
        const gross = (L ? exit - p.entry : p.entry - exit) / p.unit, cost = (2 * COST * p.entry) / p.unit, r = gross - cost;
        eq += r * p.risk; trades.push({ r, rw: r * (p.mult ?? 1), t: p.t, d, side: p.side, days: (d - p.t) / DAY, coin: c.base || c.sym.replace(/USDT$/, ''), str: p.str, cut: p.cut || 0 }); open.delete(id);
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

function erD(c, n) { const o = new Array(c.length).fill(null); for (let i = n; i < c.length; i++) { let s = 0; for (let j = i - n + 1; j <= i; j++) s += Math.abs(c[j] - c[j - 1]); o[i] = s ? Math.abs(c[i] - c[i - n]) / s : 0; } return o; }

const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0, f = x => (x >= 0 ? '+' : '') + x.toFixed(2);
(async () => {
  let bn = (await X.binanceTickers()).filter(t => t.qv >= 3e6).sort((a, b) => b.qv - a.qv).slice(0, N);
  const kr = new Set((await require('../bot/venues.js').VENUES.kraken.tickers()).map(t => E.cleanBase(t.base))); bn = bn.filter(t => kr.has(E.cleanBase(t.base)));
  const coins = [];
  for (const t of bn) { try { const k = await X.getKlines('binance', t.sym, '1d', 1500); if (!k || k.c.length < 200) continue; coins.push({ sym: t.sym, base: t.base, k, atr: atr(k, 20), ix: new Map(k.t.map((x, i) => [x, i])), qv: k.v.map((v, i) => v * k.c[i]) }); } catch (e) { } }
  const B = (coins.find(c => c.sym === 'BTCUSDT') || { k: await X.binanceKlines('BTCUSDT', '1d', 1500) }).k, er = erD(B.c, 40), regime = new Map(), bi = new Map(B.t.map((t, i) => [t, i]));
  B.t.forEach((t, i) => { const m = sma(B.c, 100, i); if (m) regime.set(t, B.c[i] > m); });
  const from = Date.UTC(2023, 0, 1), last = B.t[B.t.length - 1], mid = from + (last - from) / 2;
  const cross = new Set(), up = q => new Set(B.t.filter((t, i) => i >= 3 && B.c[i] / B.c[i - 3] - 1 >= q)), dn = q => new Set(B.t.filter((t, i) => i >= 3 && B.c[i] / B.c[i - 3] - 1 <= -q));
  B.t.forEach((t, i) => { if (i && regime.get(t) === true && regime.get(B.t[i - 1]) === false) cross.add(t); });
  const S = set => (d, p) => p.side === 'SHORT' && p.t < d && set.has(d);
  const V = [['BEZ CIĘCIA (jak teraz)', null], ['BTC wraca nad SMA100', S(cross), cross], ['BTC +10% w 3 dni', S(up(.10)), up(.10)], ['kontrola: BTC +7% w 3 dni', S(up(.07)), up(.07)], ['kontrola: BTC +15% w 3 dni', S(up(.15)), up(.15)],
    ['BTC +10% w 3 dni, tylko shorty na minusie', (d, p) => S(up(.10))(d, p) && p.c.k.c[p.c.ix.get(d)] > p.entry, up(.10)]];
  const big = { from, risk: 0.01, maxOpen: 1000, stopATR: 2 }, C6 = (c, i, d) => { const e = er[bi.get(d)]; return e !== null && e !== undefined && e < 0.15 ? 0 : 1; };
  console.log(`WYN coiny ${coins.length}, 2023-01-01 – ${new Date(last).toISOString().slice(0, 10)}`);
  const acc = (tA, tB, m, cap) => { const k5 = new Set(tB.map(x => x.coin + '|' + x.t));
    const ev = [...tA.map(x => ({ ...x, part: 'A1', rp: k5.has(x.coin + '|' + x.t) ? .005 * m : .01 * m })), ...tB.map(x => ({ ...x, part: 'A5', rp: .005 * m }))].sort((a, b) => a.t - b.t || (b.str || 0) - (a.str || 0));
    let bal = 1000, pk = 1000, dd = 0; const open = [], y = {}; const close = t => { open.sort((a, b) => a.d - b.d); while (open.length && open[0].d <= t) { const o = open.shift(); bal += o.risk * o.r; const q = new Date(o.d).getUTCFullYear(); y[q] = bal; pk = Math.max(pk, bal); dd = Math.max(dd, 1 - bal / pk); } };
    for (const x of ev) { close(x.t); if (open.length >= 10 || open.some(o => o.coin === x.coin && o.part === x.part) || open.reduce((a, o) => a + o.risk, 0) + bal * x.rp > bal * cap + 1e-9) continue; open.push({ ...x, risk: bal * x.rp }); } close(Infinity); return { bal, dd, y }; };
  let base = null;
  for (const [name, cut, set] of V) {
    const tA = trendSim(coins, regime, { ...big, entryN: 20, exitN: 10, cut }).trades, tB = trendSim(coins, regime, { ...big, entryN: 20, trailATR: 3, regime: true, chop: C6, cut }).trades;
    const all = [...tA.map(x => ({ ...x, part: 'A1' })), ...tB.map(x => ({ ...x, part: 'A5' }))], sh = all.filter(x => x.side === 'SHORT'), m = new Map(sh.map(x => [x.part + x.coin + x.t, x]));
    if (!base) base = m;
    const ct = sh.filter(x => x.cut), pr = ct.map(x => [x, base.get(x.part + x.coin + x.t)]).filter(q => q[1]), df = pr.map(([a, b]) => a.r - b.r), days = new Set(ct.map(x => x.d));
    const w = acc(tA, tB, 1, .10), w2 = acc(tA, tB, 2, .20), sr = a => f(mean(a.map(x => x.r)));
    const yr = w => { let p = 1000; return [2023, 2024, 2025, 2026].map(q => { const v = w.y[q] ?? p, s = ((v / p - 1) * 100).toFixed(0); p = v; return `${q} ${s}%`; }).join(' '); };
    console.log(`WYN ${name}\nWYN   shorty ${sh.length} śr ${sr(sh)}R suma ${sh.reduce((s, x) => s + x.r, 0).toFixed(0)}R poł. ${sr(sh.filter(x => x.t < mid))}/${sr(sh.filter(x => x.t >= mid))} · ucięte ${ct.length} w ${days.size} dniach (sygnałów ${set ? [...set].filter(t => t >= from).length : 0}) · ucięte dały ${sr(ct)}R, bez cięcia ${f(mean(pr.map(q => q[1].r)))}R, cięcie lepsze w ${pr.length ? Math.round(100 * df.filter(x => x > 0).length / df.length) : 0}% · różnica ${df.reduce((s, x) => s + x, 0).toFixed(0)}R\nWYN   W ${w.bal.toFixed(0)}$ spadek ${(w.dd * 100).toFixed(0)}% [${yr(w)}] · W2 ${w2.bal.toFixed(0)}$ spadek ${(w2.dd * 100).toFixed(0)}% [${yr(w2)}]`);
    if (name === 'BTC +10% w 3 dni') { const g = {}; for (const [a, b] of pr) { const k = new Date(a.d).toISOString().slice(0, 10); (g[k] = g[k] || []).push(a.r - b.r); } console.log('WYN   dni: ' + Object.entries(g).map(([k, v]) => `${k} ${v.length}szt ${f(v.reduce((s, x) => s + x, 0))}R`).join(', ')); }
  }
})().catch(e => { console.error(e); process.exit(1); });

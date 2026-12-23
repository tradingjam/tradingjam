// 23.12.2026 – czy coś poniżej 7 dni zarabia: szybki trend 4h, wybicie dzienne z krótkim trzymaniem, odbicia po dużych ruchach.
// Tylko badanie. Wejście po zamknięciu świecy sygnału; płynność liczona z danych z tamtego dnia; najdłużej 7 dni w pozycji.
const X = require('../app/exchanges.js');
const N = +(process.env.N_COINS || 120), B = 4 * 36e5, DAY = 864e5, FROM = Date.UTC(2023, 0, 1);
const COST = 0.0025, FUND = 0.0001 / 2; // 0,25% na stronę; funding 0,01%/8 h płacony przez LONG-i (na świecę 4h)
const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
function atr(k, n) { const o = []; let a = null; for (let i = 0; i < k.c.length; i++) { const tr = i ? Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - k.c[i - 1]), Math.abs(k.l[i] - k.c[i - 1])) : k.h[i] - k.l[i]; a = a === null ? tr : (a * (n - 1) + tr) / n; o.push(i >= n ? a : null); } return o; }
const hh = (a, i, n) => { let m = -Infinity; for (let j = i - n; j < i; j++) m = Math.max(m, a[j]); return m; };
const ll = (a, i, n) => { let m = Infinity; for (let j = i - n; j < i; j++) m = Math.min(m, a[j]); return m; };
const brk = n => (c, i) => c.k.c[i] > hh(c.k.h, i, n) ? 1 : c.k.c[i] < ll(c.k.l, i, n) ? -1 : 0;
const chg = (c, i, n) => c.k.c[i] / c.k.c[i - n] - 1;
const dayEnd = (c, i) => (c.k.t[i] + B) % DAY === 0;
const V = [
  ['T1 trend 4h: wybicie 20 świec (3 dni), wyjście 10 świec', { sig: brk(20), exitN: 10, stop: 2, max: 42 }],
  ['T2 trend 4h: wybicie 55 świec (9 dni), wyjście 20 świec', { sig: brk(55), exitN: 20, stop: 2, max: 42 }],
  ['T3 trend 4h: wybicie 55 świec, stop ciągnięty 3 ATR, z trendem BTC', { sig: brk(55), trail: 3, stop: 3, max: 42, btc: 1 }],
  ['T4 trend 4h: wybicie 120 świec (20 dni), stop ciągnięty 4 ATR, z trendem BTC', { sig: brk(120), trail: 4, stop: 4, max: 42, btc: 1 }],
  ['D3 wybicie 20 dni na zamknięciu dnia, trzymanie 3 dni', { sig: (c, i) => dayEnd(c, i) ? brk(120)(c, i) : 0, stop: 4, max: 18 }],
  ['D5 wybicie 20 dni na zamknięciu dnia, trzymanie 5 dni', { sig: (c, i) => dayEnd(c, i) ? brk(120)(c, i) : 0, stop: 4, max: 30 }],
  ['D7 wybicie 20 dni na zamknięciu dnia, trzymanie 7 dni', { sig: (c, i) => dayEnd(c, i) ? brk(120)(c, i) : 0, stop: 4, max: 42 }],
  ['O1 LONG po spadku ≥ 15% w dobę, trzymanie 3 dni', { sig: (c, i) => chg(c, i, 6) <= -0.15 ? 1 : 0, stop: 4, max: 18 }],
  ['O2 SHORT po wzroście ≥ 20% w dobę, trzymanie 3 dni', { sig: (c, i) => chg(c, i, 6) >= 0.2 ? -1 : 0, stop: 4, max: 18 }],
  ['O3 LONG po wzroście ≥ 20% w dobę (z ruchem), trzymanie 3 dni', { sig: (c, i) => chg(c, i, 6) >= 0.2 ? 1 : 0, stop: 4, max: 18 }],
];
function trades(coins, reg, v) {
  const out = [];
  for (const c of coins) { const k = c.k; let i = Math.max(181, k.t.findIndex(t => t >= FROM)); if (i < 181) continue;
    for (; i < k.c.length - 1; i++) {
      if (c.qv[i] < 2e6 || !c.a[i]) continue; const s = v.sig(c, i); if (!s) continue;
      if (v.btc) { const r = reg.get(k.t[i]); if (r === undefined || r !== s) continue; }
      const e = k.c[i], u = v.stop * c.a[i]; let st = e - s * u, x = null, j = i + 1, best = e;
      for (; j < k.c.length; j++) {
        if (s > 0 ? k.l[j] <= st : k.h[j] >= st) { x = s > 0 ? Math.min(k.o[j], st) : Math.max(k.o[j], st); break; }
        if (v.exitN && (s > 0 ? k.c[j] < ll(k.l, j, v.exitN) : k.c[j] > hh(k.h, j, v.exitN))) { x = k.c[j]; break; }
        if (j - i >= v.max) { x = k.c[j]; break; }
        if (v.trail) { best = s > 0 ? Math.max(best, k.c[j]) : Math.min(best, k.c[j]); const q = best - s * v.trail * c.a[j]; st = s > 0 ? Math.max(st, q) : Math.min(st, q); }
      }
      if (x === null) break;
      const g = s * (x - e) / u, cost = (2 * COST + (s > 0 ? FUND * (j - i) : 0)) * e / u;
      out.push({ t: k.t[i] + B, end: k.t[j] + B, s, g, r: g - cost, vol: Math.abs(c.k.c[i] / c.k.c[i - 6] - 1) }); i = j - 1;
    } }
  return out.sort((a, b) => a.t - b.t || b.vol - a.vol);
}
function account(tr) { let bal = 1000, pk = 1000, dd = 0, n = 0; const open = []; const close = t => { open.sort((a, b) => a.end - b.end); while (open.length && open[0].end <= t) { const o = open.shift(); bal += o.risk * o.r; pk = Math.max(pk, bal); dd = Math.max(dd, 1 - bal / pk); } };
  for (const x of tr) { close(x.t); if (open.length >= 10) continue; open.push({ ...x, risk: bal * 0.01 }); n++; } close(Infinity); return { bal, dd, n }; }
(async () => {
  const bn = (await X.binanceTickers()).filter(t => t.qv >= 1e6).sort((a, b) => b.qv - a.qv).slice(0, N), coins = [];
  for (const t of bn) { try { const k = await X.getKlines('binance', t.sym, '4h', 9400); if (!k || k.c.length < 800) continue;
    const q = k.v.map((x, i) => x * k.c[i]); let s = 0; const qv = q.map((x, i) => { s += x; if (i >= 180) s -= q[i - 180]; return i >= 179 ? s / 30 : 0; }); coins.push({ sym: t.sym, k, a: atr(k, 20), qv }); } catch (e) { console.log(t.sym, e.message); } }
  const b = coins.find(c => c.sym === 'BTCUSDT').k, reg = new Map(); let s = 0; b.c.forEach((x, i) => { s += x; if (i >= 600) s -= b.c[i - 600]; if (i >= 599) reg.set(b.t[i], x > s / 600 ? 1 : -1); });
  const last = b.t[b.t.length - 1], mid = FROM + (last - FROM) / 2; console.log(`WYN coiny ${coins.length}, BTC od ${new Date(b.t[0]).toISOString().slice(0, 10)} do ${new Date(last).toISOString().slice(0, 10)}`);
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(2);
  for (const [name, v] of V) { const tr = trades(coins, reg, v), r = a => f(mean(a.map(x => x.r)));
    const w = new Map(); for (const x of tr) { const q = Math.floor(x.t / (7 * DAY)); w.set(q, (w.get(q) || []).concat(x.r)); } const wm = [...w.values()].map(mean), m = mean(wm), sd = Math.sqrt(mean(wm.map(x => (x - m) ** 2))), t = m / (sd / Math.sqrt(wm.length));
    const ac = account(tr);
    console.log(`WYN ${name}\nWYN    n ${tr.length} · plus ${(100 * tr.filter(x => x.r > 0).length / tr.length).toFixed(0)}% · brutto ${f(mean(tr.map(x => x.g)))}R · netto ${r(tr)}R · poł. ${r(tr.filter(x => x.t < mid))}/${r(tr.filter(x => x.t >= mid))} · lata ${[2023, 2024, 2025, 2026].map(y => r(tr.filter(x => new Date(x.t).getUTCFullYear() === y))).join(' ')} · L ${r(tr.filter(x => x.s > 0))} S ${r(tr.filter(x => x.s < 0))} · t tyg. ${t.toFixed(1)} · śr. ${mean(tr.map(x => (x.end - x.t) / DAY)).toFixed(1)} dnia · konto ${ac.bal.toFixed(0)}$ (${ac.n} poz.) spadek ${(ac.dd * 100).toFixed(0)}%`);
  }
})().catch(e => { console.error(e); process.exit(1); });

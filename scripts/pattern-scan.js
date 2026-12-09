// Szukanie wyraźnych potrójnych szczytów na coinach z historii aplikacji (do materiałów edukacyjnych / rolek).
const X = require('../app/exchanges.js');
const fs = require('fs');
const IVS = (process.env.IVS || '1h,4h').split(',');
(async () => {
  let syms = [];
  try { const h = JSON.parse(fs.readFileSync('history.json', 'utf8')); syms = [...new Set(h.filter(p => p.ex === 'binance').map(p => p.sym))]; } catch (e) {}
  const extra = (process.env.EXTRA || '').split(',').filter(Boolean);
  syms = [...new Set([...syms, ...extra])];
  console.log('coinów', syms.length);
  const found = [];
  for (const sym of syms) for (const iv of IVS) {
    let k; try { k = await X.binanceKlines(sym, iv, 1000); } catch (e) { continue; }
    const n = k.t.length, W = 4, piv = [];
    for (let i = W; i < n - W; i++) { let ok = true; for (let j = i - W; j <= i + W; j++) if (k.h[j] > k.h[i]) { ok = false; break; } if (ok) piv.push(i); }
    for (let a = 0; a + 2 < piv.length; a++) {
      const [p1, p2, p3] = [piv[a], piv[a + 1], piv[a + 2]];
      const g1 = p2 - p1, g2 = p3 - p2; if (g1 < 6 || g2 < 6 || g1 > 60 || g2 > 60 || Math.max(g1, g2) > 2.5 * Math.min(g1, g2)) continue;
      const hs = [k.h[p1], k.h[p2], k.h[p3]], top = Math.max(...hs), avg = (hs[0] + hs[1] + hs[2]) / 3, spread = (top - Math.min(...hs)) / avg * 100;
      let t1 = Infinity, t2 = Infinity; for (let i = p1; i <= p2; i++) t1 = Math.min(t1, k.l[i]); for (let i = p2; i <= p3; i++) t2 = Math.min(t2, k.l[i]);
      const neck = Math.min(t1, t2), depth = (avg - neck) / avg * 100, tdiff = Math.abs(t1 - t2) / avg * 100;
      if (spread > 1.6 || depth < 3 || depth < 3 * spread || tdiff > depth * 0.5) continue;
      if (p1 < 30 || k.c[p1 - 30] > avg * (1 - depth / 100 * 1.2)) continue; // wcześniej trend wzrostowy
      let brk = -1; for (let i = p3 + 1; i < Math.min(n, p3 + 40); i++) { if (k.h[i] > top * 1.004) break; if (k.c[i] < neck) { brk = i; break; } }
      if (brk < 0 || brk + 5 >= n) continue;
      let mn = Infinity, mi = brk; for (let i = brk; i < Math.min(n, brk + 80); i++) if (k.l[i] < mn) { mn = k.l[i]; mi = i; }
      const drop = (neck - mn) / neck * 100, fromTop = (avg - mn) / avg * 100;
      const score = drop / depth * 2 + (1.6 - spread) + (fromTop > 10 ? 1 : 0);
      found.push({ sym, iv, p1: k.t[p1], p2: k.t[p2], p3: k.t[p3], brk: k.t[brk], low: k.t[mi], spread: +spread.toFixed(2), depth: +depth.toFixed(1), drop: +drop.toFixed(1), fromTop: +fromTop.toFixed(1), top, neck, score: +score.toFixed(2), recent: (Date.now() - k.t[p3]) / 864e5 });
    }
  }
  found.sort((a, b) => b.score - a.score);
  for (const f of found.slice(0, 25)) console.log('TT', JSON.stringify({ ...f, p1: new Date(f.p1).toISOString().slice(0, 16), p3: new Date(f.p3).toISOString().slice(0, 16), recent: +f.recent.toFixed(0) }));
  const take = found.slice(0, 4);
  for (const f of take) {
    const ms = { '1h': 36e5, '4h': 144e5 }[f.iv];
    const k = await X.binanceKlines(f.sym, f.iv, 1000);
    const a = k.t.findIndex(t => t >= f.p1 - 40 * ms), b = k.t.findIndex(t => t >= f.low + 15 * ms);
    console.log('CANDLES', f.sym, f.iv);
    for (let i = Math.max(0, a); i < (b < 0 ? k.t.length : b); i++) console.log('K', [k.t[i], k.o[i], k.h[i], k.l[i], k.c[i], k.v[i]].join(','));
  }
})();

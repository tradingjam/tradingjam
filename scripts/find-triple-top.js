// Szuka potrójnych szczytów na coinach z historii aplikacji (Binance, świece 1h i 4h) – materiał na rolkę edukacyjną.
// Wypisuje kandydatów: 3 szczyty w ±2,5%, dołki między nimi ≥ 3,5% niżej, potem co zrobiła cena (przebicie linii dołków, ruch).
const fs = require('fs');
const H = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const syms = [...new Set(H.filter(p => p.ex === 'binance').map(p => p.sym))].concat(['ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'SUIUSDT', 'LINKUSDT', 'AVAXUSDT', 'HYPEUSDT']);
const get = async (s, iv) => { const r = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${s}&interval=${iv}&limit=1000`); if (!r.ok) throw new Error(r.status); const k = await r.json(); return { t: k.map(x => +x[0]), o: k.map(x => +x[1]), h: k.map(x => +x[2]), l: k.map(x => +x[3]), c: k.map(x => +x[4]) }; };
const pivH = (k, i, w) => { for (let j = i - w; j <= i + w; j++) if (j !== i && k.h[j] >= k.h[i]) return false; return true; };
(async () => {
  const out = [];
  for (const s of [...new Set(syms)]) for (const iv of ['1h', '4h']) {
    let k; try { k = await get(s, iv); } catch (e) { continue; }
    const W = 4, P = []; for (let i = W; i < k.t.length - W; i++) if (pivH(k, i, W)) P.push(i);
    for (let a = 0; a + 2 < P.length; a++) {
      const [i1, i2, i3] = [P[a], P[a + 1], P[a + 2]];
      if (i3 - i1 < 18 || i3 - i1 > 90 || i2 - i1 < 6 || i3 - i2 < 6) continue;
      const hs = [k.h[i1], k.h[i2], k.h[i3]], mx = Math.max(...hs), mn = Math.min(...hs);
      if ((mx - mn) / mx > 0.025) continue;
      let t1 = Infinity, t2 = Infinity; for (let j = i1; j <= i2; j++) t1 = Math.min(t1, k.l[j]); for (let j = i2; j <= i3; j++) t2 = Math.min(t2, k.l[j]);
      const neck = Math.min(t1, t2), depth = (mn - Math.max(t1, t2)) / mn;
      if (depth < 0.035) continue;
      // trend przed: cena 30 świec przed 1. szczytem niżej o ≥ 8%
      const i0 = Math.max(0, i1 - 30); if (k.c[i0] > mn * 0.92) continue;
      // po 3. szczycie: przebicie linii dołków i ruch w ciągu 40 świec
      let brk = -1, lo = Infinity, hi = -Infinity; for (let j = i3 + 1; j < Math.min(k.t.length, i3 + 60); j++) { if (brk < 0 && k.c[j] < neck) brk = j; lo = Math.min(lo, k.l[j]); hi = Math.max(hi, k.h[j]); }
      if (i3 + 25 > k.t.length) continue;
      const drop = (lo / neck - 1) * 100, up = (hi / mx - 1) * 100;
      out.push({ s, iv, i1, i2, i3, t1: k.t[i1], t3: k.t[i3], spread: +((mx - mn) / mx * 100).toFixed(2), depth: +(depth * 100).toFixed(1), brk: brk > 0, drop: +drop.toFixed(1), up: +up.toFixed(1), score: (brk > 0 ? 1 : 0) * 5 + Math.min(-drop, 25) / 5 - (mx - mn) / mx * 100 + depth * 20, k: { t: k.t.slice(Math.max(0, i1 - 40), i3 + 45), o: k.o.slice(Math.max(0, i1 - 40), i3 + 45), h: k.h.slice(Math.max(0, i1 - 40), i3 + 45), l: k.l.slice(Math.max(0, i1 - 40), i3 + 45), c: k.c.slice(Math.max(0, i1 - 40), i3 + 45) } });
    }
  }
  out.sort((a, b) => b.score - a.score);
  for (const x of out.slice(0, 15)) console.log(`CAND ${x.s} ${x.iv} ${new Date(x.t1).toISOString().slice(0, 16)}→${new Date(x.t3).toISOString().slice(0, 16)} rozrzut szczytów ${x.spread}% · głębokość ${x.depth}% · przebicie ${x.brk} · ruch po: dół ${x.drop}% / góra ${x.up}% · score ${x.score.toFixed(1)}`);
  for (const x of out.slice(0, 6)) console.log('JSON ' + JSON.stringify(x));
})();

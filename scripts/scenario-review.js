// Przegląd wszystkich rozegranych scenariuszy (history.json + history2.json) na świecach 1h:
// jak daleko cena szła w stronę celu (MFE) i przeciw (MAE) oraz jak wyszłyby inne ustawienia celu/stopu.
// Uruchamiane ręcznie (workflow adhoc). Nie zmienia niczego w aplikacji ani w botach.
const X = require('../app/exchanges.js');
const get = async u => { const r = await fetch(u); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); };
const REPO = process.env.GITHUB_REPOSITORY || 'tradingjam/tradingjam';
const HMS = { '1h': 24 * 36e5, '4h': 72 * 36e5, '1d': 14 * 864e5 };

// symulacja jednej pozycji na świecach 1h; poziomy w R (1R = odległość wejście–stop). Stop pierwszy w tej samej świecy.
function sim(bars, p, o) {
  const L = p.dir === 'LONG', e = p.price, R = Math.abs(e - p.stop), sg = L ? 1 : -1;
  const at = x => e + sg * x * R; // cena dla x R
  let stopR = -(o.stop || 1), tgtR = o.tgt || 2, be = false, best = 0;
  const end = p.t + HMS[p.iv] * (o.len || 1);
  let last = null;
  for (const b of bars) {
    if (b.t + 36e5 <= p.t) continue; // świeca zamknięta przed wejściem
    if (b.t >= end) break;
    const hi = (L ? b.h - e : e - b.l) / R, lo = (L ? b.l - e : e - b.h) / R; // w R, w stronę i przeciw
    if (lo <= stopR) return { r: stopR, how: 'stop' };
    if (o.tgt !== Infinity && hi >= tgtR) return { r: tgtR, how: 'cel' };
    best = Math.max(best, hi);
    if (o.beAt && !be && best >= o.beAt) { be = true; stopR = Math.max(stopR, 0); }
    if (o.trail && best >= tgtR) { stopR = Math.max(stopR, best - 1); }
    if (o.cutH && b.t - p.t >= o.cutH * 36e5 && best < (o.cutMin || 0.5)) return { r: ((L ? b.c - e : e - b.c) / R), how: 'cięcie' };
    last = b;
  }
  return last ? { r: Math.max(stopR, (L ? last.c - e : e - last.c) / R), how: 'czas' } : null;
}
function excursions(bars, p) {
  const L = p.dir === 'LONG', e = p.price, R = Math.abs(e - p.stop);
  let mfe = 0, mae = 0, mfeBeforeStop = null; const end = p.t + HMS[p.iv];
  for (const b of bars) {
    if (b.t + 36e5 <= p.t) continue; if (b.t >= end) break;
    const hi = (L ? b.h - e : e - b.l) / R, lo = (L ? b.l - e : e - b.h) / R;
    if (lo <= -1 && mfeBeforeStop === null) mfeBeforeStop = mfe;
    mfe = Math.max(mfe, hi); mae = Math.min(mae, lo);
  }
  return { mfe, mae, mfeBeforeStop: mfeBeforeStop === null ? mfe : mfeBeforeStop };
}

(async () => {
  const h1 = await get(`https://raw.githubusercontent.com/${REPO}/data/history.json?t=${Date.now()}`);
  let h2 = []; try { h2 = await get(`https://raw.githubusercontent.com/${REPO}/data/history2.json?t=${Date.now()}`); } catch (e) { }
  let ha = []; try { ha = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'archive', 'history-do-2026-12-01.json'), 'utf8')); } catch (e) { }
  const ONLY = process.env.ONLY_IV || '';
  const seen = new Set(), all = [];
  for (const p of [...ha, ...h1, ...h2]) { if (ONLY && p.iv !== ONLY) continue; if (p.status === 'open' || !(p.price > 0) || !(p.stop > 0)) continue; const k = p.ex + p.sym + p.iv + p.dir + p.t; if (seen.has(k)) continue; seen.add(k); all.push(p); }
  all.sort((a, b) => a.t - b.t);
  console.log(`Rozliczonych scenariuszy: ${all.length}`);
  const cache = new Map(); const rows = [];
  for (const p of all) {
    const key = p.ex + p.sym;
    if (!cache.has(key)) { try { const k = await X.getKlines(p.ex, p.sym, '1h', 1000); cache.set(key, k.t.map((t, i) => ({ t, o: k.o[i], h: k.h[i], l: k.l[i], c: k.c[i] }))); } catch (e) { cache.set(key, null); } }
    const bars = cache.get(key); if (!bars || !bars.length || bars[0].t > p.t) continue;
    const costR = 0.002 / Math.abs(p.price / p.stop - 1); // 0,2% kosztów w jednostkach R
    rows.push({ p, costR, ex: excursions(bars, p), v: {
      'jak teraz (cel 2R, stop 1R)': sim(bars, p, {}),
      'cel 1R': sim(bars, p, { tgt: 1 }),
      'cel 1,5R': sim(bars, p, { tgt: 1.5 }),
      'cel 3R': sim(bars, p, { tgt: 3 }),
      'stop 1,5× (cel 2R stopu bazowego = 1,33R)': sim(bars, p, { stop: 1.5, tgt: 2 }),
      'stop na wejście po +1R': sim(bars, p, { beAt: 1 }),
      'stop na wejście po +1R, cel 3R': sim(bars, p, { beAt: 1, tgt: 3 }),
      'ciągnięcie zysku (jak boty)': sim(bars, p, { trail: true, tgt: 2, len: 2 }),
      'cięcie po 1/3 czasu bez +0,5R': sim(bars, p, { cutH: HMS[p.iv] / 36e5 / 3, cutMin: 0.5 }),
      'stop 2× (cel bez zmian = 1R)': sim(bars, p, { stop: 2, tgt: 2 }),
      'stop 1,5× + ciągnięcie': sim(bars, p, { stop: 1.5, tgt: 2, trail: true, len: 2 }),
    } });
  }
  console.log(`Z danymi świec: ${rows.length}`);
  const ivs = ['1h', '4h', '4h-LONG', '4h-SHORT', '1d', 'all'];
  const names = Object.keys(rows[0].v);
  for (const iv of ivs) {
    const [ivx, dx] = iv.split('-'); const rs = rows.filter(x => iv === 'all' || (x.p.iv === ivx && (!dx || x.p.dir === dx))); if (!rs.length) continue;
    console.log(`\n===== ${iv === 'all' ? 'WSZYSTKIE' : iv} (n=${rs.length})`);
    const m = rs.map(x => x.ex.mfeBeforeStop).sort((a, b) => a - b);
    const lossM = rs.filter(x => x.v[names[0]] && x.v[names[0]].r < 0).map(x => x.ex.mfeBeforeStop);
    const q = (arr, f) => arr.length ? arr[Math.floor(f * (arr.length - 1))].toFixed(2) : '-';
    console.log(`MFE przed stopem (R): mediana ${q(m, 0.5)} · 75% ${q(m, 0.75)}`);
    console.log(`Przegrane: ${lossM.length} · doszły ≥0,5R ${lossM.filter(x => x >= 0.5).length} · ≥1R ${lossM.filter(x => x >= 1).length} · ≥1,5R ${lossM.filter(x => x >= 1.5).length}`);
    for (const n of names) {
      const v = rs.map(x => ({ r: x.v[n], c: x.costR })).filter(x => x.r);
      const sum = v.reduce((a, x) => a + x.r.r, 0), sumNet = v.reduce((a, x) => a + x.r.r - x.c, 0);
      const win = v.filter(x => x.r.r > 0).length, hit = v.filter(x => x.r.how === 'cel').length;
      const h1 = v.filter((x, i) => i < v.length / 2), h2b = v.filter((x, i) => i >= v.length / 2);
      const avg = a => a.length ? a.reduce((s, x) => s + x.r.r - x.c, 0) / a.length : 0;
      console.log(`${n.padEnd(44)} cel trafiony ${(hit / v.length * 100).toFixed(0).padStart(3)}% · na plus ${(win / v.length * 100).toFixed(0).padStart(3)}% · suma ${sum.toFixed(1).padStart(6)}R · po kosztach ${sumNet.toFixed(1).padStart(6)}R (${(sumNet / v.length).toFixed(2)}R/sc) · połowy ${avg(h1).toFixed(2)} / ${avg(h2b).toFixed(2)}`);
    }
  }
})().catch(e => { console.error(e); process.exit(1); });

// Badanie: (1) momentum między coinami (co tydzień LONG najsilniejsze / SHORT najsłabsze),
// (2) funding jako sygnał (wysoki funding = przeładowane longi → słabszy kolejny tydzień?).
// Uruchamiane w GitHub Actions (workflow „Badanie sygnałów”). Nic nie zmienia w aplikacji ani w botach.
const BIN = 'https://data-api.binance.vision';
const OKX = 'https://www.okx.com';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url, { headers: { 'User-Agent': 'tradingjam-research' } }); if (r.ok) return await r.json(); if (r.status === 429) await sleep(3000); else if (i === tries - 1) throw new Error('HTTP ' + r.status); }
    catch (e) { if (i === tries - 1) throw e; }
    await sleep(800 * (i + 1));
  }
}
const STABLE = /^(USDC|FDUSD|TUSD|BUSD|DAI|USDP|EUR|AEUR|USDE|PYUSD|XUSD|USD1|BFUSD|RLUSD|EURI|PAXG|WBTC|WBETH|BNSOL)$/;
const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(1, a.length - 1)); };
const tstat = a => a.length > 2 ? mean(a) / (sd(a) / Math.sqrt(a.length)) : 0;
const pct = x => (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%';

(async () => {
  const t0 = Date.now();
  const tick = await get(`${BIN}/api/v3/ticker/24hr`);
  const uni = tick.filter(t => t.symbol.endsWith('USDT') && !/(UP|DOWN|BULL|BEAR)USDT$/.test(t.symbol))
    .map(t => ({ sym: t.symbol, base: t.symbol.slice(0, -4), qv: +t.quoteVolume })).filter(t => !STABLE.test(t.base))
    .sort((a, b) => b.qv - a.qv).slice(0, 160);
  console.log(`Uniwersum: ${uni.length} coinów z Binance (największy obrót)`);
  const D = {};
  for (const u of uni) {
    try {
      const k = await get(`${BIN}/api/v3/klines?symbol=${u.sym}&interval=1d&limit=1000`);
      D[u.base] = k.map(r => ({ t: r[0], o: +r[1], c: +r[4], qv: +r[7] }));
    } catch (e) { console.log('pominięto', u.sym, e.message); }
    await sleep(60);
  }
  const bases = Object.keys(D); console.log(`Świece dzienne: ${bases.length} coinów (${((Date.now() - t0) / 60000).toFixed(1)} min)`);
  // indeks: dzień → cena otwarcia / zamknięcia, średni obrót z 7 dni
  const idx = {}; for (const b of bases) { const m = new Map(); D[b].forEach((r, i) => m.set(r.t, i)); idx[b] = m; }
  const btc = D.BTC; const days = btc.map(r => r.t);
  // poniedziałki (00:00 UTC) jako dni przebudowy
  const mondays = days.filter(t => new Date(t).getUTCDay() === 1);
  const COST = 0.002 + 0.002; // prowizje w obie strony + poślizg (ostrożnie)
  const ret = (b, t1, t2) => { const i1 = idx[b].get(t1), i2 = idx[b].get(t2); if (i1 == null || i2 == null) return null; const a = D[b][i1].o, z = D[b][i2].o; return a > 0 && z > 0 ? z / a - 1 : null; };
  const lookRet = (b, t, L) => { const i = idx[b].get(t); if (i == null || i - L < 0) return null; const a = D[b][i - L].o, z = D[b][i].o; return a > 0 ? z / a - 1 : null; };
  const avgQv = (b, t) => { const i = idx[b].get(t); if (i == null || i < 7) return 0; let s = 0; for (let j = i - 7; j < i; j++) s += D[b][j].qv; return s / 7; };
  const btcTrend = t => { const i = idx.BTC.get(t); if (i == null || i < 50) return 0; let s = 0; for (let j = i - 50; j < i; j++) s += D.BTC[j].c; return D.BTC[i - 1].c > s / 50 ? 1 : -1; };

  function xsTest(L, frac, minQv, hold = 7, reversal = false) {
    const rows = [];
    for (let w = 0; w < mondays.length; w++) {
      const t = mondays[w], t2 = t + hold * 864e5; if (!idx.BTC.has(t2)) break;
      const c = [];
      for (const b of bases) { const lr = lookRet(b, t, L), fr = ret(b, t, t2); if (lr === null || fr === null) continue; if (avgQv(b, t) < minQv) continue; c.push({ b, lr, fr }); }
      if (c.length < 20) continue;
      c.sort((x, y) => y.lr - x.lr); const n = Math.max(3, Math.floor(c.length * frac));
      let top = c.slice(0, n), bot = c.slice(-n); if (reversal) [top, bot] = [bot, top];
      const mkt = mean(c.map(x => x.fr)), lg = mean(top.map(x => x.fr)) - COST, sh = -mean(bot.map(x => x.fr)) - COST;
      rows.push({ t, n: c.length, lg, sh, ls: (lg + sh) / 2, mkt, lgx: lg - mkt, btc: btcTrend(t) });
    }
    return rows;
  }
  const summ = (rows, f) => { const r = rows.map(f); return `${String(r.length).padStart(3)} tyg. · śr. ${pct(mean(r))}/tydz. · t=${tstat(r).toFixed(2)} · tygodni na plus ${(r.filter(x => x > 0).length / (r.length || 1) * 100).toFixed(0)}%`; };
  console.log(`\nOkres: ${new Date(mondays[0]).toISOString().slice(0, 10)} – ${new Date(mondays[mondays.length - 1]).toISOString().slice(0, 10)} · koszty ${(COST * 100).toFixed(1)}% na pozycję (prowizje + poślizg)`);
  console.log('\n=== MOMENTUM MIĘDZY COINAMI (co poniedziałek: LONG najsilniejsze, SHORT najsłabsze, trzymane 7 dni) ===');
  for (const [L, frac, mq, rev] of [[7, 0.2, 2e6, false], [14, 0.2, 2e6, false], [28, 0.2, 2e6, false], [28, 0.1, 2e6, false], [28, 0.2, 10e6, false], [56, 0.2, 2e6, false], [7, 0.2, 2e6, true]]) {
    const R = xsTest(L, frac, mq, 7, rev), h = Math.floor(R.length / 2), A = R.slice(0, h), B = R.slice(h);
    const nm = `${rev ? 'ODWRÓCENIE' : 'momentum'} ${L} dni · ${frac * 100}% góra/dół · obrót ≥ ${mq / 1e6} mln $`;
    console.log(`\nXS ${nm}`);
    for (const [lab, f] of [['LONG+SHORT razem', x => x.ls], ['tylko LONG najsilniejsze', x => x.lg], ['tylko SHORT najsłabsze', x => x.sh], ['LONG ponad rynek', x => x.lgx]]) {
      console.log(`XS   ${lab.padEnd(26)} cały: ${summ(R, f)} | 1. poł.: ${summ(A, f)} | 2. poł.: ${summ(B, f)}`);
    }
    console.log(`XS   z filtrem BTC (LONG gdy BTC nad SMA50, SHORT gdy pod) cały: ${summ(R, x => x.btc > 0 ? x.lg : x.sh)} | 1. poł.: ${summ(A, x => x.btc > 0 ? x.lg : x.sh)} | 2. poł.: ${summ(B, x => x.btc > 0 ? x.lg : x.sh)}`);
  }
  console.log('\nXS dla porównania: cały rynek (równa waga, bez kosztów) ' + summ(xsTest(28, 0.2, 2e6), x => x.mkt));

  // ===== FUNDING (OKX – historia ok. 3 miesięcy, co 8 godz.) =====
  console.log('\n=== FUNDING (OKX, ok. 3 miesiące historii) – czy wysoki funding zapowiada słabszy kolejny tydzień? ===');
  const F = {};
  for (const b of bases.slice(0, 120)) {
    const inst = `${b}-USDT-SWAP`; let all = [], after = '';
    try {
      for (let p = 0; p < 4; p++) {
        const j = await get(`${OKX}/api/v5/public/funding-rate-history?instId=${inst}&limit=100${after ? '&after=' + after : ''}`);
        const d = (j && j.data) || []; if (!d.length) break; all = all.concat(d.map(x => ({ t: +x.fundingTime, r: +x.realizedRate || +x.fundingRate })));
        after = d[d.length - 1].fundingTime; await sleep(120);
      }
    } catch (e) { /* brak kontraktu na OKX */ }
    if (all.length > 30) F[b] = all.sort((x, y) => x.t - y.t);
  }
  const fb = Object.keys(F); console.log(`Funding z OKX: ${fb.length} coinów`);
  if (fb.length >= 20) {
    const rows = []; // tydzień: śr. funding z ostatnich 7 dni vs zwrot w kolejnym tygodniu
    for (const t of mondays) {
      const t2 = t + 7 * 864e5; if (!idx.BTC.has(t2)) break;
      const c = [];
      for (const b of fb) { const fr = F[b].filter(x => x.t < t && x.t >= t - 7 * 864e5); if (fr.length < 10) continue; const r = ret(b, t, t2); if (r === null) continue; c.push({ b, f: mean(fr.map(x => x.r)), r }); }
      if (c.length < 20) continue;
      c.sort((x, y) => y.f - x.f); const n = Math.floor(c.length / 5);
      const hi = mean(c.slice(0, n).map(x => x.r)), lo = mean(c.slice(-n).map(x => x.r)), all = mean(c.map(x => x.r));
      rows.push({ t, hi, lo, all, spread: lo - hi, fHi: mean(c.slice(0, n).map(x => x.f)), fLo: mean(c.slice(-n).map(x => x.f)) });
    }
    console.log(`FUND tygodni: ${rows.length}`);
    for (const r of rows) console.log(`FUND ${new Date(r.t).toISOString().slice(0, 10)} · najwyższy funding ${(r.fHi * 100).toFixed(3)}% → tydzień ${pct(r.hi)} · najniższy ${(r.fLo * 100).toFixed(3)}% → ${pct(r.lo)} · rynek ${pct(r.all)}`);
    console.log(`FUND SHORT najwyższy funding (ponad rynek): ${summ(rows, x => x.all - x.hi)}`);
    console.log(`FUND LONG najniższy funding (ponad rynek):  ${summ(rows, x => x.lo - x.all)}`);
    console.log(`FUND LONG najniższy + SHORT najwyższy:      ${summ(rows, x => (x.lo - x.hi) / 2 - COST)} (po kosztach)`);
  }
  console.log(`\nGotowe w ${((Date.now() - t0) / 60000).toFixed(1)} min`);
})().catch(e => { console.error('Błąd:', e); process.exit(1); });

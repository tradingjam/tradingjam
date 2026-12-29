// Skaner rynku – uruchamiany co godzinę przez GitHub Actions (albo ręcznie: node scanner/scanner.js)
// Wynik: out/results.json, który aplikacja pobiera przy starcie.

const fs = require('fs');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const path = require('path');
const E = require('../app/engine.js');
const X = require('../app/exchanges.js');

const CONF = {
  BINANCE_TOP: +(process.env.BINANCE_TOP || 200),  // ile najpłynniejszych coinów z Binance
  BINGX_TOP: +(process.env.BINGX_TOP || 200),      // ile coinów z BingX, których NIE MA na Binance (lowcapy)
  OKX_TOP: +(process.env.OKX_TOP || 50),           // ile coinów z OKX, których nie ma na Binance ani BingX
  MIN_QV_OKX: 3e5,
  MIN_QV_BINANCE: 1e6,                             // min. wolumen 24h w USDT
  MIN_QV_BINGX: 3e5,
  VENUE_TOP: +(process.env.VENUE_TOP || 80),       // ile dodatkowych coinów z OKX Europe/Kraken (poniżej zwykłego progu)
  MIN_QV_VENUE: 2e5,
  THREADS: Math.max(1, Math.min(+(process.env.THREADS || 4), os.cpus().length)), // równoległe wątki (obliczenia)
  CONCURRENCY: 2,                                  // równoległe coiny w jednym wątku
  TIME_LIMIT_MIN: +(process.env.TIME_LIMIT_MIN || 50), // zapas przed limitem joba
  OUT: process.env.OUT || path.join(__dirname, '..', 'out', 'results.json'),
  HISTORY_IN: process.env.HISTORY_IN || null,     // lokalny plik historii (testy); domyślnie pobierana z gałęzi data
  HISTORY_MAX_CLOSED: 3000,
};

// Kategorie z CoinGecko (darmowe API). Kolejność = priorytet przy konflikcie.
const CG_CATS = [
  ['stock', ['tokenized-stock'], 1],
  ['meme', ['meme-token'], 4],
  ['ai', ['artificial-intelligence', 'ai-agents'], 3],
  ['gaming', ['gaming'], 2],
  ['rwa', ['real-world-assets-rwa'], 2],
  ['depin', ['depin'], 2],
  ['l2', ['layer-2'], 1],
  ['l1', ['layer-1'], 1],
  ['exchange', ['exchange-based-tokens'], 1],
  ['defi', ['decentralized-finance-defi'], 3],
];
async function coingeckoCats(errors) {
  const map = {}; let ok = 0;
  if (process.env.NO_COINGECKO) return map;
  for (const [key, ids, pages] of CG_CATS) for (const id of ids) for (let pg = 1; pg <= pages; pg++) {
    const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=${id}&per_page=250&page=${pg}`;
    let rows = null;
    for (let t = 0; t < 3; t++) {
      try {
        const r = await fetch(url, { headers: { accept: 'application/json' } });
        if (r.status === 429) { await X.sleep(30000); continue; }
        if (r.ok) rows = await r.json();
        break;
      } catch (e) { await X.sleep(5000); }
    }
    await X.sleep(7000); // limit darmowego API
    if (!Array.isArray(rows)) break;
    ok++;
    for (const c of rows) { const sym = String(c.symbol || '').toUpperCase(); if (sym && !map[sym]) map[sym] = key; }
    if (rows.length < 250) break;
  }
  console.log(`CoinGecko: ${ok} zapytań OK, ${Object.keys(map).length} symboli z kategorią`);
  if (!ok) errors.push('CoinGecko: brak danych o kategoriach (użyto listy wbudowanej)');
  return map;
}

async function main() {
  const t0 = Date.now(); const errors = [];
  let bn = [], bx = [];
  try { bn = await X.binanceTickers(); } catch (e) { errors.push('Binance tickery: ' + e.message); }
  try { bx = await X.bingxTickers(); } catch (e) { errors.push('BingX tickery: ' + e.message); }
  let ok = [];
  try { ok = await X.okxTickers(); console.log(`OKX: ${ok.length} par USDT`); } catch (e) { errors.push('OKX tickery: ' + e.message); }

  const cg = await coingeckoCats(errors);
  let funding = {};
  try { funding = await X.bingxFunding(); console.log(`Funding BingX: ${Object.keys(funding).length} kontraktów`); } catch (e) { errors.push('Funding BingX: ' + e.message); }
  const onBingxAll = new Set(bx.map(t => E.cleanBase(t.base)));
  const notStock = t => E.catOf(t.base, cg) !== 'stock' && !X.stockLike(t.base, E.catOf(t.base, cg), onBingxAll.has(E.cleanBase(t.base)));
  bn = bn.filter(notStock); bx = bx.filter(notStock); ok = ok.filter(notStock);

  const binance = bn.filter(t => t.qv >= CONF.MIN_QV_BINANCE).sort((a, b) => b.qv - a.qv).slice(0, CONF.BINANCE_TOP);
  const onBinance = new Set(bn.map(t => E.cleanBase(t.base)));
  const onBingx = new Set(bx.map(t => E.cleanBase(t.base)));
  const bingx = bx.filter(t => t.qv >= CONF.MIN_QV_BINGX && !onBinance.has(E.cleanBase(t.base))).sort((a, b) => b.qv - a.qv).slice(0, CONF.BINGX_TOP);
  const onOkx = new Set(ok.map(t => E.cleanBase(t.base)));
  // Kraken Futures (kontrakty PF_…USD): tylko oznaczenie „dostępne też na Krakenie” – statystyka liczona z Binance/BingX/OKX (10.12.2026)
  let onKraken = new Set();
  try { const r = await fetch('https://futures.kraken.com/derivatives/api/v3/tickers'); const j = await r.json();
    onKraken = new Set((j.tickers || []).filter(t => /^PF_[A-Z0-9]+USD$/.test(t.symbol) && !t.suspended && t.last > 0).map(t => E.cleanBase(t.symbol.replace(/^PF_/, '').replace(/USD$/, '').replace(/^XBT$/, 'BTC'))));
    console.log(`Kraken Futures: ${onKraken.size} kontraktów`); } catch (e) { errors.push('Kraken lista: ' + e.message); }
  const okx = ok.filter(t => t.qv >= CONF.MIN_QV_OKX && !onBinance.has(E.cleanBase(t.base)) && !onBingx.has(E.cleanBase(t.base))).sort((a, b) => b.qv - a.qv).slice(0, CONF.OKX_TOP);
  // Coiny z OKX Europe i Krakena (dla botów O i K): dokładane z niższym progiem wolumenu, jeśli nie weszły wyżej (2.12.2026)
  let venueCoins = [];
  try {
    const vl = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'venue-lists.json'), 'utf8'));
    const want = new Set([...(vl.okx || []), ...(vl.kraken || [])].map(b => E.cleanBase(b)));
    const have = new Set([...binance, ...bingx, ...okx].map(t => E.cleanBase(t.base)));
    const seen = new Set();
    for (const t of [...bn, ...bx].sort((a, b) => b.qv - a.qv)) { const b = E.cleanBase(t.base);
      if (!want.has(b) || have.has(b) || seen.has(b) || !(t.qv >= CONF.MIN_QV_VENUE)) continue; seen.add(b); venueCoins.push(t); }
    venueCoins = venueCoins.slice(0, CONF.VENUE_TOP);
  } catch (e) { errors.push('Listy OKX/Kraken: ' + e.message); }
  // Na zmianę Binance/BingX – przy limicie czasu odpadają najmniej płynne z obu list, a nie cały BingX
  const universe = [];
  for (let i = 0; i < Math.max(binance.length, bingx.length, okx.length, venueCoins.length); i++) { if (binance[i]) universe.push(binance[i]); if (bingx[i]) universe.push(bingx[i]); if (okx[i]) universe.push(okx[i]); if (venueCoins[i]) universe.push(venueCoins[i]); }
  console.log(`Do analizy: ${binance.length} z Binance + ${bingx.length} z BingX + ${okx.length} z OKX + ${venueCoins.length} dodatkowo z list OKX Europe/Kraken`);

  // Kontekst rynku: świece BTC (1h i 4h) – dodatkowe cechy modeli 24 godz. i 3 dni
  const btcK = {};
  for (const iv of ['1h', '4h', '1d']) { try { btcK[iv] = await X.binanceKlines('BTCUSDT', iv, E.HISTORY); } catch (e) { errors.push('BTC ' + iv + ': ' + e.message); } }

  // ---------- Historia wyników: wczytanie poprzedniej ----------
  let history = [];
  try {
    if (CONF.HISTORY_IN) history = fs.existsSync(CONF.HISTORY_IN) ? JSON.parse(fs.readFileSync(CONF.HISTORY_IN, 'utf8')) : [];
    else if (process.env.GITHUB_REPOSITORY) {
      const r = await fetch(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/data/history.json?t=${Date.now()}`);
      if (r.ok) history = await r.json();
    }
    if (!Array.isArray(history)) history = [];
    // Reset historii 1.12.2026 (prośba Pawła, start 3 botów): starsze scenariusze są w archive/history-do-2026-12-01.json
    history = history.filter(p => p.t >= Date.UTC(2026, 11, 1, 17, 15));
  } catch (e) { errors.push('Historia: ' + e.message); history = []; }
  // Historia v2: scenariusze z TOP 10 aplikacji wg reguł v2 (od 9.12.2026). Boty dalej czytają tylko history.json (reguły v1).
  let history2 = [];
  try {
    const H2 = CONF.HISTORY_IN ? CONF.HISTORY_IN.replace(/history(\.json)?$/, 'history2.json') : null;
    if (H2) history2 = fs.existsSync(H2) ? JSON.parse(fs.readFileSync(H2, 'utf8')) : [];
    else if (process.env.GITHUB_REPOSITORY) {
      const r = await fetch(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/data/history2.json?t=${Date.now()}`);
      if (r.ok) history2 = await r.json();
    }
    if (!Array.isArray(history2)) history2 = [];
  } catch (e) { errors.push('Historia v2: ' + e.message); history2 = []; }
  // Historia w cieniu (12.12.2026, audyt): reguły v2, ale kierunek wybierany wg przewagi nad normą. Tylko pomiar do decyzji 28.12.
  let history2s = [];
  try {
    const H3 = CONF.HISTORY_IN ? CONF.HISTORY_IN.replace(/history(\.json)?$/, 'history2s.json') : null;
    if (H3) history2s = fs.existsSync(H3) ? JSON.parse(fs.readFileSync(H3, 'utf8')) : [];
    else if (process.env.GITHUB_REPOSITORY) {
      const r = await fetch(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/data/history2s.json?t=${Date.now()}`);
      if (r.ok) history2s = await r.json();
    }
    if (!Array.isArray(history2s)) history2s = [];
  } catch (e) { errors.push('Historia w cieniu: ' + e.message); history2s = []; }
  let history3d = [];
  try {
    const H3 = CONF.HISTORY_IN ? CONF.HISTORY_IN.replace(/history(\.json)?$/, 'history3d.json') : null;
    if (H3) history3d = fs.existsSync(H3) ? JSON.parse(fs.readFileSync(H3, 'utf8')) : [];
    else if (process.env.GITHUB_REPOSITORY) {
      const r = await fetch(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/data/history3d.json?t=${Date.now()}`);
      if (r.ok) history3d = await r.json();
    }
    if (!Array.isArray(history3d)) history3d = [];
  } catch (e) { errors.push('Historia 3 dni (test): ' + e.message); history3d = []; }
  // świece potrzebne też do wersji „z ciągnięciem zysku” (rt), dopóki nie jest policzona
  const needWhy = p => (p.status === 'loss' || (p.status === 'expired' && !(p.r > 0))) && p.why === undefined && !p.noData;
  const needPath = p => p.status === 'open' || (p.rt === undefined && !p.noData) || needWhy(p) || (p.rtHow === 'time' && p.rtx === undefined);
  const pathKeys = new Set([...history, ...history2, ...history2s, ...history3d].filter(needPath).map(p => p.ex + p.sym));
  const paths = new Map();
  console.log(`Historia: ${history.length} wpisów, otwartych ${pathKeys.size} coinów`);

  // Wątki: każdy liczy swoją część listy (obliczenia modelu są ciężkie, więc dzielimy je na rdzenie)
  const coins = []; let done = 0, timedOut = false;
  const shards = Array.from({ length: CONF.THREADS }, () => []);
  universe.forEach((t, i) => shards[i % CONF.THREADS].push(t));
  await Promise.all(shards.map(list => new Promise(resolve => {
    const w = new Worker(__filename, { workerData: { btcK, pathKeys: [...pathKeys], list, cg, funding, onBinance: [...onBinance], onBingx: [...onBingx], onOkx: [...onOkx], onKraken: [...onKraken], t0, limit: CONF.TIME_LIMIT_MIN, conc: CONF.CONCURRENCY } });
    w.on('message', m => {
      if (m.coin) { if (m.coin._path) { paths.set(m.coin.ex + m.coin.sym, m.coin._path); delete m.coin._path; } coins.push(m.coin); }
      if (m.error) errors.push(m.error);
      if (m.timedOut) timedOut = true;
      if (m.tick) { done++; if (done % 25 === 0) console.log(`  ${done}/${universe.length} (${((Date.now() - t0) / 60000).toFixed(1)} min)`); }
    });
    w.on('error', e => { errors.push('Wątek: ' + e.message); resolve(); });
    w.on('exit', resolve);
  })));
  if (timedOut) errors.push(`Limit czasu – przeanalizowano ${done}/${universe.length}`);

  // ---------- Historia wyników: rozliczenie otwartych i dopisanie nowych ----------
  const now = Date.now();
  for (const key of pathKeys) {
    if (paths.has(key)) continue; // coin wypadł z listy – pobieramy świece osobno
    const pk = [...history, ...history2, ...history2s, ...history3d].find(p => needPath(p) && p.ex + p.sym === key);
    try { const k = await X.getKlines(pk.ex, pk.sym, '1h', 800); paths.set(key, { t: k.t, h: k.h, l: k.l, c: k.c, ...(k.v ? { v: k.v } : {}) }); } catch (e) { }
  }
  const settle = h => h.map(p => (p.status === 'open' ? E.resolvePick(p, paths.get(p.ex + p.sym), now) : p))
    .map(p => (p.rt === undefined ? E.resolveTrail(p, paths.get(p.ex + p.sym), now) : p))
    .map(p => (p.rtHow === 'time' && p.rtx === undefined ? E.resolveHold(p, paths.get(p.ex + p.sym), now) : p))
    // Zbyt stare otwarte (brak danych > 3 dni po końcu) – zamykamy bez wyniku
    .map(p => (p.status === 'open' && now > p.end + 3 * 864e5 ? { ...p, status: 'expired', closedAt: p.end, r: 0, noData: true } : p));
  // 15.12.2026 (decyzja Pawła): w aplikacji jedne zasady – te, które najlepiej wypadły na żywo (reguły sprzed 9.12).
  // Jednorazowo: history2.json startuje od kopii history.json (wyniki od 1.12), dalej skaner dopisuje te same scenariusze,
  // tylko 24 godz. ze stopem 1,5×. Wpisy oznaczone rs: 1. Poprzednia history2 (reguły z 9.12) zostaje w historii gita.
  if (!history2.some(p => p.rs === 1)) { console.log('history2: start jednych zasad (kopia history.json)'); history2 = history.map(p => ({ ...p, rs: 1 })); }
  history = settle(history); history2 = settle(history2); history2s = settle(history2s); history3d = settle(history3d);
  // 29.12.2026: ostatnia cena przy scenariuszach w grze – aplikacja pokazuje wynik na żywo także dla coinów, które wypadły ze skanu
  const withLast = h => h.map(p => { if (!(p.status === 'open' || p.rt === undefined)) return p; const pa = paths.get(p.ex + p.sym); const c = pa && pa.c && pa.c[pa.c.length - 1]; return c > 0 ? { ...p, last: c, lastAt: now } : p; });
  history2 = withLast(history2);
  // analiza przegranych: co prawdopodobnie nie wyszło (raz, po rozliczeniu)
  const addWhy = h => h.map(p => { if (!needWhy(p)) return p; const k = paths.get(p.ex + p.sym); if (!k) return p; try { const w = E.lossWhy(p, k, btcK['1h']); return w ? { ...p, why: w } : p; } catch (e) { return p; } });
  history = addWhy(history); history2 = addWhy(history2); history2s = addWhy(history2s); history3d = addWhy(history3d);
  const btcCoin = coins.find(c => c.ex === 'binance' && c.base === 'BTC');
  const addPicks = (history, opts) => { let added = 0;
  for (const iv of opts.ivs || ['1h', '4h', '7dd', '1d']) {
    const btcA = btcCoin && btcCoin.res[iv] && !btcCoin.res[iv].error ? btcCoin.res[iv] : null;
    for (const r of E.rankTop(coins, iv, 'all', 10, 'big', opts)) {
      if (r.tier !== 0) continue; // tylko wiarygodne i powyżej progu
      // test 3 dni (15.12.2026): odrzuć scenariusze wyraźnie pod prąd BTC (jak filtr BTA w backteście)
      if (opts.btcOnly) { const bt = btcA && btcA.raw ? btcA.raw.trend : null; if (bt !== null && (r.d.dir === 'LONG' ? bt < -0.5 : bt > 0.5)) continue; }
      // ten sam coin + kierunek + horyzont tylko raz w oknie horyzontu (także po wybiciu stopu)
      if (history.some(p => p.ex === r.coin.ex && p.sym === r.coin.sym && p.iv === iv && p.dir === r.d.dir && (p.status === 'open' || p.t > now - E.HORIZON_MS[iv]))) continue;
      // 16.12.2026: w aplikacji jeden scenariusz na coin i horyzont naraz – bez LONG i SHORT na tym samym coinie jednocześnie
      if (opts.oneDir && history.some(p => p.ex === r.coin.ex && p.sym === r.coin.sym && p.iv === iv && p.status === 'open')) continue;
      history.push({
        id: `${now}-${iv}-${r.coin.ex}-${r.coin.sym}-${r.d.dir}`, t: now, end: now + E.HORIZON_MS[iv], iv, mode: 'big',
        ex: r.coin.ex, sym: r.coin.sym, base: r.coin.base, dir: r.d.dir, p: +r.d.p.toFixed(3), hist: r.d.hist !== null ? +r.d.hist.toFixed(3) : null,
        // metoda 2: cena wejścia = cena z tickera w chwili zapisu, cel i stop w tej samej odległości procentowej co w scenariuszu
        ...(() => { const sp = r.coin.res[iv].price, lp = r.coin.price > 0 ? r.coin.price : sp, f = lp / sp; const sx = opts.stopXIv ? opts.stopXIv[iv] : opts.stopX; const stop = sx ? lp + (r.d.stop * f - lp) * sx : r.d.stop * f; return { price: lp, target: r.d.target * f, stop, signalPrice: sp, ...(opts.stopX ? { stopX: opts.stopX } : {}) }; })(),
        status: 'open', method: 2, ...(opts.tag ? { rs: opts.tag } : {}),
        // zbieranie danych do przyszłego testu: funding w chwili zapisu (BingX, jeśli dostępny)
        ...(r.coin.funding !== undefined ? { funding: r.coin.funding } : {}), qv: r.coin.qv,
        // do późniejszej analizy, co działa najlepiej
        lift: +r.lift.toFixed(3), skill: r.d.skill !== null ? +r.d.skill.toFixed(4) : null, qv: Math.round(r.coin.qv || 0),
        cat: r.coin.cat || null, btcTrend: btcA && btcA.raw ? +btcA.raw.trend.toFixed(2) : null,
      });
      added++;
    }
  }
  return added; };
  const prune = h => { const o = h.filter(p => p.status === 'open'), c = h.filter(p => p.status !== 'open').sort((a, b) => b.closedAt - a.closedAt).slice(0, CONF.HISTORY_MAX_CLOSED); return [...o, ...c]; };
  const added = addPicks(history, {}), added2 = addPicks(history2, { tag: 1, oneDir: true, edge: true, stopXIv: { '1h': 1.5 } }) /* 15.12.2026: jedne zasady (sprzed 9.12), 24 godz. w aplikacji ze stopem 1,5× */, added2s = addPicks(history2s, { rules: 2, dirBy: 'lift' });
  // test 3 dni: tylko z prądem BTC, stop 1,5× (cel bez zmian), rozliczane też z ciągnięciem zysku – nikt tego nie gra
  const added3d = addPicks(history3d, { ivs: ['4h'], btcOnly: true, stopX: 1.5 });
  history = prune(history); history2 = prune(history2); history2s = prune(history2s); history3d = prune(history3d);
  console.log(`Historia: +${added} nowych, otwartych ${history.filter(p => p.status === 'open').length}, zamkniętych ${history.filter(p => p.status !== 'open').length}`);
  console.log(`Historia v2 (reguły aplikacji): +${added2} nowych, razem ${history2.length}`);
  console.log(`Historia w cieniu (kierunek wg przewagi): +${added2s} nowych, razem ${history2s.length}`);
  console.log(`Test 3 dni (z BTC, stop 1,5×): +${added3d} nowych, razem ${history3d.length}`);

  // ---------- 18.12.2026: scenariusze „Trend” (wybicie kanału 20 dni, świece dzienne) – plik historyT.json ----------
  // Rozliczenie otwartych co skan (stop sprawdzany na bieżącej świecy dziennej), nowe wybicia raz dziennie po zamknięciu dnia UTC.
  let tr = { day: 0, btc: null, items: [] };
  try {
    const HT = CONF.HISTORY_IN ? CONF.HISTORY_IN.replace(/history(\.json)?$/, 'historyT.json') : null;
    if (HT) { if (fs.existsSync(HT)) tr = JSON.parse(fs.readFileSync(HT, 'utf8')); }
    else if (process.env.GITHUB_REPOSITORY) { const r = await fetch(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/data/historyT.json?t=${Date.now()}`); if (r.ok) tr = await r.json(); }
    if (!tr || !Array.isArray(tr.items)) tr = { day: 0, btc: null, items: [] };
  } catch (e) { errors.push('Trend – historia: ' + e.message); tr = { day: 0, btc: null, items: [] }; }
  try {
    const D = 864e5, day = Math.floor(now / D) * D; // początek dnia UTC = koniec ostatniej zamkniętej świecy dziennej
    const pool = async (arr, fn, n = 8) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < arr.length) { const x = arr[i++]; try { await fn(x); } catch (e) { } } })); };
    // 1) rozliczenie otwartych
    const openT = tr.items.filter(p => p.status === 'open');
    await pool(openT, async p => { const k = await X.getKlines(p.ex, p.sym, '1d', 60); const q = E.donchSettle(p, k, now); Object.assign(p, q); });
    // 2) nowe wybicia – raz dziennie
    if (tr.day !== day && btcK['1d']) {
      const reg = E.btcRegime(btcK['1d'], now); tr.btc = { up: reg.up, er: reg.er, at: now };
      const cand = coins.filter(c => c.qv >= 2e6 && c.price > 0 && !tr.items.some(p => p.status === 'open' && p.ex === c.ex && p.sym === c.sym));
      let nNew = 0;
      await pool(cand, async c => {
        const k = await X.getKlines(c.ex, c.sym, '1d', 60); if (!k || !k.t) return;
        let i = k.t.length - 1; while (i >= 0 && k.t[i] + D > now) i--;
        if (i < 0 || k.t[i] + D !== day) return;
        const s = E.donchAt(k, i); if (!s || !(s.up || s.dn) || !(s.atr > 0)) return;
        if (Math.abs(c.price - s.c) > 0.5 * s.atr) return; // cena już uciekła od wybicia
        const dir = s.up ? 'LONG' : 'SHORT', okB = reg.up === null || (dir === 'LONG' ? reg.up : !reg.up), okM = reg.er === null || reg.er >= 0.15;
        const rule = okB && okM ? 'A5' : 'A1', unit = 2 * s.atr * (c.price / s.c);
        if (!(unit > 0) || unit / c.price > 0.5) return;
        const stop0 = dir === 'LONG' ? c.price - unit : c.price + unit;
        tr.items.push({ id: `${now}-T-${c.ex}-${c.sym}-${dir}`, t: now, day: k.t[i], ex: c.ex, sym: c.sym, base: c.base, dir, rule, price: c.price, lvl: +(s.up ? s.hi : s.lo).toPrecision(6), atr: s.atr * (c.price / s.c),
          stop0, stop: stop0, best: c.price, status: 'open', kr: (c.exs || []).includes('kraken'), qv: Math.round(c.qv || 0), cur: -+(2 * E.T_COST * c.price / unit).toFixed(2) });
        nNew++;
      }, 10);
      tr.day = day;
      console.log(`Trend: przegląd dnia – ${nNew} nowych wybić (BTC ${reg.up === null ? '?' : reg.up ? 'nad' : 'pod'} SMA100, rynek ${reg.er === null ? '?' : reg.er >= 0.15 ? 'w ruchu' : 'boczny'})`);
    }
    // limit rozmiaru: wszystkie otwarte + 400 ostatnich zamkniętych
    const o = tr.items.filter(p => p.status === 'open'), c2 = tr.items.filter(p => p.status !== 'open').sort((a, b) => b.closedAt - a.closedAt).slice(0, 400);
    tr.items = [...o, ...c2];
    console.log(`Trend: otwartych ${o.length}, zamkniętych ${c2.length}`);
  } catch (e) { errors.push('Trend: ' + e.message); }

  // ---------- 28.12.2026: codzienny zapis listy coinów (do uczciwych testów w przyszłości – także coiny, które potem znikną) ----------
  let uni = { days: [] };
  try {
    if (process.env.GITHUB_REPOSITORY) { const r = await fetch(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/data/universe.json?t=${Date.now()}`); if (r.ok) uni = await r.json(); }
    if (!uni || !Array.isArray(uni.days)) uni = { days: [] };
    const dToday = new Date(now).toISOString().slice(0, 10);
    if (!uni.days.some(d => d.d === dToday)) uni.days.push({ d: dToday, c: coins.map(c => [c.ex, c.sym, c.base, +((c.qv || 0) / 1e6).toFixed(1), c.price]) });
  } catch (e) { errors.push('Lista coinów: ' + e.message); }

  const out = {
    version: 1,
    generatedAt: new Date().toISOString(),
    durationMin: +((Date.now() - t0) / 60000).toFixed(1),
    counts: { binance: coins.filter(c => c.ex === 'binance').length, bingx: coins.filter(c => c.ex === 'bingx').length, okx: coins.filter(c => c.ex === 'okx').length },
    errors: errors.slice(0, 50),
    coins,
  };
  fs.mkdirSync(path.dirname(CONF.OUT), { recursive: true });
  fs.writeFileSync(CONF.OUT, JSON.stringify(out));
  fs.writeFileSync(path.join(path.dirname(CONF.OUT), 'history.json'), JSON.stringify(history));
  fs.writeFileSync(path.join(path.dirname(CONF.OUT), 'history2.json'), JSON.stringify(history2));
  fs.writeFileSync(path.join(path.dirname(CONF.OUT), 'history2s.json'), JSON.stringify(history2s));
  fs.writeFileSync(path.join(path.dirname(CONF.OUT), 'history3d.json'), JSON.stringify(history3d));
  fs.writeFileSync(path.join(path.dirname(CONF.OUT), 'historyT.json'), JSON.stringify(tr));
  if (uni.days.length) fs.writeFileSync(path.join(path.dirname(CONF.OUT), 'universe.json'), JSON.stringify(uni));
  // Historia fundingu BingX (od 10.12.2026, do przyszłego badania): migawka co 8 godz. (0, 8, 16 UTC), stawki ×1e6 jako liczby całkowite, maks. 2 lata
  try {
    let fh = [];
    const FH_IN = CONF.HISTORY_IN ? CONF.HISTORY_IN.replace(/history(\.json)?$/, 'funding-history.json') : null;
    if (FH_IN) { if (fs.existsSync(FH_IN)) fh = JSON.parse(fs.readFileSync(FH_IN, 'utf8')); }
    else if (process.env.GITHUB_REPOSITORY) { const r = await fetch(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/data/funding-history.json?t=${Date.now()}`); if (r.ok) fh = await r.json(); }
    if (!Array.isArray(fh)) fh = [];
    const slot = Math.floor(now / (8 * 36e5)) * 8 * 36e5;
    if (Object.keys(funding).length && !fh.some(x => x.t === slot)) {
      const f = {}; for (const [k, v] of Object.entries(funding)) if (isFinite(v)) f[k] = Math.round(v * 1e6);
      fh.push({ t: slot, f }); fh = fh.filter(x => x.t > now - 730 * 864e5).sort((a, b) => a.t - b.t);
      console.log(`Funding: zapisano migawkę ${new Date(slot).toISOString().slice(0, 13)}h · razem ${fh.length}`);
    }
    fs.writeFileSync(path.join(path.dirname(CONF.OUT), 'funding-history.json'), JSON.stringify(fh));
  } catch (e) { errors.push('Historia fundingu: ' + e.message); }
  console.log(`Zapisano ${coins.length} coinów → ${CONF.OUT} (${(fs.statSync(CONF.OUT).size / 1024).toFixed(0)} KB, ${out.durationMin} min)`);
  if (errors.length) console.log('Ostrzeżenia:\n  ' + errors.slice(0, 10).join('\n  '));
  const catCount = {}; for (const c of coins) catCount[c.cat] = (catCount[c.cat] || 0) + 1;
  console.log('Kategorie:', JSON.stringify(catCount));
  for (const iv of ['1h', '4h', '1d']) {
    console.log(`TOP 5 ${iv}: ` + E.rankTop(coins, iv, 'all', 5, 'big').map(r => `${r.coin.base} ${r.d.dir} ${(r.d.p * 100).toFixed(0)}%${r.d.weak ? '(brak przewagi)' : ''}`).join(', '));
  }
  if (!coins.length) process.exit(1); // nie nadpisuj danych pustym wynikiem
}

// Kod wątku roboczego
async function workerMain() {
  const { list, cg, funding, t0, limit, conc } = workerData;
  const pathKeys = new Set(workerData.pathKeys || []);
  const ctx = workerData.btcK && workerData.btcK['1h'] && workerData.btcK['4h'] ? { '1h': E.btcContext(workerData.btcK['1h']), '4h': E.btcContext(workerData.btcK['4h']), '1d': workerData.btcK['1d'] ? E.btcContext(workerData.btcK['1d']) : null, '1dK': workerData.btcK['1d'] || null } : null;
  const onBinance = new Set(workerData.onBinance), onBingx = new Set(workerData.onBingx), onOkx = new Set(workerData.onOkx || []), onKraken = new Set(workerData.onKraken || []);
  let next = 0;
  async function loop() {
    while (next < list.length) {
      if ((Date.now() - t0) / 60000 > limit) { parentPort.postMessage({ timedOut: true }); return; }
      const t = list[next++];
      try {
        const c = await X.analyzeCoin(E, t, null, { path: pathKeys.has(t.ex + t.sym), ctx });
        c.cat = E.catOf(t.base, cg);
        { const f = funding[t.base] !== undefined ? funding[t.base] : funding[E.cleanBase(t.base)]; if (f !== undefined) c.funding = +f.toPrecision(4); }
        c.exs = [t.ex, onBinance.has(E.cleanBase(t.base)) && 'binance', onBingx.has(E.cleanBase(t.base)) && 'bingx', onOkx.has(E.cleanBase(t.base)) && 'okx', onKraken.has(E.cleanBase(t.base)) && 'kraken'].filter((x, i, arr) => x && arr.indexOf(x) === i);
        if (Object.values(c.res).some(a => !a.error)) parentPort.postMessage({ coin: c });
      } catch (e) { parentPort.postMessage({ error: `${t.ex} ${t.sym}: ${e.message}` }); }
      parentPort.postMessage({ tick: true });
    }
  }
  await Promise.all(Array.from({ length: conc }, loop));
}

if (isMainThread) main().catch(e => { console.error(e); process.exit(1); });
else workerMain().catch(e => { parentPort.postMessage({ error: 'Wątek: ' + e.message }); });

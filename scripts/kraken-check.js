// Ile coinów z Kraken Futures nie skanujemy i jaki mają obrót (jednorazowa analiza)
const X = require('../app/exchanges.js'), E = require('../app/engine.js');
const get = async u => { const r = await fetch(u); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); };
(async () => {
  const d = await get('https://futures.kraken.com/derivatives/api/v3/tickers');
  const kr = (d.tickers || []).filter(t => /^PF_[A-Z0-9]+USD$/.test(t.symbol) && !t.suspended && t.last > 0)
    .map(t => ({ base: t.symbol.replace(/^PF_/, '').replace(/USD$/, '').replace(/^XBT$/, 'BTC'), qv: (+t.volumeQuote || (+t.vol24h || 0) * (+t.last || 0)), oi: +t.openInterest * +t.last }));
  const res = await get(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/data/results.json`);
  const scanned = new Set(res.coins.map(c => E.cleanBase(c.base)));
  const bn = await X.binanceTickers(), bx = await X.bingxTickers();
  const onBn = new Set(bn.map(t => E.cleanBase(t.base))), onBx = new Set(bx.map(t => E.cleanBase(t.base)));
  console.log('Kraken Futures perp:', kr.length, '· już skanowane:', kr.filter(t => scanned.has(E.cleanBase(t.base))).length);
  const miss = kr.filter(t => !scanned.has(E.cleanBase(t.base))).sort((a, b) => b.qv - a.qv);
  console.log('nieskanowane:', miss.length, '· z nich na Binance:', miss.filter(t => onBn.has(E.cleanBase(t.base))).length, '· na BingX:', miss.filter(t => onBx.has(E.cleanBase(t.base))).length, '· tylko Kraken:', miss.filter(t => !onBn.has(E.cleanBase(t.base)) && !onBx.has(E.cleanBase(t.base))).length);
  for (const t of miss) console.log('MISS', t.base, 'obrót Kraken', Math.round(t.qv), 'binance', onBn.has(E.cleanBase(t.base)) ? (bn.find(x => E.cleanBase(x.base) === E.cleanBase(t.base)) || {}).qv | 0 : '-', 'bingx', onBx.has(E.cleanBase(t.base)) ? (bx.find(x => E.cleanBase(x.base) === E.cleanBase(t.base)) || {}).qv | 0 : '-');
  console.log('RAWKEYS', Object.keys(d.tickers[0]).join(','));
})();

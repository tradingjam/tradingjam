const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { guard } = require('../scanner/guard.js');
test('strażnik historii: wyzerowany lub uszkodzony plik wraca, zwykła zmiana zostaje', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'g')), p = path.join(d, 'p'), o = path.join(d, 'o'); fs.mkdirSync(p); fs.mkdirSync(o);
  const w = (x, n, v) => fs.writeFileSync(path.join(x, n), typeof v === 'string' ? v : JSON.stringify(v)), L = (x, n) => JSON.parse(fs.readFileSync(path.join(x, n)));
  w(p, 'historyT.json', { items: Array(31).fill({}) }); w(o, 'historyT.json', { items: [{}] });
  w(p, 'history.json', Array(243).fill({})); w(o, 'history.json', 'zepsute');
  w(p, 'history2.json', Array(100).fill({})); w(o, 'history2.json', Array(103).fill({}));
  assert.strictEqual(guard(p, o).length, 2);
  assert.strictEqual(L(o, 'historyT.json').items.length, 31); assert.strictEqual(L(o, 'history.json').length, 243); assert.strictEqual(L(o, 'history2.json').length, 103);
});

// 27.12.2026: strażnik historii. Poprzednie dane leżą w prev/ (z gałęzi data), nowe w out/.
// Gdy plik nagle stracił ponad 30% wpisów albo jest uszkodzony, wraca poprzednia wersja (26–27.12 historia dwa razy wyzerowała się po cichu).
const fs = require('fs'), path = require('path');
const FILES = ['history.json', 'history2.json', 'history2s.json', 'history3d.json', 'historyT.json', 'funding-history.json'];
const count = f => { try { const d = JSON.parse(fs.readFileSync(f, 'utf8')); const a = Array.isArray(d) ? d : d.items; return Array.isArray(a) ? a.length : -1; } catch (e) { return -1; } };
function guard(prevDir, outDir) {
  const back = [];
  for (const n of FILES) {
    const a = count(path.join(prevDir, n)), b = count(path.join(outDir, n));
    if (a >= 5 && b < a * 0.7) { fs.copyFileSync(path.join(prevDir, n), path.join(outDir, n)); back.push(`${n}: było ${a}, po skanie ${b}`); }
  }
  return back;
}
module.exports = { guard };
if (require.main === module) for (const x of guard(process.argv[2] || 'prev', process.argv[3] || 'out')) console.log('::warning::Strażnik historii – przywrócono poprzednią wersję: ' + x);

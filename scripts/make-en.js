// Generuje angielską wersję aplikacji (App.en.js, engine.en.js) z polskich plików i słownika app/i18n/en.json.
// Polski kod zostaje jedynym źródłem – po zmianie tekstów w App.js wystarczy dopisać tłumaczenie do en.json.
// Użycie: node scripts/make-en.js <katalog z App.js i engine.js> [--report]
const fs = require('fs'), path = require('path');
const dir = process.argv[2] || path.join(__dirname, '..', 'app');
const report = process.argv.includes('--report');
const I18N = path.join(__dirname, '..', 'app', 'i18n');
const MAP = JSON.parse(fs.readFileSync(path.join(I18N, 'en.json'), 'utf8'));
// inne języki: tłumaczą te same klucze; brakujący klucz bierze tekst angielski
const LANGS = { en: 'en-GB', es: 'es-ES', zh: 'zh-CN', hi: 'hi-IN' };
let pairs = [];
const setLang = l => {
  const m = l === 'en' ? {} : (fs.existsSync(path.join(I18N, l + '.json')) ? JSON.parse(fs.readFileSync(path.join(I18N, l + '.json'), 'utf8')) : {});
  pairs = Object.entries(MAP).filter(([k]) => !k.startsWith('//')).map(([k, v]) => [k, typeof m[k] === 'string' ? m[k] : v]).sort((a, b) => b[0].length - a[0].length);
};
setLang('en');
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function translate(src) {
  const pairsNow = pairs;
  const used = new Set();
  // zamiana w jednym przejściu (dłuższe frazy najpierw), żeby tłumaczenie nie było tłumaczone drugi raz
  const longP = pairsNow.filter(([k]) => k.length >= 12 && /\s/.test(k)), shortP = pairsNow.filter(([k]) => !(k.length >= 12 && /\s/.test(k)));
  const reLong = longP.length ? new RegExp(longP.map(([k]) => esc(k)).join('|'), 'g') : null;
  const mLong = new Map(longP);
  if (reLong) src = src.replace(reLong, m => { used.add(m); return mLong.get(m); });
  // krótkie: tylko w granicach cudzysłowów / znaczników JSX, żeby nie ruszyć kodu
  const mShort = new Map(shortP);
  if (shortP.length) {
    const reShort = new RegExp(`(?<=['"\`>}]\\s*)(${shortP.map(([k]) => esc(k)).join('|')})(?=\\s*['"\`<{$])`, 'g');
    src = src.replace(reShort, m => { used.add(m); return mShort.get(m); });
  }
  return { src, used };
}
const out = {}, allUsed = new Set();
for (const [lg, loc] of Object.entries(LANGS)) {
  if (lg !== 'en' && !fs.existsSync(path.join(I18N, lg + '.json'))) continue;
  setLang(lg);
  for (const f of ['App.js', 'engine.js']) {
    let { src, used } = translate(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (lg === 'en') used.forEach(u => allUsed.add(u));
    if (f === 'App.js') src = src.replace(/require\('\.\/engine'\)/g, `require('./engine.${lg}')`).replace(/'pl-PL'/g, `'${loc}'`).replace("const LANG = 'pl';", `const LANG = '${lg}';`);
    out[f.replace('.js', `.${lg}.js`)] = src;
  }
}
setLang('en');
for (const [f, s] of Object.entries(out)) fs.writeFileSync(path.join(dir, f), s);
const built = Object.keys(LANGS).filter(l => out[`App.${l}.js`]);
// --switch (tylko przy budowaniu): App.js -> App.pl.js, a App.js wybiera wersję wg zapisanego wyboru albo domyślnie angielski
if (process.argv.includes('--switch')) {
  fs.renameSync(path.join(dir, 'App.js'), path.join(dir, 'App.pl.js'));
  const cap = l => 'App' + l[0].toUpperCase() + l.slice(1);
  fs.writeFileSync(path.join(dir, 'App.js'), `import React, { useState } from 'react';
import AppPl from './App.pl';
${built.map(l => `import ${cap(l)} from './App.${l}';`).join('\n')}
const KEY = 'tj_lang';
const ALL = { pl: AppPl, ${built.map(l => `${l}: ${cap(l)}`).join(', ')} };
globalThis.__tjLangs = ['en', 'pl', ${built.filter(l => l !== 'en').map(l => `'${l}'`).join(', ')}];
function initialLang() {
  try { const s = globalThis.localStorage && localStorage.getItem(KEY); if (ALL[s]) return s; } catch (e) { }
  return 'en'; // domyślnie angielski; inne języki po wyborze w ustawieniach
}
export default function App() {
  const [lang, setLang] = useState(initialLang);
  globalThis.__tjSetLang = l => { try { globalThis.localStorage && localStorage.setItem(KEY, l); } catch (e) { } setLang(l); };
  const A = ALL[lang] || AppEn;
  return <A />;
}
`);
}
if (report) {
  const PL = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]|\b(się|nie|jest|oraz|lub|dla|przy|gdy|już|czy|tylko|bez|brak|ceny?|świec|godz|dni|wynik|zysk|strata|konto|giełd\w*)\b/;
  for (const [f, s] of Object.entries(out)) s.split('\n').forEach((l, i) => {
    const code = l.replace(/\/\/.*$/, '');
    const strs = code.match(/(['"`])(?:\\.|(?!\1).)*\1|>[^<>{}]*[<{]/g) || [];
    if (strs.some(x => PL.test(x))) console.log(`${f}:${i + 1}: ${l.trim().slice(0, 200)}`);
  });
  const unused = pairs.filter(([k]) => !allUsed.has(k)).map(([k]) => k);
  if (unused.length) console.log('NIEUŻYTE:', unused.length, unused.slice(0, 30));
}

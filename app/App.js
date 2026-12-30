// TradingJam – Expo / React Native
// Ekran TOP 10: najbardziej prawdopodobne scenariusze LONG/SHORT z Binance i BingX.
// Wyniki liczy co godzinę skaner na GitHubie; bez serwera apka robi mniejszy skan sama.
// To narzędzie analityczne, nie porada inwestycyjna.

import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import {
  SafeAreaView, View, Text, ScrollView, TouchableOpacity, TextInput, Image,
  ActivityIndicator, StyleSheet, RefreshControl, StatusBar, Platform, Animated, Linking,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';

const E = require('./engine');
const X = require('./exchanges');

// ⬇⬇⬇ Wpisz swój login GitHub (instrukcja w README) ⬇⬇⬇
const RESULTS_URL = 'https://raw.githubusercontent.com/TWOJ_LOGIN/tradingjam/data/results.json';
const SERVER_ON = !RESULTS_URL.includes('TWOJ_LOGIN');
// Dobrowolne wsparcie projektu
const DONATE_ADDRESS = '0x3f0817931418f7B4678758c71b57ED7E2b5ce9e8';
const DONATE_NETWORK = 'BNB Smart Chain (BEP-20)';
const DONATE_TOKEN = 'USDT';
const LOCAL_BINANCE = 12, LOCAL_BINGX = 6; // skan na telefonie, gdy brak serwera

// 30 dni usunięte z aplikacji (16.11.2026) – najsłabsza przewaga i bardzo długa weryfikacja; kod zostaje w silniku
// 23.12.2026 (decyzja Pawła): 24 godz. usunięte z aplikacji – po kosztach nie zarabiało. Skaner liczy je dalej dla botów,
// a wyniki do 23.12 są w zakładce Wyniki jako zakończone.
const HORIZONS = [['7dd', '7 dni'], ['1d', '14 dni']];
const SINCE = Date.UTC(2026, 11, 17, 23); // od 18.12 zasady bez zmian – od tej daty liczy się wynik
// wynik po kosztach (opłaty i poślizg 0,2% na stronę, jak w Trendzie); surowe dane w historii bez zmian
const netOf = (p, v) => (typeof v === 'number' && p.price > 0 && Math.abs(p.price - p.stop) > 0 ? +(v - 2 * E.T_COST * p.price / Math.abs(p.price - p.stop)).toFixed(2) : v);
const settledNet = (list, iv) => E.dedupeHistory(list || []).filter(p => p.iv === iv && typeof p.rt === 'number').map(p => ({ ...p, rt: netOf(p, p.rt), rtx: netOf(p, p.rtx) }));
const sumStat = a => ({ n: a.length, win: a.filter(p => p.rt > 0).length, sumR: a.reduce((q, p) => q + p.rt, 0) });
// 15.12.2026 (prośba Pawła): 24 godz. wraca – stop 1,5× szerszy niż w modelu, cel bez zmian, zawsze ciągnięcie zysku
// (backtest roczny: najlepszy wariant 24 godz., ok. 51% na plus). Skaner zapisuje do historii te same poziomy.
const STOP_X = { '1h': 1.5 };
// 16.12.2026: scenariusze z dziennych świec (7 i 14 dni) liczone są od zamknięcia ostatniej pełnej świecy, które może być
// sprzed wielu godzin (np. ALGO: 0.0910 przy cenie 0.1012). Jak skaner w historii (metoda 2): cel i stop przesuwamy
// o te same procenty od ceny z chwili skanu, więc wykres, status i wyniki pokazują to samo.
function rebaseLevels(j) {
  for (const c of (j && j.coins) || []) {
    if (!(c.price > 0) || !c.res) continue;
    for (const a of Object.values(c.res)) {
      if (!a || a.error || !(a.price > 0) || a.rebased) continue;
      const f = c.price / a.price;
      if (Math.abs(f - 1) < 1e-9) { a.rebased = 1; continue; }
      const sc = o => { if (o) for (const k of Object.keys(o)) if (typeof o[k] === 'number') o[k] *= f; };
      sc(a.levels); if (a.big) sc(a.big.levels); if (a.safe) sc(a.safe.levels);
      a.sigPrice = a.price; a.price = c.price; a.rebased = f;
    }
  }
  return j;
}
function widenStops(j) {
  rebaseLevels(j);
  for (const c of (j && j.coins) || []) for (const [iv, x] of Object.entries(STOP_X)) {
    const a = c.res && c.res[iv], lv = a && a.big && a.big.levels, px = a && a.price;
    if (!lv || !(px > 0) || lv.widened) continue;
    if (lv.longS > 0) lv.longS = px - (px - lv.longS) * x;
    if (lv.shortS > 0) lv.shortS = px + (lv.shortS - px) * x;
    lv.widened = x;
  }
  return j;
}
const RES_HORIZONS = [['trend', 'Trend'], ['7dd', '7 dni'], ['1d', '14 dni']]; // 18.12.2026: 3 dni usunięte z Wyników (prośba Pawła)
const HSHORT = { '1h': '24h', '4h': '3d', '7dd': '7d', '1d': '14d' };
const HORIZON_INFO = {
  '4h': 'Prognoza na najbliższe 3 dni · liczona ze świec 4-godzinnych · swing kilkudniowy',
  '7dd': 'Prognoza na 7 dni · świece dzienne · scenariusz może trwać do 14 dni, po celu stop idzie za ceną',
  '1d': 'Prognoza na 14 dni · świece dzienne · scenariusz może trwać do 28 dni, po celu stop idzie za ceną',
  '30d': 'Prognoza na najbliższe 30 dni · liczona ze świec dziennych · pozycja na ok. miesiąc, cel i stop dalej niż przy 14 dniach',
};
const catKey = c => c.cat || E.catOf(c.base);

// ---------- Formatowanie ----------
const pct0 = x => `${Math.round(x * 100)}%`;
const pct1 = x => `${(x * 100).toFixed(1)}%`;
const sgn = x => (x >= 0 ? '+' : '') + x.toFixed(1) + '%';
function fmtPrice(p) {
  if (!isFinite(p)) return '–';
  if (p >= 1000) return p.toLocaleString('pl-PL', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(3);
  return p.toPrecision(4);
}
function fmtVol(v) {
  if (v >= 1e9) return (v / 1e9).toFixed(2) + ' mld $';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + ' mln $';
  return (v / 1e3).toFixed(0) + ' tys. $';
}
function fmtTime(iso) {
  const d = new Date(iso); const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Motywy kolorystyczne: czarny (w stylu giełd), ciemnoniebieski, biały
const THEMES = {
  black: {
    name: 'Czarny', dark: true,
    bg: '#0a0b0d', card: '#15171b', card2: '#1d2025', line: '#2a2e35', text: '#f2f4f7', mute: '#9aa4b2',
    up: '#20b26c', down: '#ef454a', side: '#9aa3ae', accent: '#f7a600', warn: '#f0b90b', violet: '#a78bfa',
  },
  navy: {
    name: 'Granatowy', dark: true,
    bg: '#0b0f17', card: '#131a26', card2: '#1a2333', line: '#243045', text: '#eef3fa', mute: '#a3b0c4',
    up: '#22c55e', down: '#ef4444', side: '#94a3b8', accent: '#60a5fa', warn: '#f59e0b', violet: '#a78bfa',
  },
  graphite: {
    name: 'Grafitowy', dark: true,
    bg: '#34353a', card: '#43444a', card2: '#4e4f56', line: '#5b5c63', text: '#f7f7f8', mute: '#c4c5cc',
    up: '#22c55e', down: '#ef4444', side: '#a1a1aa', accent: '#e4e4e7', warn: '#f59e0b', violet: '#a78bfa',
  },
  white: {
    name: 'Biały', dark: false,
    bg: '#e8eaf6', card: '#f7f8fd', card2: '#eceef8', line: '#dde0ef', text: '#0b0d12', mute: '#55607a',
    up: '#0f9d58', down: '#e0363c', side: '#6b7280', accent: '#2563eb', warn: '#c27803', violet: '#7c3aed',
  },
};
const THEME_KEY = 'tj_theme_v1';
const readTheme = () => { try { const t = localStorage.getItem(THEME_KEY); return THEMES[t] ? t : 'black'; } catch (e) { return 'black'; } };
const saveTheme = t => { try { localStorage.setItem(THEME_KEY, t); } catch (e) { } };
const C = { ...THEMES.black, binance: '#f0b90b', bingx: '#2a7cf6' };
let themeNow = null;
function applyTheme(t, wall) {
  const key = t + '|' + (wall || 'default');
  if (themeNow === key) return;
  Object.assign(C, THEMES[t]); themeNow = key;
  // akcenty motywów z wstawkami
  if (wall === 'pastel') Object.assign(C, { accent: '#f97316' });
  s = makeStyles();
  try { if (typeof document !== 'undefined') {
    document.body.style.backgroundColor = C.bg; document.documentElement.style.backgroundColor = C.bg;
    // 16.12.2026: pasek przeglądarki (Safari, Chrome) w kolorze tła aplikacji, a nie zawsze czarny
    let m = document.querySelector('meta[name="theme-color"]');
    if (!m) { m = document.createElement('meta'); m.setAttribute('name', 'theme-color'); document.head.appendChild(m); }
    m.setAttribute('content', C.bg);
    document.documentElement.style.colorScheme = C.dark ? 'dark' : 'light';
  } } catch (e) { }
}
// horyzont z danych skanu jest po polsku („24 godz.”) – w aplikacji pokazujemy etykietę z CFG (tłumaczoną w wersji EN)
const HZ_IV = { ['24 go' + 'dz.']: '1h', ['3 d' + 'ni']: '4h', ['7 d' + 'ni']: '7dd', ['14 d' + 'ni']: '1d' };
const hzTxt = t => (E.CFG[HZ_IV[t]] && E.CFG[HZ_IV[t]].horizonTxt) || t;
const dirColor = d => (d === 'LONG' ? C.up : C.down);

// ---------- Małe komponenty ----------
function Sparkline({ data, h = 32, label }) {
  if (!data || data.length < 2) return <View style={{ height: h }} />;
  const mn = Math.min(...data), mx = Math.max(...data); const rng = mx - mn || 1;
  const col = data[data.length - 1] >= data[0] ? C.up : C.down;
  // wykres „pole pod linią”: wąskie kolumny bez przerw, jasna krawędź u góry (styl aplikacji bankowych)
  return (
    <View>
      <View style={{ height: h, flexDirection: 'row', alignItems: 'flex-end' }}>
        {data.map((v, i) => {
          const hh = 4 + ((v - mn) / rng) * (h - 4);
          return (
            <View key={i} style={{ flex: 1, height: hh, backgroundColor: col + '24', borderTopWidth: 2, borderTopColor: col, opacity: 0.45 + 0.55 * (i / data.length) }} />
          );
        })}
      </View>
      {label ? <Text style={[s.meta, { fontSize: 10, marginTop: 4, textAlign: 'right' }]}>{label}</Text> : null}
    </View>
  );
}

const CatBadge = ({ coin }) => {
  const k = catKey(coin); const c = E.CATS[k] || E.CATS.other;
  return (
    <View style={[s.badge, { borderColor: c.color + 'aa' }]}>
      <Text style={{ color: c.color, fontSize: 10, fontWeight: '700' }}>{c.label}</Text>
    </View>
  );
};

// ---------- Plakietki ----------
const EX = { binance: ['Binance', '#d9a406'], bingx: ['BingX', '#2a7cf6'], okx: ['OKX', null], bybit: ['Bybit', '#e09600'], kraken: ['Kraken', '#7b61ff'] };
// main = giełda, z której liczona jest analiza: wypełniona plakietka z ikoną 📊; pozostałe – sam napis z obwódką
const ExBadge = ({ ex, main }) => {
  const [label, c0] = EX[ex] || [ex, C.mute]; const color = c0 || C.text;
  return (
    <View style={[s.badge, { borderColor: c0 ? c0 + (main ? '' : '99') : C.line, borderWidth: main ? 1.5 : 1 }]}>
      <Text style={{ color, fontSize: 10, fontWeight: '700' }}>{main ? '📊 ' : ''}{label}</Text>
    </View>
  );
};
// Giełdy, na których jest coin (pierwsza = z niej liczona analiza)
const ExBadges = ({ coin }) => {
  const list = [coin.ex, ...(coin.exs || []).filter(e => e !== coin.ex)];
  return <>{list.map((e, i) => <ExBadge key={e} ex={e} main={i === 0 && list.length > 1} />)}</>;
};

const MODE_INFO = {
  big: 'Układ 2:1 · duży zysk: ryzykujesz 10 $, możesz zarobić 20 $. Cel jest daleko, więc trafia rzadziej (zwykle 30–45%), ale wystarczy wygrać 1 raz na 3, żeby wyjść na zero (próg 33%). Inne układy (1:1, 1:2) usunęliśmy – dlaczego, przeczytasz w Poradniku.',
  equal: 'Ryzykujesz 10 $, możesz zarobić 10 $. Żeby wyjść na plus, trzeba wygrywać częściej niż co drugi raz (próg 50%).',
  auto: 'Model sam wybiera dla każdego coina układ (2:1, 1:1 albo 1:2), który daje najlepszy oczekiwany wynik. Trafia częściej (w teście ok. 55–60%), ale średni zysk na scenariusz jest mniejszy niż przy stałym 2:1.',
  safe: 'Ryzykujesz 10 $, możesz zarobić tylko 5 $. Cel jest blisko, więc trafia często (zwykle 60–80%), ale trzeba wygrać 2 razy na 3, żeby wyjść na zero (próg 67%).',
};
const breakEven = d => E.MODE_BE[d.mode] || 0.5;
const aboveBE = d => !d.weak && d.p > breakEven(d) + 0.02;

// Ostrzeżenia: 'short' = za krótka historia do testu, 'noedge' = test nie wykazał przewagi
const WHY = {
  short: {
    title: '⚠ Za młody coin – procent niesprawdzony',
    text: (c, d, n) => `Skąd ten procent? Jak zawsze – z historii ${c.base}: w podobnych układach wykresu cena dochodziła do celu przed stopem w tylu przypadkach${d && d.hist != null ? ` (zwykle ${c.base} robi ten ruch w ${pct0(d.hist)} przypadków)` : ''}. Ale ${c.base} jest na giełdzie krótko${n ? ` (tylko ${n} świec)` : ''}, więc nie dało się sprawdzić, czy te procenty trafiają. Przy tak małej próbce wynik może być przypadkowy – traktuj go jako luźną wskazówkę, a nie pewną statystykę.`,
  },
  noedge: {
    title: '⚠ Wykres nic tu nie mówi',
    text: (c, d) => `Sprawdziliśmy to na historii ${c.base}: procenty z aplikacji trafiały nie lepiej, niż gdyby po prostu zawsze mówić „${d && d.hist != null ? pct0(d.hist) : 'średnio tyle samo'}” (tak często ${c.base} robi ten ruch zwykle). Analiza wykresu nic tu nie dodaje – nie sugeruj się tym procentem.`,
  },
};
const weakShort = why => (why === 'short' ? '⚠ za młody coin' : '⚠ wykres nic tu nie mówi');
function WeakNote({ coin, why, sides, d, n }) {
  if (!why) return null;
  const w = WHY[why];
  return (
    <View style={[s.box, { borderColor: C.warn, marginTop: 8 }]}>
      <Text style={{ color: C.warn, fontWeight: '800' }}>{w.title}{sides ? ` (${sides})` : ''}</Text>
      <Text style={[s.li, { marginTop: 4 }]}>{w.text(coin, d, n)}</Text>
    </View>
  );
}
const ExtremeBadge = ({ coin }) => (E.isExtreme(coin) ? (
  <View style={[s.badge, { borderColor: C.warn + 'aa' }]}>
    <Text style={{ color: C.warn, fontSize: 10, fontWeight: '800' }}>⚡ {sgn(coin.chg)} / 24h</Text>
  </View>
) : null);

const RegimeBadge = ({ a }) => (a && a.regime ? (
  <View style={[s.badge, { borderColor: C.warn + 'aa' }]}>
    <Text style={{ color: C.warn, fontSize: 10, fontWeight: '800' }}>⚠ 1 trend</Text>
  </View>
) : null);
function RegimeNote({ coin, a }) {
  const [open, setOpen] = useState(false);
  if (!a || !a.regime) return null;
  const up = a.regime.dir === 'up';
  const x = up ? `urósł ok. ${Math.round(a.regime.x)}×` : `spadł do ok. ${Math.round(a.regime.x * 100)}% ceny`;
  return (
    <View style={[s.box, { borderColor: C.warn, marginTop: 8 }]}>
      <Text style={{ color: C.warn, fontWeight: '800' }}>⚠ Historia z jednego trendu</Text>
      <Text style={[s.li, { marginTop: 4 }]}>Dane {coin.base} pochodzą głównie z okresu silnych {up ? 'wzrostów' : 'spadków'}. Obecny trend {up ? 'spadkowy' : 'wzrostowy'} jest w nich słabo reprezentowany, więc statystyka może być skrzywiona.</Text>
      {open ? <Text style={[s.li, { marginTop: 4 }]}>W analizowanej historii {coin.base} {x}. Model uczy się wyłącznie na przeszłości coina, więc „nauczył się”, że {up ? 'cena zwykle rośnie – LONG wychodzi wysoko, SHORT nisko' : 'cena zwykle spada – SHORT wychodzi wysoko, LONG nisko'}. Teraz cena jest {up ? 'wyraźnie poniżej' : 'wyraźnie powyżej'} średniej, a takich sytuacji w danych prawie nie ma. Statystyka patrzy w lusterko wsteczne i może jeszcze nie widzieć zmiany. Taki coin jest przesunięty na koniec TOP 10.</Text> : null}
      <TouchableOpacity onPress={() => setOpen(!open)}><Text style={{ color: C.accent, marginTop: 4, fontSize: 12 }}>{open ? 'Zwiń' : 'Dlaczego?'}</Text></TouchableOpacity>
    </View>
  );
}
// Na czym opiera się procent – czynniki modelu
function FactorsBox() {
  const [open, setOpen] = useState(false);
  return (
    <View style={[s.box, { marginTop: 10 }]}>
      <TouchableOpacity onPress={() => setOpen(!open)}>
        <Text style={{ color: C.accent, fontWeight: '700' }}>{open ? '▾' : 'ⓘ'} Na czym opiera się ten procent?</Text>
      </TouchableOpacity>
      {open ? (
        <View style={{ marginTop: 6 }}>
          <Text style={[s.li, { fontWeight: '700' }]}>Co bierze pod uwagę:</Text>
          {E.FACTORS.map(([k, t]) => <Text key={k} style={s.li}>• <Text style={{ fontWeight: '700' }}>{k}</Text> – {t}</Text>)}
          <Text style={[s.li, { fontWeight: '700', marginTop: 6 }]}>Jak z tego powstaje procent:</Text>
          {E.HOW_P.map(t => <Text key={t} style={s.li}>• {t}</Text>)}
        </View>
      ) : null}
    </View>
  );
}

// Trend BTC na każdym horyzoncie (z wyników skanu) – tylko do oznaczenia scenariuszy pod prąd, nie zmienia modelu ani wyników
let BTC_TR = {};
function setBtcTrend(data) {
  const btc = data && data.coins ? (data.coins.find(c => c.base === 'BTC' && c.ex === 'binance') || data.coins.find(c => c.base === 'BTC')) : null;
  const out = {}; if (btc && btc.res) for (const r of Object.values(btc.res)) if (r && r.raw && r.horizonTxt && typeof r.raw.trend === 'number') out[r.horizonTxt] = r.raw.trend;
  BTC_TR = out;
}
// pod prąd = LONG przy BTC wyraźnie pod średnią EMA 50 (< −0,5 ATR) albo SHORT przy BTC wyraźnie nad nią (> +0,5 ATR) – jak w zakładce Wyniki
const btcAgainst = (dir, h) => { const t = BTC_TR[h]; return typeof t === 'number' && ((dir === 'LONG' && t < -0.5) || (dir === 'SHORT' && t > 0.5)); };
const BtcBadge = ({ dir, h }) => (btcAgainst(dir, h) ? (
  <View style={[s.badge, { borderColor: C.warn + 'aa' }]}>
    <Text style={{ color: C.warn, fontSize: 10, fontWeight: '800' }}>⚠️ pod prąd BTC</Text>
  </View>
) : null);
const LiquidityBadge = ({ coin }) => (E.isIlliquid(coin) ? (
  <View style={[s.badge, { borderColor: C.warn + 'aa' }]}>
    <Text style={{ color: C.warn, fontSize: 10, fontWeight: '800' }}>💧 mały obrót</Text>
  </View>
) : null);

// „Na wykresie trend wzrostowy, a LONG tylko 15%?” – wyjaśnienie pokazywane, gdy procent kłóci się z trendem
function MismatchNote({ coin, a, mode }) {
  const [open, setOpen] = useState(false);
  if (!a || !a.raw) return null;
  const t = a.raw.trend;
  if (Math.abs(t) < 1) return null; // tylko wyraźny, widoczny na wykresie trend
  const up = t > 0;
  const d = E.dirOf(a, mode, up ? 'long' : 'short');
  if (!d || d.p === null || d.tooWide) return null;
  const be = E.MODE_BE[d.mode] || 0.5;
  if (!d.weak && d.p > be + 0.02 && !a.regime) return null; // procent zgadza się z trendem – nie ma czego tłumaczyć
  const dir = up ? 'LONG' : 'SHORT';
  const pts = [];
  pts.push(`Procent nie odpowiada na pytanie „czy cena ${up ? 'wzrośnie' : 'spadnie'}?”, tylko: czy w ciągu ${hzTxt(a.horizonTxt)} dojdzie do celu ${sgn(d.movePct)}, ZANIM dotknie stopu ${sgn(d.stopPct)}. Trend może trwać, a cena i tak po drodze wybije stop.`);
  if (d.mode === 'big') pts.push(`W układzie 2:1 cel jest daleko, więc trafia rzadko – wynik 30–40% to normalna wartość. Liczy się, czy procent przekracza próg ${pct0(be)}.`);
  if (d.mode === 'safe') pts.push(`W układzie 1:2 stop jest 2× dalej niż cel, więc potrzeba aż ${pct0(be)} trafień, żeby wyjść na zero.`);
  if (d.hist !== null && d.hist !== undefined) pts.push(`W historii ${coin.base} taki ruch zdarzał się w ${pct0(d.hist)} przypadków. Teraz statystyka daje ${pct0(d.p)} – ${d.p >= d.hist ? 'trochę więcej' : 'mniej'} niż zwykle, czyli obecny układ wykresu ${d.p >= d.hist ? 'lekko sprzyja' : 'nie sprzyja'} temu scenariuszowi.`);
  if (a.regime) pts.push(`Historia ${coin.base} to głównie silne ${a.regime.dir === 'up' ? 'wzrosty' : 'spadki'}. Obecny trend ${up ? 'wzrostowy' : 'spadkowy'} jest w danych rzadki, więc statystyka „nie zna” takiej sytuacji.`);
  if (d.weak) pts.push(E.weakWhy(d) === 'short' ? `${coin.base} jest za młody, żeby sprawdzić, czy procenty się u niego sprawdzają.` : `Sprawdziliśmy na historii ${coin.base}: wykres nie pomagał tu przewidywać, więc procent jest mało wiarygodny.`);
  if (E.isIlliquid(coin)) pts.push(`Mały obrót (${fmtVol(coin.qv)} $ na dobę) – przy tak płytkim rynku pojedyncze knoty łatwo wybijają stop.`);
  return (
    <View style={[s.box, { borderColor: C.accent, marginTop: 8 }]}>
      <Text style={{ color: C.accent, fontWeight: '800' }}>{up ? '📈' : '📉'} Na wykresie trend {up ? 'wzrostowy' : 'spadkowy'}, a {dir} tylko {pct0(d.p)}?</Text>
      <Text style={[s.li, { marginTop: 4 }]}>{pts[0]}</Text>
      {open ? pts.slice(1).map((x, i) => <Text key={i} style={[s.li, { marginTop: 4 }]}>• {x}</Text>) : null}
      {pts.length > 1 ? <TouchableOpacity onPress={() => setOpen(!open)}><Text style={{ color: C.accent, marginTop: 4, fontSize: 12 }}>{open ? 'Zwiń' : `Więcej powodów (${pts.length - 1})`}</Text></TouchableOpacity> : null}
    </View>
  );
}

// Średnie kroczące jak na giełdzie (MA5/10/30) + EMA20/50 używane przez model
function MaBox({ a }) {
  const m = a.ma; if (!m) return null;
  const p = a.price;
  const above = [m.ma5, m.ma10, m.ma30].filter(x => p > x).length;
  const upOrder = m.ma5 > m.ma10 && m.ma10 > m.ma30, downOrder = m.ma5 < m.ma10 && m.ma10 < m.ma30;
  const verdict = above === 3 && upOrder ? ['wzrostowy', C.up, 'cena nad wszystkimi średnimi, MA5 > MA10 > MA30']
    : above === 0 && downOrder ? ['spadkowy', C.down, 'cena pod wszystkimi średnimi, MA5 < MA10 < MA30']
    : above === 0 ? ['raczej spadkowy', C.down, 'cena pod wszystkimi średnimi, ale średnie nie są jeszcze ułożone po kolei']
    : above === 3 ? ['raczej wzrostowy', C.up, 'cena nad wszystkimi średnimi, ale średnie nie są jeszcze ułożone po kolei']
    : ['mieszany', C.mute, `cena nad ${above} z 3 średnich – brak wyraźnego kierunku`];
  const svc = a.label === '1D' ? '1d' : a.label;
  return (
    <View style={[s.box, { borderColor: C.line, marginTop: 8 }]}>
      <Text style={{ color: C.text, fontWeight: '800' }}>📈 Średnie kroczące (świece {svc}) – jak na giełdzie</Text>
      <Text style={[s.li, { marginTop: 4 }]}>MA5 {fmtPrice(m.ma5)} · MA10 {fmtPrice(m.ma10)} · MA30 {fmtPrice(m.ma30)}</Text>
      <Text style={s.li}>Układ: <Text style={{ color: verdict[1], fontWeight: '700' }}>{verdict[0]}</Text> – {verdict[2]} (cena {fmtPrice(p)} na zamknięciu ostatniej świecy).</Text>
      <Text style={s.small}>Model aplikacji korzysta z EMA 20 ({fmtPrice(m.ema20)}) i EMA 50 ({fmtPrice(m.ema50)}) – to tylko część czynników modelu. Na giełdzie zobaczysz je pod wykresem w zakładce EMA (okresy 20 i 50, świece {svc}).</Text>
    </View>
  );
}


// ---------- Ekran startowy: wybór horyzontu, kierunku i kategorii (styl kart jak w aplikacjach bankowych) ----------
const CAT_ICON = { all: '🌐', meme: '🐸', ai: '🤖', l1: '🏛️', l2: '⚡', defi: '🏦', gaming: '🎮', rwa: '🏠', depin: '📡', exchange: '💱', other: '✨' };
function HorizonHero({ iv, onChange, counts, noTrend }) {
  return (
    <View style={{ marginTop: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {[...(noTrend ? [] : [['trend', 'Trend']]), ...HORIZONS].map(([k, t]) => {
          const on = iv === k, n = counts[k] || 0;
          return (
            <TouchableOpacity key={k} onPress={() => onChange(k)} activeOpacity={0.8}
              style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: 14, paddingVertical: 9, paddingHorizontal: 9, backgroundColor: on ? C.accent : C.card2, borderWidth: 1, borderColor: on ? C.accent : C.line }}>
              <Text numberOfLines={1} style={{ color: on ? C.bg : C.text, fontSize: 12.5, fontWeight: '700', flexShrink: 1 }}>{t}</Text>
              <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? C.bg + '33' : n ? C.up + '26' : C.line }}>
                <Text style={{ color: on ? C.bg : n ? C.up : C.mute, fontSize: 12, fontWeight: '900' }}>{n}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>
      {iv === 'trend' ? <Text style={[s.small, { marginTop: 6 }]}><Text style={{ color: C.up, fontWeight: '800' }}>●</Text> liczba przy Trend = otwarte scenariusze trendu · bez stałego celu, stop idzie za ceną</Text> : <Text style={[s.small, { marginTop: 6 }]}><Text style={{ color: C.up, fontWeight: '800' }}>●</Text> liczba = scenariusze z przewagą (zielone) · układ 2:1: ryzykujesz 10 $, możesz zarobić 20 $</Text>}
    </View>
  );
}
function Segmented({ items, value, onChange }) {
  return (
    <View style={{ flexDirection: 'row', backgroundColor: C.card2, borderRadius: 999, padding: 4, borderWidth: 1, borderColor: C.line, marginTop: 12 }}>
      {items.map(([k, t, col]) => {
        const on = value === k;
        return (
          <TouchableOpacity key={k} onPress={() => onChange(k)} activeOpacity={0.8}
            style={{ flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 999, backgroundColor: on ? C.card : 'transparent', ...(on && !C.dark ? { shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } } : {}) }}>
            <Text style={{ color: on ? (col || C.text) : C.mute, fontWeight: on ? '800' : '600', fontSize: 13 }}>{t}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}
function CatScroller({ items, value, onChange }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 14, paddingVertical: 4, paddingRight: 8 }} style={{ marginTop: 14 }}>
      {items.map(([k, label, n]) => {
        const on = value === k, col = k === 'all' ? C.accent : (E.CATS[k] || E.CATS.other).color;
        return (
          <TouchableOpacity key={k} onPress={() => onChange(k)} activeOpacity={0.8} style={{ alignItems: 'center', width: 66 }}>
            <View style={{ width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: col + (on ? '44' : '1f'), borderWidth: 2, borderColor: on ? col : 'transparent' }}>
              <Text style={{ fontSize: 22 }}>{CAT_ICON[k] || '✨'}</Text>
            </View>
            <Text style={{ color: on ? C.text : C.mute, fontSize: 11, fontWeight: on ? '800' : '600', marginTop: 5, textAlign: 'center' }} numberOfLines={1}>{label}</Text>
            <Text style={{ color: C.mute, fontSize: 10 }}>{n}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

function Legend() {
  const [open, setOpen] = useState(false);
  const items = [
    ['LONG 45%', 'w podobnych sytuacjach w historii cena w 45 przypadkach na 100 najpierw doszła do celu w górę, zanim doszła do stopu. SHORT – odwrotnie.'],
    ['2:1 · duży zysk', 'ryzykujesz 10 $, możesz zarobić 20 $. Procenty niższe (30–45%), ale próg opłacalności to tylko 33%.'],
    ['✓ powyżej progu', 'statystyka historyczna przekracza próg opłacalności układu 2:1 (33%).'],
    ['Dlaczego tu: +13 pkt ponad normę', 'o ile punktów procentowych szansa jest teraz wyższa niż zwykle dla tego coina. Im więcej, tym bardziej obecny wykres zmienia sytuację – według tego układana jest kolejność TOP 10.'],
    ['normalnie 64%', 'jak często ten coin robi taki ruch bez względu na wykres. Liczy się różnica między tym a prognozą.'],
    ['trafność 71%', 'w teście na historii coina: gdy model dawał wysoką szansę, tyle razy faktycznie trafił.'],
    ['⚠ wykres nic tu nie mówi', 'sprawdziliśmy na historii coina: procent z aplikacji trafiał nie lepiej niż zwykła średnia. Nie sugeruj się nim. Takie coiny są wyszarzone i na końcu listy.'],
    ['⚠ za młody coin', 'coin jest za krótko na giełdzie, żeby sprawdzić, czy procenty się u niego sprawdzają. Traktuj procent jak zgadywanie.'],
    ['🔄 Zmiana trendu', 'szansa, że w podanym czasie cena przetnie swoją średnią (EMA 50) w drugą stronę – czyli obecny trend zostanie przełamany. Pionowa kreska na pasku = jak często zdarza się to normalnie.'],
    ['💧 mały obrót', 'obrót z 24h poniżej 200 tys. $. Przy tak płytkim rynku pojedyncze knoty łatwo wybijają stop – statystyka jest mniej pewna. Coin jest na końcu listy.'],
    ['⚠ 1 trend', 'historia coina to głównie jeden silny trend (np. wielokrotny wzrost), a teraz cena idzie w drugą stronę. Statystyka może być skrzywiona – coin jest na końcu listy.'],
    ['⚡ ekstremalny ruch', 'cena zmieniła się o 40% lub więcej w 24h (pump/dump). Historia słabo opisuje takie sytuacje – ryzyko jest bardzo wysokie.'],
    ['Funding', 'opłata między longami i shortami na kontraktach. Dodatni = więcej chętnych na long (longi płacą), ujemny = przewaga shortów.'],
    ['7 dni / 14 dni', 'w jakim czasie ma się wydarzyć scenariusz. Po tym czasie może jeszcze trwać, najdłużej 2× dłużej.'],
    ['Kategoria', 'typ projektu: Memecoin, AI, Layer 1/2, DeFi, Gaming, RWA, DePIN, Token giełdy.'],
    ['Giełdy', 'pierwsza plakietka = giełda, z której liczona jest analiza; wyblakłe = coin jest też tam.'],
  ];
  return (
    <View style={[s.card, { paddingVertical: 10 }]}>
      <TouchableOpacity onPress={() => setOpen(!open)}>
        <Text style={{ color: C.accent, fontWeight: '700' }}>{open ? '▾' : 'ⓘ'} Jak czytać wyniki?</Text>
      </TouchableOpacity>
      {open ? items.map(([k, t]) => (
        <Text key={k} style={[s.li, { marginTop: 6 }]}><Text style={{ fontWeight: '800' }}>{k}</Text> – {t}</Text>
      )) : null}
    </View>
  );
}

function Chips({ items, value, onChange }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 4 }}>
      {items.map(([k, t]) => (
        <TouchableOpacity key={k} onPress={() => onChange(k)} style={[s.chip, value === k && s.chipOn]}>
          <Text style={{ color: value === k ? C.bg : C.text, fontSize: 13, fontWeight: '600' }}>{t}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
}

function ProbBar({ label, p, color, sub }) {
  return (
    <View style={{ marginBottom: 12 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
        <Text style={{ color: C.text, fontWeight: '600' }}>{label}</Text>
        <Text style={{ color, fontWeight: '800', fontSize: 16 }}>{pct1(p)}</Text>
      </View>
      <View style={{ height: 8, backgroundColor: C.line, borderRadius: 4, overflow: 'hidden' }}>
        <View style={{ width: `${Math.max(2, p * 100)}%`, height: 8, backgroundColor: color }} />
      </View>
      {sub ? <Text style={s.small}>{sub}</Text> : null}
    </View>
  );
}

// ---------- Werdykt, kalkulator, poradnik ----------
const VCOL = { go: C.up, weak: C.warn, none: C.mute, avoid: C.down };
const VICON = { go: '▲▼', weak: '·', none: '·', avoid: '⚡' };
function VerdictBox({ d, coin, a, compact }) {
  const v = E.verdict(d, coin, a);
  if (compact) return <Text style={[s.meta, { color: VCOL[v.level], marginTop: 4 }]}>{v.text}</Text>;
  return (
    <View style={[s.box, { borderColor: VCOL[v.level], marginTop: 10 }]}>
      <Text style={{ color: C.mute, fontSize: 11, fontWeight: '700' }}>PODSUMOWANIE STATYSTYKI</Text>
      <Text style={{ color: VCOL[v.level], fontWeight: '800', fontSize: 15, marginTop: 4 }}>{v.text}</Text>
      <Text style={[s.small, { marginTop: 4 }]}>Opis statystyczny, nie rekomendacja. Decyzja i ryzyko należą wyłącznie do Ciebie.</Text>
    </View>
  );
}

// Przykład edukacyjny zarządzania ryzykiem – stałe liczby, bez danych użytkownika
function RiskExample({ d }) {
  const c = 1000, r = 1;
  const stop = Math.abs(d.stopPct) / 100, move = Math.abs(d.movePct) / 100;
  const loss = c * r / 100, size = stop > 0 ? loss / stop : 0, gain = size * move;
  return (
    <View style={s.card}>
      <Text style={s.h3}>📚 Przykład edukacyjny: jak działa zarządzanie ryzykiem</Text>
      <Text style={s.li}>Załóżmy przykładowy kapitał <Text style={{ fontWeight: '800' }}>1000 USDT</Text> i zasadę ryzykowania <Text style={{ fontWeight: '800' }}>1%</Text> kapitału na jedną transakcję. Przy odległości stopu {Math.abs(d.stopPct).toFixed(1)}%:</Text>
      <Text style={s.li}>• wielkość pozycji w tym przykładzie: {size.toFixed(0)} USDT</Text>
      {E.tightStop(d) ? <Text style={[s.li, { color: C.warn }]}>⚠ Stop jest bardzo blisko ({Math.abs(d.stopPct).toFixed(1)}%). Prowizja i poślizg to razem ok. 0,2% za wejście i wyjście, czyli tu ok. {Math.round(0.2 / Math.abs(d.stopPct) * 100)}% ryzyka na każdej transakcji. W teście na historii takie scenariusze po kosztach wychodziły na minus, dlatego nie są zielone.</Text> : null}
      <Text style={s.li}>• strata przy stopie: <Text style={{ color: C.down }}>−{loss.toFixed(2)} USDT</Text> (1% kapitału)</Text>
      <Text style={s.li}>• zysk przy celu: <Text style={{ color: C.up }}>+{gain.toFixed(2)} USDT</Text></Text>
      <Text style={s.small}>To ilustracja zasady liczenia ryzyka, a nie propozycja transakcji ani wielkości pozycji dla Ciebie.</Text>
    </View>
  );
}

// 23.12.2026: poradnik skrócony do 6 stron – [tytuł, [[hasło, opis], …]]
const GUIDE = [
  ['Od czego zacząć', [
    ['Co to jest', 'TradingJam co godzinę sprawdza wykresy ok. 250 kryptowalut i pokazuje, jak w przeszłości kończyły się podobne sytuacje. To statystyka i edukacja, a nie porada.'],
    ['LONG i SHORT', 'LONG zarabia, gdy cena rośnie. SHORT zarabia, gdy cena spada.'],
    ['Zakładki', 'TOP 10 to najmocniejsze scenariusze, Wszystkie to pełna lista coinów, a Wyniki pokazują, jak scenariusze skończyły się naprawdę.'],
    ['Wygląd i język', 'Dotknij logo w lewym górnym rogu.'],
  ]],
  ['Procent, cel i stop', [
    ['Cel i stop', 'Cel to cena, przy której scenariusz osiąga założony zysk. Stop to cena, przy której kończy się stratą. Oba liczone są ze zmienności coina.'],
    ['LONG 45%', 'To ocena modelu, a nie gwarancja: tak często cena miałaby dojść najpierw do celu, a nie do stopu. W praktyce te procenty są zawyżone. W teście z grudnia 2026, gdy model dawał 40% lub więcej, cel trafiał średnio w 26% przypadków na 7 dni i 30% na 14 dni.'],
    ['Układ 2:1', 'Ryzykujesz 10 $, żeby zyskać 20 $. Dlatego próg opłacalności to tylko 33%, a 35–45% to już dużo.'],
    ['Skąd procent', 'Z historii danego coina: trendu, RSI, wolumenu, presji kupujących, miejsca w zakresie i trendu BTC. Aplikacja nie zna wiadomości ani ogłoszeń.'],
  ]],
  ['Horyzonty i Trend', [
    ['7 i 14 dni', 'Scenariusze liczone ze świec dziennych. Mogą trwać do 2× dłużej: na 7 dni najdłużej 14 dni, na 14 dni najdłużej 28 dni.'],
    ['Ciągnięcie zysku', 'Po dojściu do celu scenariusz się nie kończy: stop idzie 1R za ceną, żeby zysk mógł rosnąć. 1R to kwota, którą ryzykujesz, u nas 10 $.'],
    ['Trend', 'Coin wybił szczyt albo dołek z 20 dni. Nie ma stałego celu, scenariusz trwa, dopóki trwa trend, często tygodniami. Na plus kończy się tylko ok. 35–40%, ale wygrane bywają kilka razy większe od strat.'],
    ['🟢 i ⚪ w Trendzie', '🟢 wybicie zgodne z trendem BTC, gdy rynek jest w ruchu. ⚪ samo wybicie, bez tego potwierdzenia.'],
  ]],
  ['Zielone i ostrzeżenia', [
    ['Kiedy zielony', 'Gdy szansa jest powyżej progu i wyraźnie wyższa niż zwykle dla tego coina (co najmniej +8 pkt na 7 dni, +5 pkt na 14 dni), test na historii jest zdany, a stop nie leży za blisko. Na 14 dni kierunek musi też zgadzać się z trendem coina.'],
    ['Zielony to nie sygnał', 'Zielone też przegrywają, i to często. Kolor mówi tylko, że statystyka z przeszłości była lepsza niż zwykle.'],
    ['⚠ Wykres nic tu nie mówi', 'U tego coina procent nie trafiał lepiej niż zwykła średnia. Nie sugeruj się nim.'],
    ['⚠ Za młody coin', 'Jest za mało historii, żeby to sprawdzić. Procent to zgadywanie.'],
    ['⚠ 1 trend, ⚡ i 💧', 'Historia z jednego trendu, ruch o 40% lub więcej w dobę albo mały obrót. Wtedy statystyka jest niepewna, a ryzyko bardzo wysokie.'],
  ]],
  ['Wyniki – czy to działa?', [
    ['Co zapisujemy', 'Zielone scenariusze z TOP 10 i wszystkie z Trendu, w chwili pojawienia się. Potem sprawdzamy je na prawdziwych cenach i pokazujemy też straty.'],
    ['Kwoty', 'Liczone przy 10 $ ryzyka na scenariusz, po kosztach 0,2% na stronę (opłaty i poślizg), bez fundingu. Wynik liczymy od 18.12.2026, bo od tego dnia zasady się nie zmieniają.'],
    ['W grze teraz', 'To scenariusze jeszcze nierozliczone. Ich wynik może się zmienić.'],
    ['Mała próba', 'Kilka czy kilkanaście scenariuszy niczego nie dowodzi, ani na plus, ani na minus.'],
  ]],
  ['Ryzyko i zastrzeżenia', [
    ['Podstawy', 'Powszechnie opisywane w literaturze zasady: ograniczanie straty na jednej transakcji do niewielkiego procentu kapitału (często podaje się 1–2%), stosowanie zleceń stop loss, ostrożność z dźwignią (zwielokrotnia zarówno zyski, jak i straty) oraz świadomość, że każda strategia ma serie strat. To wiedza ogólna, a nie zalecenie dla Ciebie.'],
    ['Czego aplikacja nie robi', 'Nie zna przyszłości i nie gwarantuje zysku. Nie uwzględnia wiadomości, ogłoszeń ani manipulacji. Nie zna Twojej sytuacji finansowej, celów ani doświadczenia i nie wskazuje, co powinieneś kupić lub sprzedać. Pokazuje statystykę z przeszłości – decyzja i ryzyko są zawsze po Twojej stronie.'],
    ['Zastrzeżenia prawne', 'Treści w aplikacji mają charakter wyłącznie informacyjny i edukacyjny. Nie stanowią porady inwestycyjnej, doradztwa w zakresie kryptoaktywów, rekomendacji inwestycyjnej ani oferty w rozumieniu przepisów prawa, w tym rozporządzeń MiCA i MAR. Nie są spersonalizowane. Wyniki historyczne nie gwarantują przyszłych wyników. Handel kryptoaktywami, zwłaszcza z dźwignią, wiąże się z wysokim ryzykiem utraty całości zainwestowanych środków. Przed podjęciem decyzji rozważ skorzystanie z porady licencjonowanego doradcy.'],
  ]],
];
const CONTACT_EMAIL = 'tradingjam.contact@gmail.com';
function Support() {
  const [copied, setCopied] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(DONATE_ADDRESS); setCopied('Skopiowano adres ✓'); }
    catch (e) { setCopied('Przytrzymaj adres palcem, żeby go zaznaczyć i skopiować.'); }
  };
  const Sec = ({ icon, title, children }) => (
    <View style={s.card}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <Ionicons name={icon} size={20} color={C.accent} />
        <Text style={{ color: C.text, fontSize: 17, fontWeight: '800' }}>{title}</Text>
      </View>
      {children}
    </View>
  );
  const P = ({ children }) => <Text style={[s.li, { marginTop: 4 }]}>{children}</Text>;
  return (
    <View>
      <Sec icon="information-circle" title="O aplikacji">
        <P>TradingJam to darmowe narzędzie statystyczne i edukacyjne dla osób, które uczą się tradingu kryptowalut. Pokazuje, jak w przeszłości kończyły się podobne układy na wykresie – jak często cena dochodziła do celu, zanim uderzyła w stop.</P>
        <P>Dane: co godzinę skanujemy ok. 250 coinów z publicznych danych giełd Binance, BingX i OKX; ceny na żywo odświeżają się co minutę.</P>
        <P>Każdy coin jest liczony na własnej historii. Zielony scenariusz musi przejść test na danych, których model nie widział, i być powyżej progu opłacalności. Każdy zielony scenariusz zapisujemy i rozliczamy na żywo w zakładce Wyniki – także przegrane.</P>
      </Sec>
      <Sec icon="alert-circle" title="Czego aplikacja nie robi">
        <P>Nie daje porad ani sygnałów kup/sprzedaj, nie zna przyszłości ani Twojej sytuacji i nie handluje za Ciebie. Wyniki to symulacja, nie prawdziwe transakcje.</P>
        <P>Ograniczenia: testy historyczne obejmują tylko coiny notowane dziś (mogą być zbyt optymistyczne), wyniki na żywo nie uwzględniają fundingu, a przy małej liczbie rozliczonych scenariuszy wynik może być przypadkowy.</P>
      </Sec>
      <Sec icon="git-commit" title="Historia zmian">
        <P>1.12.2026 – start zapisu wyników na żywo.</P>
        <P>9.12.2026 – nowe reguły: tylko układ 2:1, filtr trendu BTC i wolumenu.</P>
        <P>12.12.2026 – status scenariusza, linki do coina, nowy wygląd.</P>
        <P>15.12.2026 – jedne zasady w całej aplikacji (te, które najlepiej wypadły na żywo od 1.12). Horyzonty: 24 godz. (stop 1,5× szerszy), 7 dni (nowy, świece dzienne) i 14 dni. 3 dni wycofane. Zawsze ciągnięcie zysku zamiast stałego celu 2:1.</P>
        <P>23.12.2026 – usunięty horyzont 24 godz., bo po kosztach nie zarabiał. Wyniki po kosztach i liczone od 18.12, na pierwszym miejscu Trend.</P>
      </Sec>
      <Sec icon="lock-closed" title="Prywatność">
        <P>Bez kont, bez reklam, bez analityki i ciasteczek śledzących. Aplikacja zapisuje tylko Twoje ustawienia (kolor, język, zwinięte widżety) w pamięci przeglądarki na Twoim urządzeniu. Ceny pobiera Twoje urządzenie bezpośrednio z publicznych API giełd.</P>
      </Sec>
      <Sec icon="document-text" title="Zasady korzystania">
        <P>Treści mają charakter wyłącznie informacyjny i edukacyjny. Nie są poradą inwestycyjną, rekomendacją ani ofertą (w tym w rozumieniu MiCA i MAR). Wyniki z przeszłości nie gwarantują przyszłych. Handel kryptoaktywami, zwłaszcza z dźwignią, wiąże się z wysokim ryzykiem utraty całości środków. Korzystasz na własną odpowiedzialność.</P>
      </Sec>
      <Sec icon="chatbubbles" title="Kontakt">
        <P>Pytania, błędy, pomysły – napisz e-mail.</P>
        <TouchableOpacity onPress={() => { try { Linking.openURL('mailto:' + CONTACT_EMAIL + '?subject=TradingJam'); } catch (e) { } }} activeOpacity={0.8}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', marginTop: 10, paddingHorizontal: 14, height: 40, borderRadius: 20, backgroundColor: C.accent }}>
          <Ionicons name="mail" size={18} color={C.bg} />
          <Text style={{ color: C.bg, fontWeight: '800' }} selectable>{CONTACT_EMAIL}</Text>
        </TouchableOpacity>
      </Sec>
      <Text style={[s.h2, { marginTop: 24 }]}>☕ Wesprzyj TradingJam</Text>
      <Text style={s.li}>Aplikacja jest <Text style={{ fontWeight: '800' }}>darmowa dla wszystkich</Text>. Jeśli pomaga Ci lepiej rozumieć rynek, możesz dobrowolnie wesprzeć jej rozwój – na przykład kwotą 5 {DONATE_TOKEN}.</Text>
      <View style={[s.card, { alignItems: 'center' }]}>
        <View style={{ backgroundColor: '#fff', padding: 8, borderRadius: 10 }}>
          <Image source={require('./assets/donate-qr.png')} style={{ width: 200, height: 200 }} />
        </View>
        <Text style={[s.small, { marginTop: 10 }]}>Adres ({DONATE_TOKEN} · {DONATE_NETWORK}):</Text>
        <Text selectable style={{ color: C.text, fontWeight: '700', fontSize: 13, textAlign: 'center', marginTop: 4 }}>{DONATE_ADDRESS}</Text>
        <TouchableOpacity onPress={copy} style={[s.btn, { marginTop: 10, paddingHorizontal: 24 }]}><Text style={s.btnT}>Kopiuj adres</Text></TouchableOpacity>
        {copied ? <Text style={[s.small, { color: C.up }]}>{copied}</Text> : null}
      </View>
      <View style={[s.box, { borderColor: C.warn, marginTop: 10 }]}>
        <Text style={{ color: C.warn, fontWeight: '800' }}>⚠ Ważne przed wysłaniem</Text>
        <Text style={s.li}>• Wysyłaj wyłącznie <Text style={{ fontWeight: '800' }}>{DONATE_TOKEN}</Text> w sieci <Text style={{ fontWeight: '800' }}>{DONATE_NETWORK}</Text>.</Text>
        <Text style={s.li}>• Inny token lub inna sieć (np. Ethereum, Tron) = ryzyko bezpowrotnej utraty środków.</Text>
        <Text style={s.li}>• Do opłaty za przelew potrzebujesz odrobiny BNB w portfelu (zwykle kilka groszy).</Text>
      </View>
      <Text style={[s.small, { marginTop: 10 }]}>Wsparcie jest całkowicie dobrowolne. Nie daje dodatkowych funkcji ani usług i nie jest zapłatą za porady – wszystkie treści pozostają darmowe dla każdego.</Text>
    </View>
  );
}

function Guide() {
  // jedna strona naraz: przesuń palcem w bok albo użyj strzałek; strona wjeżdża z boku
  const [page, setPage] = useState(0);
  const n = GUIDE.length;
  const anim = useRef(new Animated.Value(0)).current;
  const touch = useRef(null), topRef = useRef(null);
  const go = (i, dir, toTop) => {
    const k = Math.max(0, Math.min(n - 1, i)); if (k === page) return;
    setPage(k); anim.setValue((dir || (k > page ? 1 : -1)) * 60);
    Animated.timing(anim, { toValue: 0, duration: 220, useNativeDriver: Platform.OS !== 'web' }).start();
    if (toTop && Platform.OS === 'web') { try { topRef.current && topRef.current.scrollIntoView && topRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { } }
  };
  const onStart = e => { const t = e.nativeEvent.touches ? e.nativeEvent.touches[0] : e.nativeEvent; touch.current = t ? [t.pageX, t.pageY] : null; };
  const onEnd = e => {
    const t = e.nativeEvent.changedTouches ? e.nativeEvent.changedTouches[0] : e.nativeEvent; const st = touch.current; touch.current = null;
    if (!st || !t) return; const dx = t.pageX - st[0], dy = t.pageY - st[1];
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(page + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1);
  };
  const [t, body] = GUIDE[page];
  const opacity = anim.interpolate({ inputRange: [-60, 0, 60], outputRange: [0.2, 1, 0.2] });
  return (
    <View>
      <Text style={s.h2}>📘 Poradnik – zacznij tutaj</Text>
      <Text style={s.small}>Wszystko, co musisz wiedzieć, w 2 minuty. Przesuń w bok albo użyj strzałek.</Text>
      <View ref={topRef} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 }}>
        <TouchableOpacity onPress={() => go(page - 1)} disabled={page === 0} style={[s.chip, { opacity: page === 0 ? 0.35 : 1 }]}><Text style={s.chipTxt}>← Wstecz</Text></TouchableOpacity>
        <Text style={{ color: C.accent, fontWeight: '800' }}>{page + 1} / {n}</Text>
        <TouchableOpacity onPress={() => go(page + 1)} disabled={page === n - 1} style={[s.chip, { opacity: page === n - 1 ? 0.35 : 1 }]}><Text style={s.chipTxt}>Dalej →</Text></TouchableOpacity>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 5, marginTop: 10 }}>
        {GUIDE.map((_, i) => <TouchableOpacity key={i} onPress={() => go(i)} hitSlop={{ top: 8, bottom: 8, left: 3, right: 3 }}><View style={{ width: i === page ? 18 : 7, height: 7, borderRadius: 4, backgroundColor: i === page ? C.accent : C.mute, opacity: i === page ? 1 : 0.45 }} /></TouchableOpacity>)}
      </View>
      <Animated.View onTouchStart={onStart} onTouchEnd={onEnd} style={{ transform: [{ translateX: anim }], opacity }}>
        <View style={[s.card, { minHeight: 300, borderColor: C.accent }]}>
          <Text style={{ color: C.text, fontWeight: '900', fontSize: 20, marginBottom: 10 }}>{t}</Text>
          {body.map(([h, x]) => <View key={h} style={{ marginTop: 10 }}><Text style={{ color: C.text, fontWeight: '800', fontSize: 14 }}>{h}</Text><Text style={[s.li, { marginTop: 2 }]}>{x}</Text></View>)}
          {page < n - 1 ? <TouchableOpacity onPress={() => go(page + 1, 1, true)} style={{ marginTop: 14, alignSelf: 'flex-end' }}><Text style={{ color: C.accent, fontWeight: '800' }}>Dalej: {GUIDE[page + 1][0]} →</Text></TouchableOpacity> : null}
        </View>
      </Animated.View>
      <Text style={[s.small, { marginTop: 14, fontWeight: '700' }]}>Wszystkie tematy</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {GUIDE.map(([tt], i) => <TouchableOpacity key={tt} onPress={() => go(i, 0, true)} style={[s.chip, i === page && { borderColor: C.accent }]}><Text style={[s.chipTxt, i === page && { color: C.accent }]}>{tt}</Text></TouchableOpacity>)}
      </View>
    </View>
  );
}

// ---------- Wiersz TOP 10 ----------
// Status scenariusza z ceną na żywo: czy od skanu cena już doszła do celu albo stopu
function liveStatus(row) {
  const { coin, d, a } = row;
  if (!d || !a || !coin || !coin.live || !(coin.price > 0)) return 'active';
  const p = coin.price, L = d.dir === 'LONG';
  if (L ? p >= d.target : p <= d.target) return 'target';
  if (L ? p <= d.stop : p >= d.stop) return 'stop';
  return 'active';
}
const H_HOURS = { '1h': 24, '4h': 72, '7dd': 168, '1d': 336, '30d': 720 };
const fmtDT = t => { try { const d = new Date(t); return d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
const fmtHM = t => { try { return new Date(t).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
// Na górze pulpitu: najlepsze zielone scenariusze teraz (ze wszystkich horyzontów)
function GreenHero({ greenRows, onPick }) {
  const [more, setMore] = useState(false);
  const all = HORIZONS.flatMap(([k, t]) => (greenRows[k] || []).map(r => ({ ...r, k, t }))).sort((a, b) => b.d.p - a.d.p);
  return (
    <View style={[s.card, { borderColor: all.length ? C.up + '88' : C.line }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: all.length ? C.up : C.mute }} />
        <Text style={{ color: C.text, fontSize: 17, fontWeight: '800', flex: 1 }}>Zielone teraz: {all.length}</Text>
        {all.length > 3 ? (
          <TouchableOpacity onPress={() => setMore(!more)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={{ color: C.accent, fontWeight: '700' }}>{more ? 'Zwiń' : `Wszystkie (${all.length})`}</Text>
            <Ionicons name={more ? 'chevron-up' : 'chevron-down'} size={16} color={C.accent} />
          </TouchableOpacity>
        ) : null}
      </View>
      {!all.length ? <Text style={s.small}>Teraz nic nie spełnia zasad na 7 ani 14 dni. Przy dłuższych horyzontach to normalne. Nowy skan co godzinę.</Text> : null}
      {(more ? all : all.slice(0, 3)).map(r => {
        const lg = r.d.dir === 'LONG';
        return (
          <TouchableOpacity key={r.k + r.coin.ex + r.coin.sym} onPress={() => onPick(r.coin, r.k)} activeOpacity={0.7} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: (lg ? C.up : C.down) + '26' }}>
              <Text style={{ color: lg ? C.up : C.down, fontWeight: '800', fontSize: 13 }}>{r.coin.base.slice(0, 3)}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: C.text, fontSize: 16, fontWeight: '700' }}>{r.coin.base} <Text style={{ color: lg ? C.up : C.down, fontSize: 13 }}>{lg ? '▲ LONG' : '▼ SHORT'}</Text></Text>
              <Text style={s.meta}>{r.t} · cel {sgn(r.d.movePct)} · stop {sgn(r.d.stopPct)}</Text>
            </View>
            <Text style={{ color: C.text, fontSize: 18, fontWeight: '800' }}>{pct0(r.d.p)}</Text>
            <Ionicons name="chevron-forward" size={16} color={C.mute} />
          </TouchableOpacity>
        );
      })}
    </View>
  );
}
function TopRow({ rank, row, horizonTxt, onPress, scanAt }) {
  const { coin, d } = row;
  const st = liveStatus(row);
  const dim = st !== 'active' || d.weak || d.tooWide || E.isExtreme(coin) || E.isIlliquid(coin) || !!(row.a && row.a.regime);
  const col = dim ? C.mute : dirColor(d.dir);
  const tile = (lbl, val, c) => (
    <View style={s.tile}><Text style={s.tileL}>{lbl}</Text><Text style={[s.tileV, { color: c }]}>{val}</Text></View>
  );
  return (
    <TouchableOpacity activeOpacity={0.85} onPress={onPress} style={[s.card, dim && { opacity: 0.75 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={[s.avatar, { backgroundColor: col + '22' }]}>
          <Text style={[s.avatarT, { color: col }]}>{coin.base.slice(0, 2)}</Text>
          <View style={s.avatarRank}><Text style={s.avatarRankT}>{rank}</Text></View>
        </View>
        <View style={{ flex: 1, minWidth: 0, marginHorizontal: 12 }}>
          <Text style={s.sym} numberOfLines={1}>{coin.base}</Text>
          <Text style={[s.meta, { marginTop: 2 }]}>{fmtPrice(coin.price)} $ · <Text style={{ color: coin.chg >= 0 ? C.up : C.down, fontWeight: '700' }}>{sgn(coin.chg)}</Text> 24h</Text>
        </View>
        <View style={{ alignItems: 'flex-end', flexShrink: 0 }}>
          <View style={[s.dirPill, { backgroundColor: col + '26' }]}><Text style={[s.dirPillT, { color: col }]}>{d.dir}</Text></View>
          <Text style={[s.bigPct, { color: col }]}>{pct0(d.p)}</Text>
        </View>
      </View>
      {st === 'active' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: C.up }} />
          <Text style={[s.meta, { color: C.text, fontWeight: '700' }]}>Aktywny</Text>
          <Text style={s.meta}>{scanAt ? `· skan ${fmtHM(scanAt)} · ważny do ${fmtDT(new Date(scanAt).getTime() + (H_HOURS[row.iv] || 24) * 3600e3)}` : ''}</Text>
        </View>
      ) : (
        <View style={[s.box, { marginTop: 10, borderColor: st === 'stop' ? C.down : C.up, backgroundColor: (st === 'stop' ? C.down : C.up) + '1f' }]}>
          <Text style={{ color: st === 'stop' ? C.down : C.up, fontWeight: '800' }}>{st === 'stop' ? '✗ Cena przekroczyła już stop' : '✓ Cena doszła już do celu'}</Text>
          <Text style={s.small}>Scenariusz z ostatniego skanu jest nieaktualny – nie traktuj go jako aktywnego. Wynik pojawi się w zakładce Wyniki; nowy skan za mniej niż godzinę.</Text>
        </View>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', rowGap: 4, marginTop: 10 }}>
        <CatBadge coin={coin} /><ExBadges coin={coin} /><ExtremeBadge coin={coin} /><LiquidityBadge coin={coin} /><RegimeBadge a={row.a} /><BtcBadge dir={d.dir} h={horizonTxt} />
      </View>
      <View style={{ marginTop: 12 }}><Sparkline data={coin.spark} h={40} label="cena · ostatnie 48 godz." /></View>
      {d.tooWide ? null : (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
          {tile('Cel', sgn(d.movePct), C.up)}{tile('Stop', sgn(d.stopPct), C.down)}{tile('Czas', horizonTxt, C.text)}
        </View>
      )}
      {d.auto && !d.tooWide ? <Text style={[s.meta, { color: C.accent, fontWeight: '700', marginTop: 6 }]}>Układ {E.MODE_RR[d.mode]}</Text> : null}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }}>
        <Text style={s.meta}>normalnie {pct0(d.hist)}{d.hiHit !== null && d.hiN >= 20 ? ` · trafność ${pct0(d.hiHit)}` : ''}</Text>
        {d.weak
          ? <Text style={[s.meta, { color: C.warn }]}>{weakShort(E.weakWhy(d))}</Text>
          : aboveBE(d) ? <Text style={[s.meta, { color: C.up, fontWeight: '700' }]}>✓ powyżej progu {pct0(breakEven(d))}</Text>
            : <Text style={s.meta}>{d.p >= breakEven(d) - 0.005 ? 'na granicy progu' : 'poniżej progu'} {pct0(breakEven(d))}</Text>}
      </View>
      <VerdictBox d={d} coin={coin} a={row.a} compact />
      {row.tier !== undefined ? (() => { const rr = E.rankReason(row); return <View style={[s.reason, { backgroundColor: (rr.good ? C.accent : C.mute) + '1f' }]}><Text style={[s.meta, { color: rr.good ? C.accent : C.mute, fontWeight: '700' }]}>{rr.text}</Text></View>; })() : null}
    </TouchableOpacity>
  );
}

// ---------- Wykres scenariusza w szczegółach coina (świece z giełdy + cel/stop na czas scenariusza) ----------
const HZ_H = { '1h': 24, '4h': 72, '7dd': 168, '1d': 336 }, BAR_H = { '1h': 1, '4h': 4, '7dd': 24, '1d': 24 };
function ScenarioChart({ coin, iv, a, mode }) {
  const L = E.dirOf(a, mode, 'long'), S = E.dirOf(a, mode, 'short');
  const first = L.weak === S.weak ? (L.p >= S.p ? 'LONG' : 'SHORT') : (L.weak ? 'SHORT' : 'LONG');
  const [side, setSide] = useState(first);
  // po zmianie horyzontu / coina wykres wraca do kierunku z karty scenariusza (wcześniej zostawał stary kierunek)
  useEffect(() => { setSide(first); }, [iv, coin.ex, coin.sym, first]);
  const [k, setK] = useState(null); const [err, setErr] = useState(false); const [w, setW] = useState(0);
  // świece: najpierw z danych skanu (48 świec 1h – działa dla każdej giełdy, także w przeglądarce), inaczej prosto z giełdy
  const srv = coin.ohlc && coin.spark && coin.ohlc.h && coin.ohlc.h.length === coin.spark.length && coin.spark.length > 20;
  const barIv = srv ? '1h' : (a.src || iv);
  useEffect(() => {
    let alive = true; setErr(false);
    if (srv) { setK({ o: coin.ohlc.o, h: coin.ohlc.h, l: coin.ohlc.l, c: coin.spark }); return () => { alive = false; }; }
    setK(null);
    X.getKlines(coin.ex, coin.sym, barIv, 200).then(x => { if (alive) { if (x && x.c && x.c.length > 20) setK(x); else setErr(true); } }).catch(() => alive && setErr(true));
    return () => { alive = false; };
  }, [coin.ex, coin.sym, barIv, srv]);
  const d = side === 'LONG' ? L : S;
  if (d.tooWide) return null;
  const H = 320, PR = 80, N = 48, HB = Math.max(6, Math.round((HZ_H[iv] || 24) / (BAR_H[barIv] || 1)));
  const body = () => {
    if (err) return <Text style={[s.small, { textAlign: 'center', marginTop: 40 }]}>Nie udało się pobrać świec z giełdy.</Text>;
    if (!k || !w) return <Text style={[s.small, { textAlign: 'center', marginTop: 40 }]}>Ładowanie wykresu…</Text>;
    const n0 = Math.max(0, k.c.length - N), idx = []; for (let i = n0; i < k.c.length; i++) idx.push(i);
    const now = k.c[k.c.length - 1];
    // strefy liczone od ceny, przy której policzono scenariusz (skan); linia przerywana = cena teraz
    const base = a.price > 0 ? a.price : now;
    // skala: cel, stop, cena teraz i ostatnie 24 świece + zapas na napisy (starsze, dalekie świece mogą wyjść poza wykres)
    const rec = idx.slice(-24);
    let lo = Math.min(d.stop, d.target, now, base, ...rec.map(i => k.l[i])), hi = Math.max(d.stop, d.target, now, base, ...rec.map(i => k.h[i]));
    const span0 = hi - lo; lo -= span0 * 0.2; hi += span0 * 0.2;
    // strefy min. ok. 25% wysokości, ale ostatnie 24 świece zawsze w całości widoczne (wyjść poza kadr mogą tylko starsze, dalekie świece)
    const zLo = Math.min(d.stop, d.target, now), zHi = Math.max(d.stop, d.target, now), zSpan = zHi - zLo;
    if (zSpan > 0 && zSpan / (hi - lo) < 0.25) {
      const rLo = Math.min(zLo, ...rec.map(i => k.l[i])), rHi = Math.max(zHi, ...rec.map(i => k.h[i]));
      const need = Math.max(zSpan / 0.25, (rHi - rLo) * 1.25), mid2 = (rLo + rHi) / 2;
      if (need < hi - lo) { lo = mid2 - need / 2; hi = mid2 + need / 2; }
    }
    const plotW = w - PR, histW = plotW * 0.6, futW = plotW - histW, cw = histW / idx.length;
    const Y = v => (hi - v) / (hi - lo) * H, xNow = histW;
    const box = (y1, y2, col) => ({ position: 'absolute', left: xNow, width: futW, top: Math.min(Y(y1), Y(y2)), height: Math.max(2, Math.abs(Y(y1) - Y(y2))), backgroundColor: col + '30' });
    const hline = (v, col, dashed) => <View style={{ position: 'absolute', left: dashed ? 0 : xNow, width: dashed ? plotW : futW, top: Y(v), borderTopWidth: 2, borderTopColor: col, borderStyle: dashed ? 'dashed' : 'solid' }} />;
    // etykiety po prawej: rozsunięte, żeby się nie nakładały
    const tags = [[d.target, C.up, `${d.dir === 'LONG' ? 'TP' : 'TP'} ${sgn(d.movePct)}`], [now, C.text, fmtPrice(now)], [d.stop, C.down, `SL ${sgn(d.stopPct)}`]]
      .map(([v, col, txt]) => ({ y: Y(v), col, txt })).sort((p, q) => p.y - q.y);
    for (let i = 1; i < tags.length; i++) if (tags[i].y - tags[i - 1].y < 26) tags[i].y = tags[i - 1].y + 26;
    // procenty: w strefie, a gdy strefa za niska – nad celem / pod stopem
    const tY = Y(d.target), sY = Y(d.stop), nY = Y(base), tUp = tY < nY;
    const clampL = v => Math.max(0, Math.min(H - 40, v));
    const tLbl = clampL(Math.abs(tY - nY) > 48 ? (tY + nY) / 2 - 18 : tUp ? tY - 42 : tY + 6);
    const sLbl = clampL(Math.abs(sY - nY) > 48 ? (sY + nY) / 2 - 18 : tUp ? sY + 6 : sY - 42);
    return (
      <View style={{ height: H, overflow: 'hidden' }}>
        <View style={box(base, d.target, C.up)} /><View style={box(base, d.stop, C.down)} />
        {idx.map((i, j) => {
          const o = k.o[i], c = k.c[i], col = c >= o ? C.up : C.down, x = j * cw;
          return (
            <View key={i}>
              <View style={{ position: 'absolute', left: x + cw / 2 - 0.5, width: 1, top: Y(k.h[i]), height: Math.max(1, Y(k.l[i]) - Y(k.h[i])), backgroundColor: col }} />
              <View style={{ position: 'absolute', left: x + cw * 0.15, width: Math.max(1, cw * 0.7), top: Y(Math.max(o, c)), height: Math.max(1, Math.abs(Y(o) - Y(c))), backgroundColor: col }} />
            </View>
          );
        })}
        <View style={{ position: 'absolute', left: xNow, top: 0, bottom: 0, borderLeftWidth: 1, borderLeftColor: C.mute, borderStyle: 'dashed' }} />
        {hline(d.target, C.up)}{hline(d.stop, C.down)}{hline(now, C.text, true)}
        <View style={{ position: 'absolute', left: xNow, width: futW, top: tLbl, alignItems: 'center' }}>
          <Text style={{ color: C.up, fontWeight: '900', fontSize: 20 }}>{pct0(d.p)}</Text>
          <Text style={{ color: C.up, fontSize: 10, fontWeight: '700' }}>cel najpierw</Text>
        </View>
        <View style={{ position: 'absolute', left: xNow, width: futW, top: sLbl, alignItems: 'center' }}>
          <Text style={{ color: C.down, fontWeight: '900', fontSize: 20 }}>{pct0(1 - d.p)}</Text>
          <Text style={{ color: C.down, fontSize: 10, fontWeight: '700' }}>stop albo brak celu</Text>
        </View>
        {tags.map((g, i) => (
          <View key={i} style={{ position: 'absolute', right: 0, top: Math.min(H - 22, Math.max(0, g.y - 11)), width: PR - 6, height: 22, borderRadius: 11, backgroundColor: g.col, justifyContent: 'center', alignItems: 'center' }}>
            <Text style={{ color: C.bg, fontSize: 10, fontWeight: '900' }} numberOfLines={1}>{g.txt}</Text>
          </View>
        ))}
      </View>
    );
  };
  return (
    <View style={s.card}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>📈 Scenariusz na wykresie</Text>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {['LONG', 'SHORT'].map(x => (
            <TouchableOpacity key={x} onPress={() => setSide(x)} style={[s.dirPill, { backgroundColor: side === x ? dirColor(x) + '33' : C.card2 }]}>
              <Text style={[s.dirPillT, { color: side === x ? dirColor(x) : C.mute }]}>{x}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
      <Text style={[s.small, { marginBottom: 10 }]}>Szansa, że w ciągu {hzTxt(a.horizonTxt)} cena dojdzie najpierw do celu, a nie do stopu.</Text>
      <View onLayout={e => setW(e.nativeEvent.layout.width)}>{body()}</View>
      {k && a.price > 0 && Math.abs(k.c[k.c.length - 1] / a.price - 1) > 0.01 ? <Text style={[s.meta, { color: C.warn, marginTop: 4 }]}>Cena od wyliczenia scenariusza: {sgn((k.c[k.c.length - 1] / a.price - 1) * 100)} (strefy liczone od ceny ze skanu {fmtPrice(a.price)})</Text> : null}
      {w ? <View style={{ flexDirection: 'row', marginTop: 4, marginBottom: 8, width: w - PR }}>
        <Text style={[s.meta, { fontSize: 10, width: (w - PR) * 0.6, textAlign: 'right', paddingRight: 4 }]}>teraz</Text>
        <Text style={[s.meta, { fontSize: 10, flex: 1, textAlign: 'right' }]}>+{hzTxt(a.horizonTxt)}</Text>
      </View> : null}
      <Text style={[s.meta, { fontSize: 10 }]}>świece {barIv} · {coin.ex === 'bingx' ? 'BingX' : coin.ex === 'okx' ? 'OKX' : coin.ex === 'bybit' ? 'Bybit' : 'Binance'} · strefy pokazują cel i stop na czas scenariusza</Text>
    </View>
  );
}

// Karta jednego scenariusza w szczegółach
function ScenarioCard({ coin, d, iv, horizonTxt }) {
  const col = d.weak ? C.mute : dirColor(d.dir);
  return (
    <View style={[s.card, { borderColor: col }]}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
        <Text style={{ color: col, fontSize: 24, fontWeight: '900' }}>{d.dir}</Text>
        <Text style={{ color: col, fontSize: 24, fontWeight: '900' }}>{pct1(d.p)}</Text>
        {aboveBE(d) ? <Text style={{ color: C.up, fontWeight: '700' }}>✓ powyżej progu</Text> : null}
      </View>
      {btcAgainst(d.dir, horizonTxt) ? <Text style={[s.small, { color: C.warn, fontWeight: '700' }]}>⚠️ Pod prąd BTC: {d.dir === 'SHORT' ? 'BTC jest w trendzie wzrostowym, a to SHORT' : 'BTC jest w trendzie spadkowym, a to LONG'}. Takie scenariusze trafiają u nas rzadziej – sprawdź „Względem trendu BTC” w zakładce Wyniki.</Text> : null}
      <Text style={s.li}>Cel: {fmtPrice(d.target)} ({sgn(d.movePct)}) · Stop: {fmtPrice(d.stop)} ({sgn(d.stopPct)}) · w {horizonTxt}</Text>
      {['1h', '7dd', '1d'].includes(iv) ? <Text style={[s.small, { color: C.up }]}>Ciągnięcie zysku: po dojściu do celu nie zamykaj całości – przesuń stop 1R za ceną i pozwól zyskowi rosnąć. W teście na roku danych dawało to więcej niż stały cel 2:1.</Text> : null}
      <Text style={s.small}>Przykład na każde 100 $ pozycji: cel <Text style={{ color: C.up }}>+{Math.abs(d.movePct).toFixed(2)} $</Text> · stop <Text style={{ color: C.down }}>−{Math.abs(d.stopPct).toFixed(2)} $</Text> (układ {E.MODE_RR[d.mode]})</Text>
      <Text style={s.small}>Normalnie {coin.base} robi taki ruch w {pct0(d.hist)} przypadków – teraz {d.p >= d.hist ? 'częściej' : 'rzadziej'} o {Math.abs((d.p - d.hist) * 100).toFixed(1)} pkt proc. Próg opłacalności: {pct0(breakEven(d))}.</Text>
      {!d.weak && d.hiHit !== null && d.hiN >= 20
        ? <Text style={s.small}>Test na historii: gdy model dawał {d.mode === 'safe' ? '≥65%' : d.mode === 'big' ? '≥40%' : 'mocny sygnał'}, trafiał w {pct1(d.hiHit)} przypadków ({d.hiN} razy w ostatnich {d.nVal} świecach).</Text>
        : null}
      {d.weak ? <Text style={[s.small, { color: C.warn }]}>{weakShort(E.weakWhy(d))}</Text> : null}
    </View>
  );
}

// Karta „Zmiana trendu” – szansa, że cena przetnie średnią EMA50 w drugą stronę
const violet = () => C.violet;
function TrendCard({ a, coin }) {
  const [open, setOpen] = useState(false);
  const b = a.brk; if (!b) return null;
  const help = open ? (
    <Text style={[s.small, { color: C.text, marginTop: 6 }]}>
      Średnia krocząca (EMA 50) działa jak „linia trendu”: cena nad nią = trend wzrostowy, pod nią = spadkowy. Przełamanie trendu to zamknięcie świecy po drugiej stronie tej linii. Średnia nie stoi w miejscu – co świecę przesuwa się w stronę ceny. Po mocnym wzroście, gdy cena zaczyna stać w miejscu, średnia szybko ją dogania i przełamanie następuje bez dużego spadku. Dlatego wysoka szansa na przełamanie NIE oznacza wysokiej szansy na SHORT – częściej oznacza po prostu, że trend słabnie i cena przestaje uciekać od średniej.{'\n\n'}
      Procent pokazuje, jak często w historii {coin.base} – w podobnym układzie wykresu – dochodziło do takiego przełamania w podanym czasie. „Normalnie” to średnia dla wszystkich sytuacji z tym samym trendem.{'\n\n'}
      Przełamanie nie znaczy, że cena potem pójdzie dalej w nową stronę – to sygnał, że dotychczasowy trend słabnie. Często po nim cena wraca do średniej i „testuje” ją jeszcze raz.
    </Text>
  ) : null;
  const toggle = <TouchableOpacity onPress={() => setOpen(!open)}><Text style={{ color: C.accent, fontSize: 12 }}>{open ? 'Zwiń' : 'Co to znaczy?'}</Text></TouchableOpacity>;
  if (!b.side) return (
    <View style={[s.card, { borderColor: C.line }]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={{ color: C.text, fontWeight: '800' }}>🔄 Zmiana trendu</Text>{toggle}
      </View>
      <Text style={s.small}>Brak wyraźnego trendu – cena jest blisko swojej średniej, więc nie ma czego przełamywać.</Text>
      {help}
    </View>
  );
  const up = b.side === 'up';
  const dist = (b.level / a.price - 1) * 100;
  const why = b.p === null ? null : E.weakWhy(b);
  const col = b.p === null || b.weak ? C.mute : violet();
  return (
    <View style={[s.card, { borderColor: col }]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>🔄 Zmiana trendu</Text>
        <Text style={{ color: col, fontWeight: '900', fontSize: 22 }}>{b.p === null ? '–' : pct0(b.p)}</Text>
      </View>
      <Text style={[s.li, { marginTop: 2 }]}>Trend teraz: <Text style={{ color: up ? C.up : C.down, fontWeight: '700' }}>{up ? '↗ wzrostowy' : '↘ spadkowy'}</Text></Text>
      {b.p !== null ? (
        <View style={{ height: 8, backgroundColor: C.line, borderRadius: 4, marginVertical: 8 }}>
          <View style={{ width: `${Math.max(2, b.p * 100)}%`, height: 8, borderRadius: 4, backgroundColor: col }} />
          {b.prior !== null ? <View style={{ position: 'absolute', left: `${b.prior * 100}%`, top: -3, width: 2, height: 14, backgroundColor: C.text, opacity: 0.7 }} /> : null}
        </View>
      ) : null}
      <Text style={s.small}>
        {b.p === null ? 'Za mało podobnych sytuacji w historii coina, żeby policzyć szansę. ' : 'Szansa, że '}
        {b.p === null ? '' : <>w ciągu {hzTxt(a.horizonTxt)} cena zamknie się <Text style={{ color: C.text, fontWeight: '700' }}>{up ? 'pod' : 'nad'} swoją średnią</Text> – czyli trend {up ? 'wzrostowy' : 'spadkowy'} zostanie przełamany. Średnia jest teraz na {fmtPrice(b.level)} ({sgn(dist)}), ale <Text style={{ color: C.text, fontWeight: '700' }}>przesuwa się za ceną</Text>{Math.abs(dist) > 5 ? ` – gdy cena ${up ? 'przestaje rosnąć' : 'przestaje spadać'}, średnia ją dogania, więc do przełamania nie jest potrzebny ruch o ${Math.abs(dist).toFixed(0)}%` : ''}.</>}
      </Text>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
        <Text style={[s.small, why ? { color: C.warn } : null]}>
          {b.p !== null && b.prior !== null ? `normalnie ${pct0(b.prior)} = kreska na pasku` : ''}{why ? ` · ${why === 'short' ? '⚠ za młody coin' : '⚠ wykres nic tu nie mówi'}` : ''}
        </Text>
        {toggle}
      </View>
      {help}
    </View>
  );
}

// ---------- Szczegóły coina ----------
// Czytelny opis błędu pobierania (np. chińskie komunikaty BingX)
const errText = e => (/^Za młody/.test(e) ? e : /[\u4e00-\u9fff]|limit|frequen|later|ograniczył/i.test(e)
  ? 'Giełda chwilowo nie oddała danych dla tego horyzontu (limit zapytań). Dane pojawią się po kolejnym skanie – zwykle w ciągu godziny. Sprawdź też inne horyzonty.'
  : e);
// Linki: …/#coin=ENS&h=3d otwiera kartę coina na danym horyzoncie (np. link z rolki)
const H_TO_LINK = { '1h': '24h', '4h': '3d', '7dd': '7d', '1d': '14d', '30d': '30d' };
const LINK_TO_H = { '24h': '7dd', '3d': '7dd', '7d': '7dd', '14d': '1d', '30d': '1d', '1h': '7dd', '4h': '7dd', '1d': '1d' };
const setHash = h => { try { if (Platform.OS === 'web' && typeof history !== 'undefined') history.replaceState(null, '', h ? '#' + h : location.pathname + location.search); } catch (e) { } };
const readCoinLink = () => { try { const m = location.hash.match(/coin=([A-Za-z0-9]+)/); if (!m) return null; const h = (location.hash.match(/[&#]h=([0-9a-z]+)/) || [])[1]; return { base: m[1].toUpperCase(), iv: LINK_TO_H[h] || null }; } catch (e) { return null; } };
function ShareBtn({ coin, iv }) {
  const [done, setDone] = useState(false);
  if (Platform.OS !== 'web') return null;
  const share = async () => {
    const url = location.origin + location.pathname + `#coin=${coin.base}&h=${H_TO_LINK[iv] || '14d'}`;
    try { if (navigator.share) { await navigator.share({ title: `${coin.base} · tradingjam`, url }); return; } } catch (e) { return; }
    try { await navigator.clipboard.writeText(url); setDone(true); setTimeout(() => setDone(false), 2000); } catch (e) { }
  };
  return (
    <TouchableOpacity onPress={share} activeOpacity={0.8} accessibilityLabel="Udostępnij" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 34, borderRadius: 17, backgroundColor: C.card2 }}>
      <Ionicons name={done ? 'checkmark' : 'share-outline'} size={17} color={C.text} />
      <Text style={{ color: C.text, fontWeight: '700', fontSize: 13 }}>{done ? 'Link skopiowany' : 'Udostępnij'}</Text>
    </TouchableOpacity>
  );
}
function Detail({ coin, iv0, mode0, onBack }) {
  const [iv, setIv] = useState(iv0);
  useEffect(() => { setHash(`coin=${coin.base}&h=${H_TO_LINK[iv] || '14d'}`); }, [coin.base, iv]);
  const a = coin.res[iv];
  // Od 9.12.2026 tylko układ 2:1 (jedyny sprawdzony w wynikach na żywo i w botach)
  const mode = 'big';
  const ok = a && !a.error && (mode === 'equal' || a[mode]);
  // kolejność: horyzont → ile możesz zarobić → podsumowanie → wykres → LONG/SHORT → pozostałe informacje
  const controls = (
    <>
      <Text style={s.label}>Horyzont</Text>
      <Chips items={HORIZONS} value={iv} onChange={setIv} />
      <Text style={s.small}>{HORIZON_INFO[iv]}</Text>
    </>
  );
  return (
    <ScrollView contentContainerStyle={s.page}>
      <TouchableOpacity onPress={onBack} style={{ marginBottom: 10 }}><Text style={{ color: C.accent, fontSize: 16 }}>‹ Wróć</Text></TouchableOpacity>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text style={s.title}>{coin.base}</Text><ShareBtn coin={coin} iv={iv} /><CatBadge coin={coin} /><ExBadges coin={coin} /><ExtremeBadge coin={coin} /><LiquidityBadge coin={coin} /><RegimeBadge a={a && !a.error ? a : null} />
      </View>
      <Text style={s.small}>{fmtPrice(coin.price)} $ · 24h <Text style={{ color: coin.chg >= 0 ? C.up : C.down }}>{sgn(coin.chg)}</Text> · wol. {fmtVol(coin.qv)}</Text>
      {E.isExtreme(coin) ? (
        <View style={[s.box, { borderColor: C.warn, marginTop: 8 }]}>
          <Text style={{ color: C.warn, fontWeight: '800' }}>⚡ Ekstremalny ruch: {sgn(coin.chg)} w 24h</Text>
          <Text style={[s.small, { color: C.text }]}>Przy takim pumpie/dumpie historia coina słabo opisuje sytuację. Procenty poniżej traktuj bardzo ostrożnie – ryzyko jest wyjątkowo wysokie.</Text>
        </View>
      ) : null}
      {controls}
      {!ok ? <View><Text style={[s.small, { marginTop: 12 }]}>{a && a.error ? errText(a.error) : 'Brak danych dla tego trybu – poczekaj na kolejny skan.'}</Text><View style={{ marginVertical: 12 }}><Sparkline data={coin.spark} h={56} label="cena · ostatnie 48 godz." /></View></View> : (
        <View>
          <VerdictBox d={E.dirOf(a, mode)} coin={coin} a={a} />
          <ScenarioChart coin={coin} iv={iv} a={a} mode={mode} />
          <Text style={s.h3}>Scenariusze na {hzTxt(a.horizonTxt)}</Text>
          {a.src ? <Text style={s.small}>{coin.base} jest młodym coinem (za mało dłuższych świec), więc prognoza {hzTxt(a.horizonTxt)} jest liczona ze świec {a.src === '1h' ? '1-godzinnych' : '4-godzinnych'}.</Text> : null}
          {(() => {
            const L = E.dirOf(a, mode, 'long'), S = E.dirOf(a, mode, 'short');
            if (L.tooWide || S.tooWide) return null;
            const first = L.weak === S.weak ? (L.p >= S.p ? 'L' : 'S') : (L.weak ? 'S' : 'L');
            const cards = [<ScenarioCard key="L" coin={coin} d={L} iv={iv} horizonTxt={hzTxt(a.horizonTxt)} />, <ScenarioCard key="S" coin={coin} d={S} iv={iv} horizonTxt={hzTxt(a.horizonTxt)} />];
            return first === 'L' ? cards : cards.reverse();
          })()}
          {coin.funding !== undefined && coin.funding !== null ? (
            <Text style={s.small}>Funding (BingX): {(coin.funding * 100).toFixed(4)}% – {coin.funding > 0.0001 ? 'przewaga longów (longi płacą shortom)' : coin.funding < -0.0001 ? 'przewaga shortów (shorty płacą longom)' : 'równowaga'}</Text>
          ) : null}
          {(coin.exs || []).length > 1 ? <Text style={s.small}>Dostępny na: {coin.exs.map(e => (EX[e] || [e])[0]).join(', ')} · analiza z {(EX[coin.ex] || [coin.ex])[0]}</Text> : null}
          {E.dirOf(a, mode).tooWide ? null : <MismatchNote coin={coin} a={a} mode={mode} />}
          <RegimeNote coin={coin} a={a} />
          {(() => {
            const L = E.dirOf(a, mode, 'long'), S = E.dirOf(a, mode, 'short');
            const wl = E.weakWhy(L), ws = E.weakWhy(S);
            if (L.tooWide || S.tooWide) return null;
            return wl && wl === ws && wl === 'short' ? <WeakNote coin={coin} why={wl} n={a.nTrain} />
              : <>{wl ? <WeakNote coin={coin} why={wl} sides="LONG" d={L} n={a.nTrain} /> : null}{ws ? <WeakNote coin={coin} why={ws} sides="SHORT" d={S} n={a.nTrain} /> : null}</>;
          })()}
          <TrendCard a={a} coin={coin} />
          {mode === 'equal' ? (
            <ProbBar label="Konsolidacja (żaden poziom)" p={a.probs.side} color={C.side} sub={`historycznie ${pct0(a.prior.side)}`} />
          ) : null}

          {E.dirOf(a, mode).tooWide ? null : <RiskExample d={E.dirOf(a, mode)} />}

          <Text style={s.h3}>Jak wygląda wykres ({a.label})</Text>
          {E.reasons(a.raw, coin.est).map((t, i) => <Text key={i} style={s.li}>• {t}</Text>)}
          <MaBox a={a} />
          <FactorsBox />
          {coin.est ? <Text style={s.small}>Ta giełda nie udostępnia wolumenu kupujących – presja jest szacowana z położenia zamknięcia w świecy.</Text> : null}
          <Text style={s.small}>Model wytrenowany na {a.nTrain} świecach {coin.base} ({a.label}), osobno dla każdego coina, interwału i kierunku.</Text>
        </View>
      )}
      <Text style={[s.small, { marginTop: 20 }]}>Procent = szansa, że cena w podanym czasie najpierw dojdzie do celu, a nie do stopu. Liczone z tego, jak kończyły się podobne układy wykresu w historii coina. Treść informacyjna i edukacyjna – nie stanowi porady inwestycyjnej, rekomendacji ani oferty. Wyniki historyczne nie gwarantują przyszłych wyników.</Text>
    </ScrollView>
  );
}

// ---------- Aplikacja ----------
function Consent({ onAccept }) {
  return (
    <SafeAreaView style={s.root}>
      <ScrollView contentContainerStyle={s.page}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}><Text style={s.title}>Zanim zaczniesz</Text><LangButton /></View>
        <Text style={[s.li, { marginTop: 12 }]}>TradingJam to narzędzie <Text style={{ fontWeight: '800' }}>statystyczne i edukacyjne</Text>. Pokazuje, jak w przeszłości kończyły się podobne układy wykresów kryptowalut.</Text>
        <Text style={s.li}>• To <Text style={{ fontWeight: '800' }}>nie jest</Text> porada inwestycyjna, doradztwo ani rekomendacja kupna czy sprzedaży.</Text>
        <Text style={s.li}>• Wyniki są takie same dla wszystkich i nie uwzględniają Twojej sytuacji finansowej.</Text>
        <Text style={s.li}>• Wyniki historyczne nie gwarantują przyszłych wyników.</Text>
        <Text style={s.li}>• Handel kryptoaktywami wiąże się z wysokim ryzykiem utraty całości środków.</Text>
        <Text style={s.li}>• Wszystkie decyzje podejmujesz samodzielnie i na własną odpowiedzialność.</Text>
        <TouchableOpacity onPress={onAccept} style={[s.btn, { marginTop: 20 }]}>
          <Text style={s.btnT}>Rozumiem i akceptuję</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}
const CONSENT_KEY = 'tj_consent_v1';
const readConsent = () => { try { return typeof localStorage !== 'undefined' && localStorage.getItem(CONSENT_KEY) === '1'; } catch (e) { return false; } };
const saveConsent = () => { try { if (typeof localStorage !== 'undefined') localStorage.setItem(CONSENT_KEY, '1'); } catch (e) { } };

// Język: wersja angielska (App.en.js) jest generowana z tego pliku przez scripts/make-en.js; przełącznik działa po zbudowaniu
const LANG = 'pl';
const LANG_NAMES = { en: 'EN', pl: 'PL', es: 'ES', zh: '中文', hi: 'हिन्दी' };
function LangButton() { return null; }
function LangPicker() {
  const list = globalThis.__tjLangs;
  if (!globalThis.__tjSetLang || !list) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {list.map(l => (
        <TouchableOpacity key={l} onPress={() => globalThis.__tjSetLang(l)} accessibilityLabel={'Language ' + l}
          style={{ paddingHorizontal: 12, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: LANG === l ? C.accent : C.card2 }}>
          <Text style={{ color: LANG === l ? C.bg : C.text, fontSize: 13, fontWeight: '800' }}>{LANG_NAMES[l] || l}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}
// ---------- Tła w stylu galerii (web: gradienty CSS; w aplikacji kolor bazowy) ----------
const WALL_KEY = 'tj_wall_v1';
const WALLS = [
  ['default', 'Domyślne', null, null, '#0b0f17'],
  // Pastel: białe tło z miękkimi plamami brzoskwini, mięty i lawendy
  ['pastel', 'Pastel', 'light', 'radial-gradient(70% 40% at 100% 0%, rgba(255,183,148,0.77) 0%, rgba(255,183,148,0) 70%), radial-gradient(70% 40% at 0% 50%, rgba(134,239,172,0.63) 0%, rgba(134,239,172,0) 70%), radial-gradient(80% 45% at 100% 100%, rgba(196,181,253,0.8) 0%, rgba(196,181,253,0) 70%), linear-gradient(180deg, #fdfbf8 0%, #f7f6fb 100%)', '#fbf9f9'],
];
// Kolory: [id, nazwa, motyw, tło] – rząd ciemnych i rząd jasnych
// Srebrny: delikatne, chłodne srebro z jasnym odblaskiem
WALLS.push(['pure', 'Biały', 'light', 'linear-gradient(180deg, #ffffff 0%, #f5f5f6 100%)', '#ffffff']);
WALLS.push(['silver', 'Srebrny', 'light', 'radial-gradient(120% 55% at 90% 0%, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0) 60%), radial-gradient(90% 50% at 0% 70%, rgba(161,161,170,0.35) 0%, rgba(161,161,170,0) 70%), linear-gradient(165deg, #f4f4f6 0%, #e2e4e8 50%, #cdd0d6 100%)', '#e2e4e8']);
const COLORS = [['navy', 'Granatowy', 'navy', 'default'], ['black', 'Czarny', 'black', 'default'], ['graphite', 'Grafitowy', 'graphite', 'default'], ['white', 'Biały', 'white', 'pure'], ['pastel', 'Pastel', 'white', 'pastel'], ['silver', 'Srebrny', 'white', 'silver']];
const readWall = () => { try { const w = localStorage.getItem(WALL_KEY); return WALLS.some(x => x[0] === w) ? w : 'default'; } catch (e) { return 'default'; } };
const wallCss = w => ({ backgroundImage: w[3], backgroundSize: w[5] || 'cover', backgroundPosition: w[6] || 'center', backgroundRepeat: w[5] && w[5].includes('px') ? 'repeat' : 'no-repeat' });
const wallStyle = id => {
  const w = WALLS.find(x => x[0] === id);
  if (!w || !w[3]) return null;
  return Platform.OS === 'web' ? { backgroundColor: w[4], ...wallCss(w), backgroundAttachment: 'fixed' } : { backgroundColor: w[4] };
};
function ColorCard({ c, on, onPress }) {
  const t = THEMES[c[2]], w = WALLS.find(x => x[0] === c[3]);
  const bg = w && w[3] ? (Platform.OS === 'web' ? { backgroundColor: w[4], ...wallCss(w) } : { backgroundColor: w[4] }) : { backgroundColor: t.bg };
  const light = !t.dark, dot = light ? 'rgba(60,60,80,0.25)' : 'rgba(255,255,255,0.22)';
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.85} style={{ width: '31%', alignItems: 'center', gap: 8 }}>
      <View style={{ width: '100%', padding: 2, borderRadius: 18, borderWidth: 2, borderColor: on ? C.accent : 'transparent' }}>
        <View style={[{ width: '100%', aspectRatio: 0.62, borderRadius: 14, overflow: 'hidden', padding: 6, justifyContent: 'space-between', borderWidth: 1, borderColor: C.line }, bg]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />
            <View style={{ width: 22, height: 8, borderRadius: 4, backgroundColor: dot }} />
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />
          </View>
          <View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 7 }}>
              {[0, 1, 2, 3].map(i => <View key={i} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dot }} />)}
            </View>
            <View style={{ height: 44, borderRadius: 8, backgroundColor: light ? '#ffffff' : t.card }} />
          </View>
        </View>
      </View>
      <Text style={{ color: on ? C.text : C.mute, fontSize: 12, fontWeight: on ? '700' : '500' }} numberOfLines={1}>{c[1]}</Text>
    </TouchableOpacity>
  );
}
function Gallery({ wall, onWall, theme, onTheme, onClose }) {
  const cur = COLORS.find(c => c[2] === theme && c[3] === wall) || COLORS.find(c => c[2] === theme && c[3] === 'default');
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
        <RoundBtn icon="close" label="Zamknij" onPress={onClose} />
        <Text style={{ flex: 1, textAlign: 'center', color: C.text, fontSize: 18, fontWeight: '700', marginRight: 46 }}>Wygląd</Text>
      </View>
      <Text style={{ color: C.text, fontSize: 20, fontWeight: '800', marginTop: 18 }}>Kolor</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 14, paddingVertical: 12 }}>
        {COLORS.map(c => <ColorCard key={c[0]} c={c} on={cur && cur[0] === c[0]} onPress={() => { onTheme(c[2]); onWall(c[3]); }} />)}
      </View>
      <Text style={{ color: C.text, fontSize: 20, fontWeight: '800', marginTop: 16 }}>Język</Text>
      <View style={{ marginTop: 12 }}><LangPicker /></View>
    </View>
  );
}
function ThemePicker({ value, onChange }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
      <LangButton />
      {Object.entries(THEMES).map(([k, t]) => (
        <TouchableOpacity key={k} onPress={() => onChange(k)} accessibilityLabel={`Motyw: ${t.name}`}
          style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: t.bg, borderWidth: value === k ? 2 : 1, borderColor: value === k ? C.accent : C.line, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.accent }} />
        </TouchableOpacity>
      ))}
    </View>
  );
}

// ---------- Historia wyników ----------
const HISTORY_URL = RESULTS_URL.replace('results.json', 'history.json');
const fmtDate = t => new Date(t).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const HISTORY2_URL = RESULTS_URL.replace('results.json', 'history2.json');
// 18.12.2026: scenariusze „Trend” (wybicie kanału 20 dni, świece dzienne) – historyT.json
const TREND_URL = RESULTS_URL.replace('results.json', 'historyT.json');
// 29.12.2026 (prośba Pawła): ROI każdej pozycji = zmiana ceny od wejścia w stronę scenariusza, w % (bez dźwigni)
// ceny z ostatniego skanu (do wyniku na żywo scenariuszy w grze)
let LIVE_PX = new Map();
const livePx = p => LIVE_PX.get(p.ex + '|' + p.sym) || LIVE_PX.get('*|' + p.base) || (p.last > 0 ? p.last : null);
const roiTxt = v => (typeof v === 'number' && isFinite(v) ? `ROI ${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%` : '');
const roiR = (r, price, stop) => (typeof r === 'number' && price > 0 && stop > 0 ? r * Math.abs(price - stop) / price * 100 : null);
const RULE_TXT = { A5: '🟢 z trendem rynku', A1: '⚪ samo wybicie' };
const T_HOW = { stop: '✗ stop', trail: '✓ ciągnięty zysk', channel: 'koniec trendu' };
function useTrend() {
  const [t, setT] = useState(null);
  useEffect(() => { if (!SERVER_ON) { setT({ items: [] }); return; } fetch(TREND_URL + '?t=' + Date.now()).then(r => (r.ok ? r.json() : null)).then(j => setT(j && Array.isArray(j.items) ? j : { items: [] })).catch(() => setT({ items: [] })); }, []);
  return t;
}
// karta scenariusza trendu w grze – wspólna dla TOP 10 i Wyników
const trendCur = p => (typeof p.cur === 'number' ? p.cur : 0);
function TrendOpenCard({ p, onPress }) {
  const cur = trendCur(p), col = cur > 0 ? C.up : C.accent, run = p.stop !== p.stop0 && (p.dir === 'LONG' ? p.stop > p.price : p.stop < p.price);
  return (
    <TouchableOpacity activeOpacity={onPress ? 0.7 : 1} disabled={!onPress} onPress={onPress || undefined} style={resCard(col)}>
      <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
        <Text style={{ color: C.text, fontWeight: '700' }}>{p.base} <Text style={{ color: dirColor(p.dir) }}>{p.dir}</Text> <Text style={s.meta}>· {RULE_TXT[p.rule]}{p.kr ? ' · Kraken' : ''}</Text></Text>
        <Text style={s.small}>od {fmtDate(p.t)} · wejście {fmtPrice(p.price)} · stop {fmtPrice(p.stop)}{p.rule === 'A5' ? ' (idzie za ceną)' : ''}</Text>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <View style={{ backgroundColor: col + '26', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
          <Text style={{ color: col, fontWeight: '900', fontSize: 12 }}>{run ? '📈 CIĄGNIE ZYSK' : '● W GRZE'}</Text>
        </View>
        <Text style={[s.meta, { color: cur >= 0 ? C.up : C.down }]}>{cur >= 0 ? '+' : '−'}{Math.abs(cur * 10).toFixed(2)} $ · {cur >= 0 ? '+' : ''}{cur}R</Text>
        <Text style={[s.meta, { color: cur >= 0 ? C.up : C.down, fontWeight: '700' }]}>{roiTxt(roiR(cur, p.price, p.stop0))}</Text>
      </View>
    </TouchableOpacity>
  );
}
function TrendList({ data, coins, onPick, dir }) {
  if (!data) return <View style={{ marginTop: 20 }}><ActivityIndicator color={C.accent} /></View>;
  const open = data.items.filter(p => p.status === 'open' && (dir === 'all' || p.dir.toLowerCase() === dir)).sort((a, b) => (a.rule === b.rule ? b.t - a.t : a.rule === 'A5' ? -1 : 1));
  const b = data.btc;
  return (
    <View>
      <Text style={s.h2}>Trend dzienny · wybicia kanału 20 dni</Text>
      <View style={{ borderLeftWidth: 4, borderLeftColor: C.accent, backgroundColor: C.accent + '14', borderWidth: 1, borderColor: C.accent + '44', borderRadius: 18, padding: 14, marginTop: 8 }}>
        <Text style={s.small}>Raz dziennie, po zamknięciu świecy dziennej, szukamy coinów, które wybiły najwyższy szczyt z 20 dni (LONG) albo najniższy dołek z 20 dni (SHORT). Bez stałego celu: zysk ciągnie się tak długo, jak trwa trend. Stop na start: 2 średnie dzienne ruchy (2 ATR).</Text>
        <Text style={[s.small, { marginTop: 6 }]}><Text style={{ fontWeight: '800', color: C.text }}>🟢 z trendem rynku</Text> – kierunek zgodny z BTC (nad / pod średnią 100 dni) i rynek w ruchu. Stop idzie 3 ATR za ceną.</Text>
        <Text style={s.small}><Text style={{ fontWeight: '800', color: C.text }}>⚪ samo wybicie</Text> – bez potwierdzenia BTC. Wyjście, gdy zamknięcie dnia przebije dołek (LONG) albo szczyt (SHORT) z 10 dni.</Text>
        <Text style={[s.small, { marginTop: 6 }]}>Na plus kończy się tylko ok. 35–40% scenariuszy, ale wygrane są kilka razy większe od strat i trwają często tygodniami. Test 2023–2026: średnio ok. +0,5R na scenariusz po kosztach.</Text>
        {b ? <Text style={[s.small, { marginTop: 6 }]}>Rynek teraz: BTC {b.up === null ? '?' : b.up ? 'nad' : 'pod'} średnią 100 dni · {b.er === null ? '?' : b.er >= 0.15 ? 'rynek w ruchu' : 'rynek boczny – nowe wybicia są tylko ⚪'}</Text> : null}
      </View>
      {!open.length ? <Text style={[s.small, { marginTop: 12 }]}>Teraz brak otwartych scenariuszy trendu. Nowe wybicia sprawdzamy codziennie ok. 1:00 w nocy.</Text> : null}
      {open.map(p => { const c = coins.find(x => x.ex === p.ex && x.sym === p.sym); return <TrendOpenCard key={p.id} p={p} onPress={c ? () => onPick(c) : null} />; })}
      <Text style={[s.small, { marginTop: 12 }]}>Kwoty przy ryzyku 10 $ na scenariusz (1R = 10 $), po kosztach 0,2% za stronę. Wynik na żywo liczony z ceny przy ostatnim skanie.</Text>
    </View>
  );
}
function TrendResults({ data, onOpen }) {
  const [more, setMore] = useState(false);
  if (!data) return <View style={{ marginTop: 20 }}><ActivityIndicator color={C.accent} /></View>;
  const closed = data.items.filter(p => p.status === 'closed').sort((a, b) => b.closedAt - a.closedAt), open = data.items.filter(p => p.status === 'open').sort((a, b) => b.t - a.t || (a.rule === 'A5' ? -1 : 1)), live = open.reduce((q, p) => q + trendCur(p), 0) * 10;
  const parts = [['all', 'Wszystkie'], ['A5', RULE_TXT.A5], ['A1', RULE_TXT.A1]].map(([k, t]) => { const g = closed.filter(p => k === 'all' || p.rule === k); return { k, t, n: g.length, win: g.filter(p => p.r > 0).length, money: g.reduce((q, p) => q + p.r, 0) * 10 }; });
  const all = parts[0];
  return (
    <View>
      <View style={[s.card, { marginTop: 8 }, all.n ? { borderWidth: 2, borderColor: (all.money >= 0 ? C.up : C.down) + '99', backgroundColor: (all.money >= 0 ? C.up : C.down) + '14' } : null]}>
        {all.n === 0 ? <Text style={s.li}>Historia trendu dopiero się zbiera (start 18.12.2026). Scenariusze trendu trwają zwykle od kilku dni do kilku tygodni. W trakcie: {open.length}.</Text> : (
          <>
            {parts.map(x => (
              <View key={x.k} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: x.k === 'all' ? 0 : 6 }}>
                <Text style={{ color: C.text, fontWeight: x.k === 'all' ? '800' : '600', fontSize: x.k === 'all' ? 15 : 13 }}>{x.t} <Text style={s.meta}>({x.n} · {x.n ? pct0(x.win / x.n) : '–'}{' na plus)'}</Text></Text>
                <Text style={{ color: x.money >= 0 ? C.up : C.down, fontWeight: '900', fontSize: x.k === 'all' ? 24 : 15 }}>{x.money >= 0 ? '+' : '−'}{Math.abs(x.money).toFixed(0)} $</Text>
              </View>
            ))}
            <Text style={[s.small, { marginTop: 6 }]}>W trakcie: {open.length} · kwoty przy 10 $ ryzyka na scenariusz, po kosztach</Text>
          </>
        )}
      </View>
      {open.length ? <Text style={s.h3}>● W grze teraz ({open.length})</Text> : null}
      {open.length ? <Text style={s.small}>Razem na teraz, jeszcze nierozliczone: <Text style={{ color: live >= 0 ? C.up : C.down, fontWeight: '800' }}>{live >= 0 ? '+' : '−'}{Math.abs(live).toFixed(0)} $</Text></Text> : null}
      {(more ? open : open.slice(0, 6)).map(p => <TrendOpenCard key={p.id} p={p} onPress={onOpen ? () => onOpen(p) : null} />)}
      {open.length > 6 ? <TouchableOpacity onPress={() => setMore(!more)} style={{ paddingVertical: 12, alignItems: 'center' }}><Text style={{ color: C.accent, fontWeight: '700' }}>{more ? 'Zwiń' : `Wszystkie (${open.length})`}</Text></TouchableOpacity> : null}
      {closed.length ? <Text style={s.h3}>Ostatnio rozliczone</Text> : null}
      {closed.slice(0, 40).map(p => (
        <TouchableOpacity key={p.id} activeOpacity={0.7} disabled={!onOpen} onPress={() => onOpen && onOpen(p)} style={resCard(p.r > 0 ? C.up : p.r < 0 ? C.down : C.side)}>
          <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
            <Text style={{ color: C.text, fontWeight: '700' }}>{p.base} <Text style={{ color: dirColor(p.dir) }}>{p.dir}</Text> <Text style={s.meta}>· {RULE_TXT[p.rule]}</Text></Text>
            <Text style={s.small}>{fmtDate(p.t)} → {fmtDate(p.closedAt)} · {Math.max(1, Math.round((p.closedAt - p.t) / 864e5))} dn.</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <View style={{ backgroundColor: (p.r > 0 ? C.up : p.r < 0 ? C.down : C.side) + '26', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={{ color: p.r > 0 ? C.up : p.r < 0 ? C.down : C.mute, fontWeight: '900', fontSize: 16 }}>{p.r >= 0 ? '+' : '−'}{Math.abs(p.r * 10).toFixed(2)} $</Text>
            </View>
            <Text style={s.meta}>{T_HOW[p.how] || ''} · {p.r >= 0 ? '+' : ''}{p.r}R</Text>
            <Text style={[s.meta, { color: p.r >= 0 ? C.up : C.down, fontWeight: '700' }]}>{roiTxt(roiR(p.r, p.price, p.stop0))}</Text>
          </View>
          <Text style={{ color: C.mute, fontSize: 20, marginLeft: 6 }}>›</Text>
        </TouchableOpacity>
      ))}
      <Text style={[s.small, { marginTop: 12 }]}>„Koniec trendu” = zamknięcie dnia przebiło kanał 10 dni (⚪). „Ciągnięty zysk” = stop idący 3 ATR za ceną (🟢). Wyniki liczone od startu, bez dopisywania historii z testów.</Text>
    </View>
  );
}


// ---------- Analiza przegranej (kody z E.lossWhy, zapisane przez skaner w historii) ----------
const wn = x => (LANG === 'pl' ? String(x).replace('.', ',') : String(x));
const WHY_LABEL = { near: 'był blisko celu', fast: 'od razu przeciw', wick: 'knot na stopie', btc: 'BTC poszedł przeciw', against: 'pod prąd trendu', rsi: 'po dużym ruchu (RSI)', edge: 'przy brzegu zakresu', vol: 'duży wolumen przy stopie', time: 'za słaby ruch', none: 'brak wyraźnej przyczyny' };
function whyTxt(w) {
  switch (w[0]) {
    case 'near': return 'Był blisko: cena przeszła +' + wn(w[1]) + 'R w stronę celu, a potem zawróciła do stopu.';
    case 'fast': return 'Rynek od razu poszedł przeciw: stop padł po ' + w[1] + ' godz., a cena prawie nie ruszyła w stronę celu.';
    case 'wick': return 'Stop wybił knot: świeca dotknęła stopu, ale zamknęła się z powrotem po dobrej stronie. To był krótki zryw – taka jest cena ciasnego stopu.';
    case 'btc': return 'Cały rynek poszedł przeciw: BTC przesunął się w tym czasie o ' + wn(w[1]) + '% w złą stronę.';
    case 'against': return 'Wejście pod prąd trendu: cena była ' + wn(w[1]) + ' ATR po drugiej stronie średniej EMA 50 – trend wygrał.';
    case 'rsi': return 'Wejście po dużym ruchu: RSI ' + w[1] + ' – ruch mógł być już na wyczerpaniu.';
    case 'edge': return 'Wejście przy brzegu zakresu z 20 świec – tam często czeka opór albo wsparcie.';
    case 'vol': return 'Przy stopie wolumen był ' + wn(w[1]) + '× wyższy niż zwykle – ktoś mocno grał przeciw.';
    case 'time': return 'Czas minął: przez ' + w[1] + ' godz. cena nie doszła ani do celu, ani do stopu – ruch był za słaby.';
    case 'btcflat': return 'BTC prawie stał (' + wn(w[1]) + '%), więc to był ruch samego coina, a nie całego rynku.';
    default: return 'Brak jednej wyraźnej przyczyny – zwykła strata, która mieści się w statystyce.';
  }
}
function WhyStats({ items }) {
  const n = {}; let k = 0;
  for (const p of items) { if (!Array.isArray(p.why)) continue; k++; for (const w of p.why) if (WHY_LABEL[w[0]]) n[w[0]] = (n[w[0]] || 0) + 1; }
  const rows = Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (!k || !rows.length) return null;
  const mx = rows[0][1];
  return (
    <View style={s.card}>
      <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>Najczęstsze przyczyny strat</Text>
      <Text style={s.small}>Przegranych scenariuszy: {k}. Jedna strata może mieć kilka przyczyn. To prawdopodobne przyczyny, a nie pewność – część strat to po prostu statystyka.</Text>
      {rows.map(([c, v]) => (
        <View key={c} style={{ marginTop: 8 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: C.text, fontSize: 13 }}>{WHY_LABEL[c]}</Text>
            <Text style={{ color: C.mute, fontSize: 13, fontWeight: '700' }}>{v}×</Text>
          </View>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: C.card2, marginTop: 4 }}>
            <View style={{ height: 6, borderRadius: 3, width: `${Math.max(6, (v / mx) * 100)}%`, backgroundColor: C.down + 'aa' }} />
          </View>
        </View>
      ))}
    </View>
  );
}

function Advanced({ children }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ marginTop: 8 }}>
      <TouchableOpacity onPress={() => setOpen(!open)} activeOpacity={0.7} style={{ paddingVertical: 6 }}>
        <Text style={{ color: C.accent, fontWeight: '700', fontSize: 13 }}>{open ? '▾' : '▸'} Dla zaawansowanych</Text>
      </TouchableOpacity>
      {open ? children : null}
    </View>
  );
}
const VAR_LABELS = ['jak teraz', 'połowa zysku na +1R, stop na wejście', 'stop za dołkiem/szczytem z 12 godz.', 'tylko zgodnie z trendem BTC', 'bez wybicia szyi formacji przeciw', 'maks. 5 pozycji w jedną stronę', 'trend BTC + połowa na +1R', '30% zysku na +1R, stop na wejście', 'stop na wejście po +1,5R (bez częściowego zysku)', 'stop 1,5× szerszy', 'stop 0,7× węższy', 'szybkie cięcie po 1/3 czasu bez ruchu', 'tylko z formacją zgodną', 'tylko z engulfingiem zgodnym'];
// 16.12.2026: wyraźniejsze wyniki – każdy scenariusz w kolorowej ramce (zielona: zysk, czerwona: strata, akcent: w grze)
const resCard = col => ({ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', marginTop: 8, padding: 12, borderRadius: 18, borderWidth: 1, borderColor: col + '55', borderLeftWidth: 5, borderLeftColor: col, backgroundColor: col + '12' });
// 16.12.2026 (styl Revolut): duża kwota na środku, linia wyniku i okrągłe przyciski horyzontów
const HZ_ICON = { '1h': 'flash', '7dd': 'trending-up', '1d': 'calendar', trend: 'pulse', '4h': 'archive' };
function Spark({ pts, color, h = 80 }) {
  if (Platform.OS !== 'web' || !pts || pts.length < 2) return <View style={{ height: 12 }} />;
  const w = 340, mn = Math.min(...pts), mx = Math.max(...pts), sc = v => h - 6 - ((v - mn) / ((mx - mn) || 1)) * (h - 12);
  const d = pts.map((v, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * w).toFixed(1)},${sc(v).toFixed(1)}`).join(' ');
  return React.createElement('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: h, preserveAspectRatio: 'none', style: { display: 'block', marginTop: 14 } },
    React.createElement('path', { d, fill: 'none', stroke: color, strokeWidth: 3, strokeLinejoin: 'round', strokeLinecap: 'round', vectorEffect: 'non-scaling-stroke' }));
}
function ResHero({ money, n, win, pts }) {
  const col = !n ? C.mute : money >= 0 ? C.up : C.down;
  return (
    <View style={{ alignItems: 'center', marginTop: 18 }}>
      <Text style={[s.meta, { fontSize: 13 }]}>Wynik przy 10 $ na scenariusz</Text>
      <Text style={{ color: C.text, fontSize: 52, fontWeight: '900', letterSpacing: -2, marginTop: 4 }}>{n ? `${money >= 0 ? '+' : '−'}${Math.abs(money).toFixed(0)} $` : '–'}</Text>
      <Text style={{ color: col, fontSize: 15, fontWeight: '700', marginTop: 2 }}>{n ? `${n} rozliczonych · ${pct0(win / n)} na plus` : 'Historia dopiero się zbiera'}</Text>
      <View style={{ alignSelf: 'stretch' }}><Spark pts={pts} color={col} /></View>
    </View>
  );
}
function HzBtn({ icon, label, active, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.75} style={{ alignItems: 'center', width: 78 }}>
      <View style={{ width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', backgroundColor: active ? C.accent : (C.dark ? C.card + 'e6' : 'rgba(255,255,255,0.8)'), borderWidth: 1, borderColor: active ? C.accent : C.line, ...(Platform.OS === 'web' ? { transition: 'all 220ms ease', backdropFilter: 'blur(14px)' } : {}) }}>
        <Ionicons name={icon} size={24} color={active ? C.bg : C.text} />
      </View>
      <Text numberOfLines={2} style={{ color: active ? C.text : C.mute, fontSize: 12, fontWeight: active ? '800' : '600', marginTop: 6, textAlign: 'center' }}>{label}</Text>
    </TouchableOpacity>
  );
}
// przejście między zakładkami: płynne pojawienie się treści (jak w Revolucie)
function TabFade({ k, children }) {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => { v.setValue(0); Animated.timing(v, { toValue: 1, duration: 280, useNativeDriver: Platform.OS !== 'web' }).start(); }, [k]);
  return <Animated.View style={{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }] }}>{children}</Animated.View>;
}
// każda zakładka ma swój kolor tła; kolory przenikają się przy zmianie zakładki
const TAB_TINT = { top: 'accent', all: 'violet', results: 'up', guide: '#3b82f6', support: '#f97316' };
function TabTint({ tab }) {
  if (Platform.OS !== 'web') return null;
  return (
    <View pointerEvents="none" style={{ position: 'fixed', left: 0, right: 0, top: 0, bottom: 0 }}>
      {Object.entries(TAB_TINT).map(([k, c]) => { const col = C[c] || c; return (
        <View key={k} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: tab === k ? 1 : 0, transition: 'opacity 450ms ease',
          backgroundImage: `radial-gradient(900px 600px at 50% -10%, ${col}${C.dark ? '38' : '33'}, transparent 65%), radial-gradient(600px 500px at 100% 60%, ${col}${C.dark ? '1f' : '1a'}, transparent 70%)` }} />
      ); })}
    </View>
  );
}
// ---------- Szczegóły scenariusza z historii (30.12.2026, prośba Pawła): wykres z wejściem, stopem, celem i skąd wziął się pomysł ----------
let SCROLL_TOP = null; // ustawiane przez główny ekran – przewinięcie na górę przy otwarciu szczegółów
const IV_TXT = { '1h': '24 godz.', '4h': '3 dni', '7dd': '7 dni', '1d': '14 dni' };
function scenToPos(p) {
  const sd = p.dir === 'LONG' ? 1 : -1, unit = Math.abs(p.price - p.stop), done = p.rt !== undefined, at = done ? (p.rtAt || p.closedAt) : null;
  return { base: p.base, side: p.dir, entry: p.price, stop: p.stop, stop0: p.stop, target: p.target, openedAt: p.t, closedAt: at || undefined,
    exit: done && unit > 0 ? p.price + sd * p.rt * unit : undefined, iv: p.iv, mode: 'copy', pickId: p.id, end: p.end };
}
function trendToPos(p) {
  return { base: p.base, side: p.dir, entry: p.price, stop: p.stop, stop0: p.stop0, lvl: p.lvl, openedAt: p.t, closedAt: p.status === 'closed' ? p.closedAt : undefined,
    exit: p.status === 'closed' ? p.exit : undefined, mode: 'donch', donchPart: p.rule, donchSym: p.sym, iv: 'trend' };
}
function scenIdea(p) {
  const L = p.dir === 'LONG', out = [];
  out.push(`Scenariusz ${IV_TXT[p.iv] || ''} · ${VENUE_TXT[p.ex] || p.ex}. Szansa według modelu, że cena najpierw dojdzie do celu (${L ? 'w górę' : 'w dół'}), a dopiero potem do stopu: ${pct0(p.p)}.`);
  if (p.hist > 0) out.push(`Zwykle na tym coinie taki ruch udaje się w ${pct0(p.hist)} przypadków – przewaga scenariusza to +${Math.round((p.lift || p.p - p.hist) * 100)} pkt. Dlatego trafił do TOP 10 jako „powyżej progu”.`);
  if (typeof p.btcTrend === 'number') out.push(`BTC w chwili skanu: ${p.btcTrend > 0.1 ? 'w trendzie wzrostowym' : p.btcTrend < -0.1 ? 'w trendzie spadkowym' : 'bez wyraźnego kierunku'}${(L && p.btcTrend < -0.1) || (!L && p.btcTrend > 0.1) ? ' – scenariusz szedł pod prąd rynku' : ''}.`);
  if (p.qv > 0) out.push(`Obrót z 24 godz.: ${fmtVol(p.qv)}${p.cat ? ` · kategoria: ${p.cat}` : ''}.`);
  out.push(`Układ 2:1 – cel ${p.target > p.price ? '+' : '−'}${Math.abs((p.target / p.price - 1) * 100).toFixed(1)}%, stop ${p.stop > p.price ? '+' : '−'}${Math.abs((p.stop / p.price - 1) * 100).toFixed(1)}% od wejścia. Po dojściu do celu pozycja się nie zamyka – stop idzie za ceną i zysk się ciągnie.`);
  return out;
}
function ScenDetail({ item, trend, onBack }) {
  useEffect(() => { SCROLL_TOP && SCROLL_TOP(); }, [item && item.id]);
  const p = trend ? trendToPos(item) : scenToPos(item), closed = !!p.closedAt, sd = p.side === 'LONG' ? 1 : -1;
  const px = closed ? null : livePx(item), r = trend ? (closed ? item.r : trendCur(item)) : (closed ? item.rt : (px > 0 && Math.abs(item.price - item.stop) > 0 ? sd * (px - item.price) / Math.abs(item.price - item.stop) : null));
  const roi = closed ? roiR(r, item.price, trend ? item.stop0 : item.stop) : (px > 0 ? sd * (px / item.price - 1) * 100 : null);
  const how = trend ? (T_HOW[item.how] || '') : (item.rtHow === 'trail' ? '✓ ciągnięty zysk' : item.rtHow === 'time' ? 'czas minął' : '✗ stop');
  const row = (a, b2, col) => <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}><Text style={s.li}>{a}</Text><Text style={[s.li, { fontWeight: '800', color: col || C.text }]}>{b2}</Text></View>;
  return (
    <View>
      <TouchableOpacity onPress={onBack}><Text style={{ color: C.accent, fontSize: 16 }}>‹ Wróć do wyników</Text></TouchableOpacity>
      <Text style={[s.title, { marginTop: 10 }]}>{p.base} <Text style={{ color: dirColor(p.side) }}>{p.side}</Text></Text>
      <Text style={s.small}>{trend ? `Trend dzienny · ${RULE_TXT[item.rule] || item.rule}` : `Scenariusz ${IV_TXT[item.iv] || ''}`} · {VENUE_TXT[item.ex] || item.ex} · {closed ? `rozliczony: ${how}` : item.status === 'win' ? 'cel osiągnięty, stop idzie za ceną' : 'w grze'}</Text>
      {typeof r === 'number' && isFinite(r) ? (
        <View style={[s.card, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
          <View><Text style={{ color: r >= 0 ? C.up : C.down, fontSize: 26, fontWeight: '900' }}>{roiTxt(roi) || `${r >= 0 ? '+' : ''}${(+r).toFixed(2)}R`}</Text><Text style={s.small}>{closed ? 'wynik po kosztach' : px > 0 ? `cena teraz ${fmtPrice(px)}` : 'wynik na teraz'}</Text></View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={{ color: r >= 0 ? C.up : C.down, fontSize: 18, fontWeight: '800' }}>{r >= 0 ? '+' : '−'}{Math.abs(r * 10).toFixed(2)} $</Text>
            <Text style={[s.small, { color: r >= 0 ? C.up : C.down, fontWeight: '700' }]}>{r >= 0 ? '+' : ''}{(+r).toFixed(2)}R · przy 10 $ ryzyka</Text>
          </View>
        </View>) : null}
      <PositionChart p={p} />
      <View style={s.card}>
        <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>💡 Skąd pomysł na tę pozycję</Text>
        {(trend ? posIdea(p) : scenIdea(item)).map((t, i) => <Text key={i} style={[s.li, { marginTop: 6 }]}>{t}</Text>)}
      </View>
      <View style={s.card}>
        <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>📋 Szczegóły</Text>
        {row('Wejście', `${fmtPrice(p.entry)} · ${fmtDate(p.openedAt)}`)}
        {trend && p.lvl > 0 ? row(`Poziom wybicia (${p.side === 'LONG' ? 'szczyt' : 'dołek'} 20 dni)`, fmtPrice(p.lvl)) : null}
        {row(trend && !closed ? 'Stop teraz' : 'Stop', fmtPrice(p.stop), C.down)}
        {trend && p.stop0 > 0 && Math.abs(p.stop0 / p.stop - 1) > 0.002 ? row('Stop startowy', fmtPrice(p.stop0), C.down) : null}
        {row('Cel', trend ? 'bez stałego celu' : fmtPrice(p.target), C.up)}
        {closed ? row('Wyjście', `${p.exit > 0 ? (trend ? '' : 'ok. ') + fmtPrice(p.exit) : '–'} · ${fmtDate(p.closedAt)}`, C.warn) : row('Koniec', trend ? 'bez limitu czasu' : fmtDate(item.t + 2 * (item.end - item.t)))}
      </View>
      {!trend && Array.isArray(item.why) && item.why.length && item.rt <= 0 ? (
        <View style={s.card}>
          <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>🔍 Co nie wyszło?</Text>
          {item.why.map((w, i) => <Text key={i} style={[s.li, { marginTop: 6 }]}>• {whyTxt(w)}</Text>)}
        </View>) : null}
      <Text style={s.small}>Kwoty przy ryzyku 10 $ na scenariusz. To statystyka, a nie porada inwestycyjna.</Text>
    </View>
  );
}

function Results() {
  const [hists, setHists] = useState(null);
  const rs = 'v2'; // 15.12.2026: jedne zasady – history2.json
  const [iv, setIv] = useState('trend');
  const [err, setErr] = useState(null);
  const [whyOpen, setWhyOpen] = useState(null);
  const [det, setDet] = useState(null);
  const trendData = useTrend();
  const showAdv = false; // szczegóły ciągnięcia przy pojedynczych scenariuszach – tylko w ramce „Dla zaawansowanych”
  useEffect(() => {
    if (!SERVER_ON) { setHists({ v1: [], v2: [] }); return; }
    const get = u => fetch(u + '?t=' + Date.now()).then(r => (r.ok ? r.json() : [])).then(j => (Array.isArray(j) ? j : [])).catch(() => []);
    Promise.all([get(HISTORY_URL), get(HISTORY2_URL)]).then(([a, b]) => setHists({ v1: a, v2: b })).catch(() => setErr('Nie udało się pobrać historii.'));
  }, []);
  if (err) return <Text style={[s.small, { color: C.down, marginTop: 12 }]}>{err}</Text>;
  if (!hists) return <View style={{ marginTop: 20 }}><ActivityIndicator color={C.accent} /></View>;
  const hist = hists[rs].filter(p => p.t >= SINCE); // 27.12.2026 (prośba Pawła): bez okresu testów 1–17.12 i bez 24 godz.; surowe dane zostają w pliku
  const st = E.historyStats(hist, iv);
  const dh = E.dedupeHistory(hist);
  const closed = dh.filter(p => p.iv === iv && p.status !== 'open' && !p.noData).sort((a, b) => b.closedAt - a.closedAt);
  const open = dh.filter(p => p.iv === iv && p.status === 'open').sort((a, b) => b.t - a.t);
  const be = E.MODE_BE.big;
  const money = st.sumR * 10;
  // 16.12.2026 (prośba Pawła): wyniki tylko w wersji z ciągnięciem zysku, kwoty przy 10 $ ryzyka na scenariusz
  // 23.12.2026: wyniki po kosztach; do sumy tylko scenariusze od 18.12 (zamrożone zasady)
  const closedT = settledNet(hist, iv).sort((a, b) => (b.rtAt || b.closedAt) - (a.rtAt || a.closedAt));
  const cntT = closedT.filter(p => p.t >= SINCE);
  const openT = dh.filter(p => p.iv === iv && p.rt === undefined && !p.noData).sort((a, b) => b.t - a.t);
  const tsx = { n: cntT.length, win: cntT.filter(p => p.rt > 0).length, loss: cntT.filter(p => p.rt <= 0).length };
  const tMoney = cntT.reduce((q, p) => q + p.rt, 0) * 10;
  // 16.12.2026: sprawozdanie „uciąć czy trzymać?” dla scenariuszy zamkniętych po czasie
  const timeT = closedT.filter(p => p.rtHow === 'time'), holdT = timeT.filter(p => typeof p.rtx === 'number');
  const holdBetter = holdT.filter(p => p.rtx > p.rt).length, holdDiff = holdT.reduce((q, p) => q + (p.rtx - p.rt), 0) * 10;
  const curve = (() => { let c = 0; return [0, ...cntT.slice().reverse().map(p => (c += p.rt * 10))]; })();
  if (det) return <View style={{ marginTop: 12 }}><ScenDetail item={det.p} trend={det.trend} onBack={() => setDet(null)} /></View>;
  return (
    <View style={{ marginTop: 12 }}>
      {iv === 'trend' ? (() => { const tc = (trendData ? trendData.items : []).filter(p => p.status === 'closed').sort((a, b) => a.closedAt - b.closedAt); let c = 0; return <ResHero money={tc.reduce((q, p) => q + p.r, 0) * 10} n={tc.length} win={tc.filter(p => p.r > 0).length} pts={[0, ...tc.map(p => (c += p.r * 10))]} />; })() : <ResHero money={tMoney} n={tsx.n} win={tsx.win} pts={curve} />}
      <View style={{ flexDirection: 'row', justifyContent: 'space-around', marginTop: 16, marginBottom: 4 }}>
        {RES_HORIZONS.map(([k, t]) => <HzBtn key={k} icon={HZ_ICON[k] || 'time'} label={t} active={iv === k} onPress={() => setIv(k)} />)}
      </View>
      <Text style={s.h2}>Historia wyników</Text>
      {iv === 'trend' ? <TrendResults data={trendData} onOpen={p => setDet({ p, trend: true })} /> : <>
      <View style={{ borderLeftWidth: 4, borderLeftColor: C.accent, backgroundColor: C.accent + '14', borderWidth: 1, borderColor: C.accent + '44', borderRadius: 18, padding: 14, marginTop: 8 }}>
      <Text style={s.small}>Każdy scenariusz, który trafił do TOP 10 jako wiarygodny i powyżej progu (układ 2:1 · duży zysk), zapisujemy w chwili skanu. Potem sprawdzamy na prawdziwych cenach, czy cena doszła najpierw do celu, czy do stopu. Tak widać, czy statystyka działa w praktyce, a nie tylko w teorii.</Text>
      <Text style={[s.label, { color: C.accent }]}>Reguły</Text>
      <Text style={s.small}>Zawsze z ciągnięciem zysku. Liczymy scenariusze od 18.12.2026, bo od tego dnia zasady się nie zmieniają. Kwoty są po kosztach 0,2% na stronę.</Text>
      </View>
      <View style={[s.card, { marginTop: 8 }, tsx.n ? { borderWidth: 2, borderColor: (tMoney >= 0 ? C.up : C.down) + '99', backgroundColor: (tMoney >= 0 ? C.up : C.down) + '14' } : null]}>
        {tsx.n === 0 ? (
          <Text style={s.li}>Historia dopiero się zbiera. Długie scenariusze potrzebują czasu, więc na sensowną próbę trzeba poczekać miesiącami.{openT.length ? ` W trakcie: ${openT.length}.` : ''}</Text>
        ) : (
          <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>Wynik przy 10 $ na scenariusz</Text>
              <Text style={{ color: tMoney >= 0 ? C.up : C.down, fontWeight: '900', fontSize: 26 }}>{tMoney >= 0 ? '+' : '−'}{Math.abs(tMoney).toFixed(0)} $</Text>
            </View>
            <Text style={s.small}>{tsx.n} rozliczonych · {tsx.win} na plus · {tsx.loss} na minus ({tsx.n ? pct0(tsx.win / tsx.n) : '–'} na plus) · w trakcie: {openT.length}</Text>
            <Text style={s.small}>Ryzyko 10 $ na scenariusz. Po dojściu do celu stop idzie za ceną, więc wygrana może być większa niż +20 $. Średnio {tsx.n ? `${tMoney / tsx.n >= 0 ? '+' : '−'}${Math.abs(tMoney / tsx.n).toFixed(2)} $` : '–'} na scenariusz, po kosztach. Wyniki historyczne nie gwarantują przyszłych.</Text>
          </>
        )}
      </View>
      {openT.length ? <Text style={s.h3}>● W grze teraz ({openT.length})</Text> : null}
      {openT.slice(0, 20).map(p => (
        <TouchableOpacity key={p.id} activeOpacity={0.7} onPress={() => setDet({ p })} style={resCard(p.status === 'win' ? C.up : C.accent)}>
          <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
            <Text style={{ color: C.text, fontWeight: '700' }}>{p.base} <Text style={{ color: dirColor(p.dir) }}>{p.dir}</Text> <Text style={s.meta}>· {pct0(p.p)}</Text></Text>
            <Text style={s.small}>od {fmtDate(p.t)}{p.status === 'win' ? ' · cel osiągnięty, stop idzie za ceną' : ` · koniec ${fmtDate(p.t + 2 * (p.end - p.t))}`}</Text>
            {p.price > 0 && p.target > 0 && p.stop > 0 ? <Text style={s.small}>wejście {fmtPrice(p.price)} · cel {p.target > p.price ? '+' : '−'}{Math.abs((p.target / p.price - 1) * 100).toFixed(1)}% · stop {p.stop > p.price ? '+' : '−'}{Math.abs((p.stop / p.price - 1) * 100).toFixed(1)}%</Text> : null}
          </View>
          {(() => { const px = livePx(p), sd = p.dir === 'LONG' ? 1 : -1, unit = Math.abs(p.price - p.stop), cur = px > 0 && unit > 0 ? +(sd * (px - p.price) / unit).toFixed(2) : null, roi = px > 0 && p.price > 0 ? sd * (px / p.price - 1) * 100 : null, col = p.status === 'win' ? C.up : cur === null ? C.accent : cur > 0 ? C.up : C.accent; return (
          <View style={{ alignItems: 'flex-end' }}>
            <View style={{ backgroundColor: col + '26', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={{ color: col, fontWeight: '900', fontSize: 12 }}>{p.status === 'win' ? '📈 CIĄGNIE ZYSK' : '● W GRZE'}</Text>
            </View>
            {cur !== null ? <Text style={[s.meta, { color: cur >= 0 ? C.up : C.down }]}>{cur >= 0 ? '+' : '−'}{Math.abs(cur * 10).toFixed(2)} $ · {cur >= 0 ? '+' : ''}{cur}R</Text> : null}
            {roi !== null ? <Text style={[s.meta, { color: roi >= 0 ? C.up : C.down, fontWeight: '700' }]}>{roiTxt(roi)}</Text> : null}
          </View>); })()}
          <Text style={{ color: C.mute, fontSize: 20, marginLeft: 6 }}>›</Text>
        </TouchableOpacity>
      ))}
      <WhyStats items={closed} />
      {timeT.length ? (
        <View style={[s.card, { marginTop: 12, borderWidth: 1, borderColor: C.violet + '66', backgroundColor: C.violet + '12' }]}>
          <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>⏱ Uciąć czy trzymać?</Text>
          <Text style={s.small}>Scenariusze zamknięte po czasie ({timeT.length}) sprawdzamy dalej: co by było, gdyby trzymać pozycję 2× dłużej (ten sam stop i ciągnięcie zysku).</Text>
          {holdT.length ? (
            <>
              <Text style={[s.li, { marginTop: 6 }]}>Lepiej było uciąć: {holdT.length - holdBetter} · lepiej było trzymać: {holdBetter}</Text>
              <Text style={{ color: holdDiff > 0 ? C.up : C.down, fontWeight: '800' }}>{holdDiff > 0 ? `Dłuższe trzymanie dałoby łącznie +${holdDiff.toFixed(0)} $ więcej` : `Ucięcie oszczędziło łącznie ${Math.abs(holdDiff).toFixed(0)} $`}</Text>
            </>
          ) : <Text style={[s.small, { marginTop: 6 }]}>Pierwsze porównania pojawią się, gdy minie dodatkowy czas.</Text>}
        </View>
      ) : null}
      {closedT.length ? <Text style={s.h3}>Ostatnio rozliczone</Text> : null}
      {closedT.slice(0, 40).map(p => { const hasWhy = Array.isArray(p.why) && p.why.length && p.rt <= 0, isOpen = whyOpen === p.id; return (
        <TouchableOpacity key={p.id} activeOpacity={0.7} onPress={() => setDet({ p })} style={resCard(p.rt > 0 ? C.up : p.rt < 0 ? C.down : C.side)}>
          <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
            <Text style={{ color: C.text, fontWeight: '700' }}>{p.base} <Text style={{ color: dirColor(p.dir) }}>{p.dir}</Text> <Text style={s.meta}>· {pct0(p.p)}</Text></Text>
            <Text style={s.small}>{fmtDate(p.t)} → {fmtDate(p.rtAt || p.closedAt)}</Text>
            <Text style={{ color: C.accent, fontSize: 12, fontWeight: '700', marginTop: 3 }}>▸ wykres i szczegóły{hasWhy ? ' · co nie wyszło' : ''}</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <View style={{ backgroundColor: (p.rt > 0 ? C.up : p.rt < 0 ? C.down : C.side) + '26', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={{ color: p.rt > 0 ? C.up : p.rt < 0 ? C.down : C.mute, fontWeight: '900', fontSize: 16 }}>{p.rt >= 0 ? '+' : '−'}{Math.abs(p.rt * 10).toFixed(2)} $</Text>
            </View>
            <Text style={s.meta}>{p.rtHow === 'trail' ? '✓ ciągnięty zysk' : p.rtHow === 'time' ? 'czas minął' : '✗ stop'} · {p.rt >= 0 ? '+' : ''}{p.rt}R</Text>
            <Text style={[s.meta, { color: p.rt >= 0 ? C.up : C.down, fontWeight: '700' }]}>{roiTxt(roiR(p.rt, p.price, p.stop))}</Text>
            {p.rtHow === 'time' ? <Text style={[s.meta, { color: typeof p.rtx === 'number' ? (p.rtx > p.rt ? C.up : C.violet) : C.mute }]}>{typeof p.rtx === 'number' ? `trzymanie dłużej: ${p.rtx >= 0 ? '+' : '−'}${Math.abs(p.rtx * 10).toFixed(2)} $ → ${p.rtx > p.rt ? 'lepiej trzymać' : 'dobrze ucięte'}` : p.rtx === null ? 'brak danych do porównania' : '⏱ sprawdzamy, co by było dalej'}</Text> : null}
          </View>
          {hasWhy && isOpen ? (
            <View style={{ width: '100%', backgroundColor: C.card2, borderRadius: 14, padding: 12, marginTop: 8 }}>
              {p.why.map((w, i) => <Text key={i} style={[s.li, { marginBottom: i === p.why.length - 1 ? 0 : 6 }]}>• {whyTxt(w)}</Text>)}
              <Text style={[s.small, { marginTop: 8 }]}>Przy szansie ok. {pct0(p.p)} model przegrywa średnio {Math.round((1 - (p.p || 0.4)) * 10)} z 10 scenariuszy. Pojedyncza strata to nie błąd, dopóki straty są małe (−1R), a wygrane 2× większe.</Text>
            </View>
          ) : null}
        </TouchableOpacity>
      ); })}
      <Text style={[s.small, { marginTop: 12 }]}>Kwoty przy ryzyku 10 $ na scenariusz (1R = 10 $), po kosztach 0,2% na stronę, więc stop to trochę więcej niż −10 $. „Ciągnięty zysk” = cena doszła do celu, a potem stop szedł za ceną aż do zamknięcia. „Czas minął” = wynik według ceny na koniec czasu scenariusza.</Text>
      </>}
    </View>
  );
}

// ---------- Mój bot (na sucho) – ukryty ekran pod adresem …/#bot ----------
const BOT_URL = RESULTS_URL.replace('results.json', 'bot.json');
// ---------- Szczegóły jednej pozycji bota (30.12.2026, prośba Pawła): wykres z wejściem, stopem, wyjściem i skąd wziął się pomysł ----------
const VENUE_TXT = { kraken: 'Kraken', okx: 'OKX Europe', bingx: 'BingX', binance: 'Binance' };
function posSrc(p) {
  // świece do wykresu: giełda i para, z której wziął się pomysł (scenariusz z aplikacji albo wybicie trendu)
  if (p.pickId) { const m = /^\d+-[a-z0-9]+-(binance|bingx|okx|bybit)-(.+)-(LONG|SHORT)$/.exec(p.pickId); if (m) return { ex: m[1], sym: m[2] }; }
  if (p.donchSym) return /-USDT$/.test(p.donchSym) ? { ex: 'bingx', sym: p.donchSym } : { ex: 'binance', sym: p.donchSym };
  if (/-USDT$/.test(p.sym || '')) return { ex: 'bingx', sym: p.sym };
  return { ex: 'binance', sym: E.cleanBase ? E.cleanBase(p.base) + 'USDT' : p.base + 'USDT' };
}
const posBarIv = p => (p.mode === 'donch' ? '1d' : p.iv === '1d' || p.iv === '7dd' ? '4h' : '1h');
function posIdea(p, acct) {
  const L = p.side === 'LONG', out = [];
  if (p.mode === 'donch') {
    out.push(`Trend dzienny: zamknięcie świecy dziennej ${L ? 'wybiło najwyższy szczyt' : 'przebiło najniższy dołek'} z ostatnich 20 dni${p.lvl > 0 ? ` (poziom ${fmtPrice(p.lvl)})` : ''}. Taki ruch często ciągnie się dalej, więc bot wchodzi w kierunku wybicia.`);
    out.push(p.donchPart === 'A5' ? 'Część A5+C6: weszła, bo kierunek zgadza się z BTC (BTC względem średniej ze 100 dni) i rynek jest w ruchu, a nie stoi w miejscu.' : 'Część A1: gra każde wybicie, bez potwierdzenia od BTC.');
    out.push(`Stop startowy 2 ATR (2× średni dzienny ruch) od wejścia${p.stop0 > 0 ? `: ${fmtPrice(p.stop0)}` : ''}. Brak stałego celu – ${p.donchPart === 'A5' ? 'stop idzie 3 ATR za ceną i podciąga się po każdym dniu na plus' : `pozycja kończy się, gdy zamknięcie dnia przebije ${L ? 'dołek' : 'szczyt'} z 10 dni`}.`);
  } else if (p.pickId || p.mode === 'copytrail' || p.mode === 'copy') {
    out.push(`Zielony scenariusz z aplikacji na ${botIv(p)}: ${p.base} ${p.side}${p.p > 0 ? `, szansa dojścia do celu przed stopem ${pct0(p.p)}` : ''}${p.lift > 0 ? `, przewaga +${Math.round(p.lift * 100)} pkt nad tym, co zwykle dzieje się na tym coinie` : ''}.`);
    if (p.appPrice > 0) out.push(`Cena w aplikacji przy scenariuszu: ${fmtPrice(p.appPrice)}. Bot wszedł ${p.fillType && /^od razu/.test(p.fillType) ? p.fillType : p.fillType === 'limit' ? 'zleceniem z limitem' : 'od razu'}.`);
    out.push(`Cel ${fmtPrice(p.target)} i stop ${fmtPrice(p.stop0 || p.stop)} z aplikacji. ${p.trail ? 'Po dojściu do celu pozycja się nie zamyka – stop idzie 1R za ceną i zysk się ciągnie.' : ''}`);
  } else if (p.setup) out.push(p.setup);
  if (acct && acct.venue) out.push(`Wejście i rozliczenie po cenach ${VENUE_TXT[acct.venue] || acct.venue}; wykres pokazuje świece z giełdy, z której wziął się pomysł, więc ceny mogą się minimalnie różnić.`);
  return out;
}
function posLogs(p, log) {
  // wpisy z dziennika o tej pozycji (otwarcie i zamknięcie), jeśli jeszcze są w dzienniku
  const t0 = p.openedAt, t1 = p.closedAt, key = `${p.base} ${p.side}`;
  return (log || []).filter(l => {
    if (!l.includes(key)) return false;
    const t = Date.parse(l.slice(0, 16) + ':00Z');
    return (/otwarto/.test(l) && Math.abs(t - t0) < 36e5) || (t1 && /zamkni/.test(l) && Math.abs(t - t1) < 36e5);
  }).map(l => l.replace(/^(\d{4}-\d\d-\d\dT\d\d:\d\d) /, ''));
}
function PositionChart({ p }) {
  const src0 = posSrc(p), iv0 = posBarIv(p);
  const [k, setK] = useState(null); const [err, setErr] = useState(false); const [w, setW] = useState(0); const [alt, setAlt] = useState(null);
  const src = alt ? alt.src : src0, iv = alt ? alt.iv : iv0;
  useEffect(() => {
    // 30.12.2026: gdy giełda pomysłu nie odda świec (np. BingX dla młodego coina), próbujemy po kolei innych źródeł
    let alive = true; setK(null); setErr(false); setAlt(null);
    const b = E.cleanBase ? E.cleanBase(p.base) : p.base;
    const tries = [[src0, iv0]];
    if (iv0 === '1d') tries.push([src0, '4h']);
    for (const ex of ['binance', 'bingx', 'okx', 'bybit']) if (ex !== src0.ex) tries.push([{ ex, sym: ex === 'bingx' ? b + '-USDT' : ex === 'okx' ? b + '-USDT' : b + 'USDT' }, iv0]);
    (async () => {
      for (let i = 0; i < tries.length; i++) {
        const [sr, v] = tries[i];
        try { const x = await X.getKlines(sr.ex, sr.sym, v, 300); if (x && x.c && x.c.length > 5) { if (alive) { if (i) setAlt({ src: sr, iv: v }); setK(x); } return; } } catch (e) { }
        if (!alive) return;
      }
      if (alive) setErr(true);
    })();
    return () => { alive = false; };
  }, [src0.ex, src0.sym, iv0]);
  const H = 320, PR = 96, barMs = iv === '1d' ? 864e5 : iv === '4h' ? 144e5 : 36e5;
  const body = () => {
    if (err) return <Text style={[s.small, { textAlign: 'center', marginTop: 40 }]}>Nie udało się pobrać świec z giełdy.</Text>;
    if (!k || !w) return <Text style={[s.small, { textAlign: 'center', marginTop: 40 }]}>Ładowanie wykresu…</Text>;
    const T = k.t || [];
    const findI = t => { let i = T.length - 1; while (i > 0 && T[i] > t) i--; return i; };
    const iE = T.length ? findI(p.openedAt) : Math.max(0, k.c.length - 20), iX = p.closedAt && T.length ? findI(p.closedAt) : k.c.length - 1;
    const pre = iv === '1d' ? 30 : 24, post = p.closedAt ? 6 : 0;
    let a0 = Math.max(0, iE - pre), a1 = Math.min(k.c.length - 1, iX + post);
    if (a1 - a0 > 90) a0 = Math.max(0, a1 - 90);
    const nK = k.c.length, idx = []; for (let i = a0; i <= a1; i++) idx.push(i);
    // świeżo otwarta pozycja: puste miejsce po prawej, żeby było widać poziomy wejścia, stopu i celu
    const room = Math.max(0, Math.min(14, Math.round(idx.length * 0.35)) - (a1 - iE)); for (let j = 1; j <= room; j++) idx.push(a1 + j);
    const real = idx.filter(i => i < nK);
    const donch = p.mode === 'donch';
    const lv = [[p.entry, C.accent, 'wejście'], [p.stop, C.down, p.closedAt ? 'stop' : 'stop teraz']];
    if (p.stop0 > 0 && Math.abs(p.stop0 / p.stop - 1) > 0.002) lv.push([p.stop0, C.down, 'stop start', true]);
    if (!donch && p.target > 0 && p.target < p.entry * 10 && p.target > p.entry / 10) lv.push([p.target, C.up, 'cel']);
    if (p.lvl > 0) lv.push([p.lvl, C.mute, 'poziom wybicia', true]);
    if (p.exit > 0) lv.push([p.exit, C.warn, 'wyjście']);
    let lo = Math.min(...real.map(i => k.l[i]), ...lv.map(x => x[0])), hi = Math.max(...real.map(i => k.h[i]), ...lv.map(x => x[0]));
    const sp = hi - lo || hi * 0.01; lo -= sp * 0.06; hi += sp * 0.06;
    const plotW = w - PR, cw = plotW / idx.length, Y = v => (hi - v) / (hi - lo) * H, X0 = i => (i - a0) * cw;
    const tags = lv.map(([v, col, txt, dash]) => ({ y: Y(v), col, txt: `${txt} ${fmtPrice(v)}`, v, dash })).sort((q, r) => q.y - r.y);
    for (let i = 1; i < tags.length; i++) if (tags[i].y - tags[i - 1].y < 22) tags[i].y = tags[i - 1].y + 22;
    const vline = (i, col, txt) => (i >= a0 && i <= a1 + room ? (
      <View style={{ position: 'absolute', left: X0(i) + cw / 2, top: 0, bottom: 0 }}>
        <View style={{ position: 'absolute', top: 0, bottom: 0, borderLeftWidth: 1, borderLeftColor: col, borderStyle: 'dashed' }} />
        <Text style={{ position: 'absolute', top: 2, left: 3, color: col, fontSize: 10, fontWeight: '800' }}>{txt}</Text>
      </View>) : null);
    return (
      <View style={{ height: H, overflow: 'hidden' }}>
        {real.map(i => {
          const o = k.o[i], c = k.c[i], col = c >= o ? C.up : C.down, x = X0(i);
          return (
            <View key={i}>
              <View style={{ position: 'absolute', left: x + cw / 2 - 0.5, width: 1, top: Y(k.h[i]), height: Math.max(1, Y(k.l[i]) - Y(k.h[i])), backgroundColor: col }} />
              <View style={{ position: 'absolute', left: x + cw * 0.15, width: Math.max(1, cw * 0.7), top: Y(Math.max(o, c)), height: Math.max(1, Math.abs(Y(o) - Y(c))), backgroundColor: col }} />
            </View>
          );
        })}
        {lv.map(([v, col, , dash], j) => <View key={'l' + j} style={{ position: 'absolute', left: Math.min(plotW, X0(Math.max(a0, iE))), right: PR, top: Y(v), borderTopWidth: dash ? 1 : 2, borderTopColor: col, borderStyle: dash ? 'dashed' : 'solid' }} />)}
        {vline(iE, C.accent, 'wejście')}
        {p.closedAt ? vline(iX, C.warn, 'wyjście') : null}
        <View style={{ position: 'absolute', left: X0(Math.max(a0, iE)) + cw / 2 - 6, top: Y(p.entry) - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: C.accent, borderWidth: 2, borderColor: C.bg }} />
        {p.exit > 0 ? <View style={{ position: 'absolute', left: X0(iX) + cw / 2 - 6, top: Y(p.exit) - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: C.warn, borderWidth: 2, borderColor: C.bg }} /> : null}
        {tags.map((g, i) => (
          <View key={i} style={{ position: 'absolute', right: 0, top: Math.min(H - 20, Math.max(0, g.y - 10)), width: PR - 4, height: 20, borderRadius: 10, backgroundColor: g.col, justifyContent: 'center', alignItems: 'center' }}>
            <Text style={{ color: C.bg, fontSize: 9, fontWeight: '900' }} numberOfLines={1}>{g.txt}</Text>
          </View>
        ))}
      </View>
    );
  };
  return (
    <View style={s.card}>
      <Text style={{ color: C.text, fontWeight: '800', fontSize: 15, marginBottom: 8 }}>📈 Pozycja na wykresie</Text>
      <View onLayout={e => setW(e.nativeEvent.layout.width)}>{body()}</View>
      <Text style={[s.meta, { fontSize: 10, marginTop: 6 }]}>świece {iv === '1d' ? 'dzienne' : iv} · {VENUE_TXT[src.ex] || src.ex} {src.sym} · kropka na linii = wejście{p.closedAt ? ', druga kropka = wyjście' : ''}{p.lvl > 0 ? ' · szara przerywana linia to poziom wybicia (nie drugie wejście)' : ''}</Text>
    </View>
  );
}
function PositionDetail({ p, acct, acctKey, onBack }) {
  const closed = !!p.closedAt, sd = p.side === 'LONG' ? 1 : -1;
  const roi = closed ? (p.entry > 0 && p.qty > 0 ? p.net / (p.entry * p.qty) * 100 : null) : (p.lastClose > 0 ? sd * (p.lastClose / p.entry - 1) * 100 : null);
  const usd = closed ? p.net : (p.lastClose > 0 ? sd * (p.lastClose - p.entry) * (p.qty || 0) : null);
  const r = closed ? p.r : (p.lastClose > 0 && p.risk > 0 ? sd * (p.lastClose - p.entry) * (p.qty || 0) / p.risk : null);
  const logs = posLogs(p, acct.log);
  const row = (a, b2, col) => <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}><Text style={s.li}>{a}</Text><Text style={[s.li, { fontWeight: '800', color: col || C.text }]}>{b2}</Text></View>;
  return (
    <ScrollView contentContainerStyle={s.page}>
      <TouchableOpacity onPress={onBack}><Text style={{ color: C.accent, fontSize: 16 }}>‹ Wróć do konta {acctKey}</Text></TouchableOpacity>
      <Text style={[s.title, { marginTop: 10 }]}>{p.base} <Text style={{ color: dirColor(p.side) }}>{p.side}</Text></Text>
      <Text style={s.small}>Konto {acctKey} · {p.mode === 'donch' ? `trend dzienny (${p.donchPart === 'A5' ? 'część A5+C6' : 'część A1'})` : botIv(p)} · {closed ? `zamknięta: ${p.reason}` : 'otwarta'}</Text>
      {roi !== null ? (
        <View style={[s.card, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
          <View><Text style={{ color: roi >= 0 ? C.up : C.down, fontSize: 26, fontWeight: '900' }}>{roiTxt(roi)}</Text><Text style={s.small}>{closed ? 'wynik po kosztach' : `cena teraz ${fmtPrice(p.lastClose)}`}</Text></View>
          <View style={{ alignItems: 'flex-end' }}>
            {usd !== null ? <Text style={{ color: usd >= 0 ? C.up : C.down, fontSize: 18, fontWeight: '800' }}>{usd >= 0 ? '+' : '−'}{Math.abs(usd).toFixed(2)} $</Text> : null}
            {typeof r === 'number' && isFinite(r) ? <Text style={[s.small, { color: r >= 0 ? C.up : C.down, fontWeight: '700' }]}>{r >= 0 ? '+' : ''}{r.toFixed(2)}R</Text> : null}
          </View>
        </View>) : null}
      <PositionChart p={p} />
      <View style={s.card}>
        <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>💡 Skąd pomysł na tę pozycję</Text>
        {posIdea(p, acct).map((t, i) => <Text key={i} style={[s.li, { marginTop: 6 }]}>{t}</Text>)}
      </View>
      <View style={s.card}>
        <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>📋 Szczegóły</Text>
        {row('Wejście', `${fmtPrice(p.entry)} · ${fmtDate(p.openedAt)}`)}
        {row(closed ? 'Stop na koniec' : 'Stop teraz', fmtPrice(p.stop), C.down)}
        {p.stop0 > 0 && Math.abs(p.stop0 / p.stop - 1) > 0.002 ? row('Stop startowy', fmtPrice(p.stop0), C.down) : null}
        {row('Cel', p.mode === 'donch' ? 'bez stałego celu' : fmtPrice(p.target), C.up)}
        {closed ? row('Wyjście', `${fmtPrice(p.exit)} · ${fmtDate(p.closedAt)}`, C.warn) : row('Koniec', p.mode === 'donch' ? 'bez limitu czasu' : fmtDate(p.end))}
        {row('Ryzyko', `${(p.risk || 0).toFixed(2)} $`)}
        {p.qty > 0 ? row('Wielkość pozycji', `${(p.entry * p.qty).toFixed(2)} $`) : null}
        {closed && p.fees > 0 ? row('Opłaty i poślizg', `−${p.fees.toFixed(2)} $`) : null}
      </View>
      {logs.length ? (
        <View style={s.card}>
          <Text style={{ color: C.text, fontWeight: '800', fontSize: 15 }}>🗒️ Z dziennika bota</Text>
          {logs.map((l, i) => <Text key={i} style={[s.small, { marginTop: 6 }]}>{l}</Text>)}
        </View>) : null}
      <Text style={s.small}>Tylko wirtualnie – to nie jest porada inwestycyjna.</Text>
    </ScrollView>
  );
}
const botIv = p => (p.iv === '1h' ? '24 godz.' : p.iv === '7dd' ? '7 dni' : p.iv === '1d' ? '14 dni' : p.iv === '4h' ? '3 dni' : 'horyzont ?');
function BotScreen({ onBack }) {
  const [data, setB] = useState(null); const [err, setErr] = useState(null); const [sel, setSel] = useState('A'); const [pos, setPos] = useState(null);
  useEffect(() => {
    fetch(BOT_URL + '?t=' + Date.now()).then(r => (r.ok ? r.json() : null)).then(j => (j ? setB(j) : setErr('Bot jeszcze nie ma danych – pojawią się po najbliższym skanie.'))).catch(() => setErr('Nie udało się pobrać danych bota.'));
  }, []);
  const back = <TouchableOpacity onPress={onBack}><Text style={{ color: C.accent, fontSize: 16 }}>‹ Wróć do aplikacji</Text></TouchableOpacity>;
  if (err) return <ScrollView contentContainerStyle={s.page}>{back}<Text style={[s.small, { marginTop: 12 }]}>{err}</Text></ScrollView>;
  if (!data) return <View style={{ marginTop: 40 }}><ActivityIndicator color={C.accent} /></View>;
  const accounts = data.accounts || { A: { name: 'Duży zysk 2:1', ...data } };
  const cfg = data.cfg || {};
  const eqOf = a => (a.equity.length ? a.equity[a.equity.length - 1][2] : a.balance);
  const start = cfg.startBalance || 1000;
  const b = accounts[sel] || Object.values(accounts)[0];
  if (pos) return <PositionDetail p={pos} acct={b} acctKey={sel in accounts ? sel : Object.keys(accounts)[0]} onBack={() => setPos(null)} />;
  const eq = eqOf(b), chg = (eq / start - 1) * 100;
  const wins = b.closed.filter(c => c.net > 0).length, n = b.closed.length;
  const sumNet = b.closed.reduce((x, c) => x + c.net, 0), fees = b.closed.reduce((x, c) => x + (c.fees || 0), 0);
  const days = Math.max(1, (Date.now() - b.startedAt) / 864e5);
  let peak = -Infinity, dd = 0; for (const e of b.equity) { peak = Math.max(peak, e[2]); dd = Math.max(dd, (peak - e[2]) / peak); }
  return (
    <ScrollView contentContainerStyle={s.page}>
      {back}
      <Text style={[s.title, { marginTop: 10 }]}>🤖 Mój bot</Text>
      <Text style={s.small}>Tryb: <Text style={{ color: C.warn, fontWeight: '800' }}>NA SUCHO</Text> – {Object.keys(accounts).length} wirtualnych kont po {start} USDT, prawdziwe ceny BingX, z opłatami i poślizgiem. Aktualizacja {fmtDate(data.updatedAt || b.updatedAt)}.</Text>
      {data.resetNote ? <Text style={[s.small, { color: C.accent }]}>{data.resetNote}</Text> : null}
      {(data.archive || []).slice(0, 1).map(ar => (
        <Text key={ar.until} style={s.small}>Poprzedni okres (do {fmtDate(ar.until)}, stare zasady): {Object.entries(ar.accounts).map(([k, a]) => `${k} ${a.balance >= 1000 ? '+' : ''}${((a.balance / 1000 - 1) * 100).toFixed(1)}% (${a.wins}/${a.n})`).join(' · ')} – zapisany w archiwum.</Text>
      ))}
      {Object.entries(accounts).map(([k, a]) => {
        const e = eqOf(a), c = (e / start - 1) * 100;
        return (
          <TouchableOpacity key={k} onPress={() => setSel(k)} style={[s.card, { borderColor: sel === k ? C.accent : C.line, flexDirection: 'row', alignItems: 'center' }]}>
            <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
              <Text style={{ color: C.text, fontWeight: '800' }}>{k} · {a.name}</Text>
              <Text style={s.small}>{a.closed.length} transakcji · otwarte {a.positions.length}</Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ color: C.text, fontWeight: '900', fontSize: 17 }}>{e.toFixed(0)} $</Text>
              <Text style={{ color: c >= 0 ? C.up : C.down, fontWeight: '800' }}>{c >= 0 ? '+' : ''}{c.toFixed(2)}%</Text>
            </View>
          </TouchableOpacity>
        );
      })}
      <View style={s.card}>
        <Text style={{ color: C.text, fontWeight: '800' }}>{sel} · {b.name}</Text>
        {b.desc ? <Text style={s.small}>{b.desc}</Text> : null}
        <Text style={{ color: C.text, fontSize: 28, fontWeight: '900', marginTop: 6 }}>{eq.toFixed(2)} USDT</Text>
        <Text style={{ color: chg >= 0 ? C.up : C.down, fontWeight: '800' }}>{chg >= 0 ? '+' : ''}{chg.toFixed(2)}% od startu · {days.toFixed(0)} dni · największy spadek {(dd * 100).toFixed(1)}%</Text>
        {b.realistic ? <Text style={s.small}>Realistycznie (większy poślizg na mało płynnych coinach): <Text style={{ color: b.realistic.pct >= 0 ? C.up : C.down, fontWeight: '800' }}>{b.realistic.balance.toFixed(0)} $ ({b.realistic.pct >= 0 ? '+' : ''}{b.realistic.pct.toFixed(1)}%)</Text></Text> : null}
        <View style={{ marginTop: 10 }}><Sparkline data={b.equity.map(e => e[2])} h={60} /></View>
        {b.varStats && b.varStats.rows ? (
          <Advanced>
          <View style={[s.box, { borderColor: C.line, marginTop: 10 }]}>
            <Text style={{ color: C.text, fontWeight: '800' }}>Warianty w cieniu</Text>
            <Text style={s.small}>Tylko pomiar od 10.12, bez wpływu na handel: te same zielone scenariusze liczone w kilku wersjach (wejście od razu, wynik w R bez kosztów). Rozliczone: {b.varStats.rows[0].n} · w trakcie: {b.varStats.open}. Decyzja 28.12.</Text>
            {b.varStats.rows.map((r, i) => (
              <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
                <Text style={[s.li, { flex: 1, marginRight: 8, fontWeight: i === 0 ? '800' : '400' }]}>{VAR_LABELS[i] || r.name} <Text style={s.meta}>({r.n})</Text></Text>
                <Text style={{ color: r.sumR >= 0 ? C.up : C.down, fontWeight: '800' }}>{r.n ? pct0(r.win) : '–'} · {r.sumR >= 0 ? '+' : ''}{r.sumR}R</Text>
              </View>
            ))}
          </View>
          </Advanced>
        ) : null}
        <Text style={[s.li, { marginTop: 8 }]}>Zamknięte: <Text style={{ fontWeight: '800' }}>{n}</Text> · na plus: {wins} ({n ? pct0(wins / n) : '–'})</Text>
        <Text style={s.li}>Wynik zamkniętych: <Text style={{ color: sumNet >= 0 ? C.up : C.down, fontWeight: '800' }}>{sumNet >= 0 ? '+' : ''}{sumNet.toFixed(2)} USDT</Text> · opłaty i poślizg: −{fees.toFixed(2)} USDT</Text>
        {b.observe ? <Text style={[s.li, { color: C.warn, fontWeight: '700' }]}>Tryb obserwacji od {fmtDate(b.observe.since)}: {b.observe.reason} – bot nie otwiera nowych pozycji.</Text> : null}
        {b.lastScan ? <Text style={s.small}>Ostatni skan: nowe {b.lastScan.opened} · long {b.lastScan.long} / short {b.lastScan.short}{Object.keys(b.lastScan.rejected || {}).length ? ' · pominięte: ' + Object.entries(b.lastScan.rejected).map(([k, v]) => `${k} (${v})`).join(', ') : ''}</Text> : null}
        {b.openRiskPct !== undefined ? <Text style={s.li}>Możliwa strata otwartych pozycji (przy stopach, z kosztami): {b.openRiskPct}% equity · limit {((cfg.maxOpenRisk || 0.05) * 100).toFixed(0)}%{b.day && b.day.halted ? ' · dziś limit dzienny – brak nowych wejść' : ''}</Text> : null}
        <Text style={s.small}>Wspólne zasady: ryzyko {((cfg.riskPct || 0.01) * 100).toFixed(0)}% equity na pozycję (z prowizjami) · łącznie maks. {((cfg.maxOpenRisk || 0.05) * 100).toFixed(0)}% w otwartych pozycjach · maks. {cfg.maxOpen || 5} pozycji · dźwignia łącznie maks. {cfg.maxLeverage || 3}× · po stracie {((cfg.dailyLossPct || 0.03) * 100).toFixed(0)}% equity w ciągu dnia (czas polski) – przerwa do jutra.</Text>
        <Text style={s.small}>Mierzone dokładnie: ceny i świece BingX, prowizje 0,05% i zakładany poślizg 0,05% na stronę. Przybliżone: poślizg przy dużych ruchach, kolejność ruchów wewnątrz świecy (gdy w jednej świecy jest cel i stop, liczymy stop), funding nie jest liczony. Rozliczanie wg metody 2 od 17.11.2026 (świece 5-minutowe, każda raz).</Text>
      </View>
      <Text style={s.h3}>Otwarte pozycje ({b.positions.length})</Text>
      <Text style={s.small}>Kliknij pozycję, żeby zobaczyć wykres, wejście i skąd wziął się pomysł.</Text>
      {b.positions.length ? b.positions.map(p => (
        <TouchableOpacity key={p.id} style={s.row} onPress={() => setPos(p)}>
          <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
            <Text style={{ color: C.text, fontWeight: '700' }}>{p.base} <Text style={{ color: dirColor(p.side) }}>{p.side}</Text> <Text style={s.meta}>· {p.mode === 'donch' ? `trend dzienny · ${p.donchPart === 'A5' ? 'część A5+C6' : 'część A1'}` : (p.iv === '1h' ? '24 godz.' : p.iv === '7dd' ? '7 dni' : p.iv === '1d' ? (p.mode === 'copy' ? '14 dni' : 'do 42 dni') : '3 dni')} · {p.mode === 'donch' ? (p.donchPart === 'A5' ? 'stop idzie 3 ATR za ceną' : 'wyjście po kanale 10 dni') : p.mode === 'trader' ? 'trader 2:1 (z potwierdzeniem)' : p.mode === 'copytrail' ? 'kopia + ciągnięcie zysku' : p.mode === 'ind' ? 'wskaźniki 2:1' : p.mode === 'copy' ? 'kopia aplikacji 2:1' : p.mode === 'trend' ? 'z trendem' : p.mode === 'equal' ? '1:1' : p.mode === 'safe' ? '1:2' : '2:1'}</Text></Text>
            <Text style={s.small}>wejście {fmtPrice(p.entry)} · {p.chandelier || p.mode === 'donch' ? 'bez stałego celu (stop idzie za ceną)' : `cel ${fmtPrice(p.target)}`} · stop {fmtPrice(p.stop)}{p.chandelier && p.setup ? ` · ${p.setup}` : ''}</Text>
            <Text style={s.small}>od {fmtDate(p.openedAt)} · {p.mode === 'donch' ? 'bez limitu czasu' : `koniec ${fmtDate(p.end)}`} · ryzyko {p.risk.toFixed(2)} USDT</Text>
          </View>
          {p.lastClose > 0 && p.entry > 0 ? (() => { const sd = p.side === 'LONG' ? 1 : -1, roi = sd * (p.lastClose / p.entry - 1) * 100, usd = sd * (p.lastClose - p.entry) * (p.qty || 0); return (
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ color: roi >= 0 ? C.up : C.down, fontWeight: '800' }}>{roiTxt(roi)}</Text>
              <Text style={[s.meta, { color: usd >= 0 ? C.up : C.down }]}>{usd >= 0 ? '+' : '−'}{Math.abs(usd).toFixed(2)} $</Text>
            </View>); })() : null}
          <Text style={{ color: C.mute, fontSize: 20, marginLeft: 6 }}>›</Text>
        </TouchableOpacity>
      )) : <Text style={s.small}>Brak – bot czeka na odpowiednie scenariusze.</Text>}
      {b.pending && b.pending.length ? <Text style={s.small}>Czekające zlecenia z limitem: {b.pending.map(o => `${o.base} ${o.side} (${botIv(o)}) po ${fmtPrice(o.limit)}`).join(' · ')} (ważne 1 godz.)</Text> : null}
      <Text style={s.h3}>Ostatnie zamknięte</Text>
      {b.closed.length ? b.closed.slice(0, 30).map(c => (
        <TouchableOpacity key={c.id + c.closedAt} style={s.row} onPress={() => setPos(c)}>
          <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
            <Text style={{ color: C.text, fontWeight: '700' }}>{c.base} <Text style={{ color: dirColor(c.side) }}>{c.side}</Text> <Text style={s.meta}>· {botIv(c)} · {c.reason} · {c.mode === 'trader' ? 'trader 2:1 (z potwierdzeniem)' : c.mode === 'copytrail' ? 'kopia + ciągnięcie zysku' : c.mode === 'ind' ? 'wskaźniki 2:1' : c.mode === 'copy' ? 'kopia aplikacji 2:1' : c.mode === 'trend' ? 'z trendem' : c.mode === 'equal' ? '1:1' : c.mode === 'safe' ? '1:2' : '2:1'}</Text></Text>
            <Text style={s.small}>{fmtDate(c.openedAt)} → {fmtDate(c.closedAt)}</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={{ color: c.net >= 0 ? C.up : C.down, fontWeight: '800' }}>{c.net >= 0 ? '+' : ''}{c.net.toFixed(2)} $</Text>
            {c.entry > 0 && c.qty > 0 ? <Text style={[s.meta, { color: c.net >= 0 ? C.up : C.down, fontWeight: '700' }]}>{roiTxt(c.net / (c.entry * c.qty) * 100)}</Text> : null}
          </View>
          <Text style={{ color: C.mute, fontSize: 20, marginLeft: 6 }}>›</Text>
        </TouchableOpacity>
      )) : <Text style={s.small}>Jeszcze żadna pozycja się nie zamknęła.</Text>}
      <Text style={s.h3}>Dziennik</Text>
      {(b.log || []).slice(0, 20).map((l, i) => <Text key={i} style={s.small}>{l.replace(/^(\d{4}-\d\d-\d\dT\d\d:\d\d)/, m => fmtDate(Date.parse(m + ':00Z')))}</Text>)}
    </ScrollView>
  );
}


// ---------- Wygląd w stylu Revolut: górny pasek, widżety, pływający dolny pasek ----------
function RoundBtn({ icon, onPress, label, active }) {
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.75} accessibilityLabel={label}
      style={{ width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: active ? C.accent : (C.dark ? C.card + 'e6' : 'rgba(255,255,255,0.75)'), borderWidth: 1, borderColor: C.dark ? C.line + 'aa' : C.line, ...(Platform.OS === 'web' ? { backdropFilter: 'blur(14px)' } : {}) }}>
      <Ionicons name={icon} size={21} color={active ? C.bg : C.text} />
    </TouchableOpacity>
  );
}
function TopBar({ onSearch, onResults, onSettings, settingsOpen }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <TouchableOpacity onPress={onSettings} activeOpacity={0.8} accessibilityLabel="Ustawienia: motyw i język">
        <Image source={require('./assets/icon.png')} style={{ width: 46, height: 46, borderRadius: 23, borderWidth: settingsOpen ? 2 : 1, borderColor: settingsOpen ? C.accent : (C.dark ? C.line : C.line) }} />
      </TouchableOpacity>
      <TouchableOpacity onPress={onSearch} activeOpacity={0.8}
        style={{ flex: 1, height: 46, borderRadius: 23, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, backgroundColor: C.dark ? C.card + 'e6' : 'rgba(255,255,255,0.75)', borderWidth: 1, borderColor: C.dark ? C.line + 'aa' : C.line, ...(Platform.OS === 'web' ? { backdropFilter: 'blur(14px)' } : {}) }}>
        <Ionicons name="search" size={19} color={C.text} />
        <Text style={{ color: C.mute, fontSize: 15 }} numberOfLines={1}>Szukaj coina</Text>
      </TouchableOpacity>
      <RoundBtn icon="stats-chart" label="Wyniki" onPress={onResults} />
    </View>
  );
}
// zwijanie widżetów – stan zapamiętany na urządzeniu
const FOLD_KEY = 'tj_fold_v1'; const foldSubs = new Set(); let foldMem = {};
function readFold() { try { if (globalThis.localStorage) return JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch (e) { } return foldMem; }
function writeFold(o) { foldMem = o; try { globalThis.localStorage && localStorage.setItem(FOLD_KEY, JSON.stringify(o)); } catch (e) { } foldSubs.forEach(f => f(o)); }
function useFolds() { const [o, setO] = useState(readFold); useEffect(() => { foldSubs.add(setO); return () => { foldSubs.delete(setO); }; }, []); return o; }
const WIDGET_IDS = ['results', 'tiles', 'market', 'movers', 'sectors'];
function FoldBtn({ id }) {
  const f = useFolds(), open = !f[id];
  return (
    <TouchableOpacity onPress={() => writeFold({ ...readFold(), [id]: open })} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityLabel={open ? 'Zwiń' : 'Rozwiń'}
      style={{ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: C.dark ? C.card2 : 'rgba(225,228,245,0.9)' }}>
      <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={17} color={C.mute} />
    </TouchableOpacity>
  );
}
function WidgetHead({ id, title, onTitle, right }) {
  const open = !useFolds()[id];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: open ? 6 : 0 }}>
      <View style={{ flex: 1 }}><WidgetTitle onPress={onTitle} flat>{title}</WidgetTitle></View>
      {open && right ? right : null}
      <FoldBtn id={id} />
    </View>
  );
}
function DashHead() {
  const f = useFolds(), allClosed = WIDGET_IDS.every(k => f[k]);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 16 }}>
      <Text style={{ color: C.text, fontSize: 18, fontWeight: '800' }}>Pulpit</Text>
      <TouchableOpacity onPress={() => { const o = { ...readFold() }; for (const k of WIDGET_IDS) o[k] = !allClosed; writeFold(o); }} activeOpacity={0.7}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: C.dark ? C.card + 'e6' : 'rgba(255,255,255,0.75)' }}>
        <Ionicons name={allClosed ? 'chevron-down' : 'chevron-up'} size={15} color={C.accent} />
        <Text style={{ color: C.accent, fontSize: 13, fontWeight: '700' }}>{allClosed ? 'Rozwiń wszystko' : 'Zwiń wszystko'}</Text>
      </TouchableOpacity>
    </View>
  );
}
function WidgetTitle({ children, onPress, flat }) {
  return (
    <TouchableOpacity onPress={onPress} disabled={!onPress} activeOpacity={0.7} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: flat ? 0 : 6 }}>
      <Text style={{ color: C.mute, fontSize: 15, fontWeight: '600' }}>{children}</Text>
      {onPress ? <Ionicons name="chevron-forward" size={16} color={C.mute} /> : null}
    </TouchableOpacity>
  );
}
function IconCircle({ icon, color, text }) {
  return (
    <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>
      {icon ? <Ionicons name={icon} size={21} color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>{text}</Text>}
    </View>
  );
}
function ResultsWidget({ onOpen }) {
  const rs = 2; // 15.12.2026: jedne zasady – history2.json
  const [hs, setHs] = useState({});
  useEffect(() => {
    if (!SERVER_ON || hs[rs]) return;
    fetch((rs === 2 ? HISTORY2_URL : HISTORY_URL) + '?t=' + Date.now()).then(r => (r.ok ? r.json() : [])).then(j => setHs(o => ({ ...o, [rs]: Array.isArray(j) ? j : [] }))).catch(() => setHs(o => ({ ...o, [rs]: [] })));
  }, [rs]);
  const open = !useFolds().results;
  const h = hs[rs];
  const td = useTrend();
  const tc = (td ? td.items : []).filter(p => p.status === 'closed').map(p => ({ rt: p.r }));
  const rows = h ? [['trend', 'Trend', 'pulse', '#5b8def'], ['7dd', '7 dni', 'trending-up', '#8b5cf6'], ['1d', '14 dni', 'calendar', '#f97316']].map(([iv, t, ic, col]) => ({ iv, t, ic, col, tr: iv === 'trend' ? { ...sumStat(tc), pending: (td ? td.items : []).filter(p => p.status === 'open').length } : { ...sumStat(settledNet(h, iv).filter(p => p.t >= SINCE)), pending: E.trailStats(h.filter(p => p.t >= SINCE), iv).pending } })) : [];
  const fmtR = r => `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(1)}R`;
  const fmtUsd = v => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(0)} $`;
  return (
    <View style={s.card}>
      <WidgetHead id="results" title="Wyniki modelu na żywo" onTitle={onOpen} />
      {!open ? <Text style={[s.meta, { marginTop: 4 }]}>{rows.map(r => `${r.t}: ${r.tr.n ? fmtUsd(r.tr.sumR * 10) : '–'}`).join('   ')}</Text> : (
        <TouchableOpacity activeOpacity={0.9} onPress={onOpen}>
          <Text style={[s.meta, { marginBottom: 4 }]}>Od 18.12 · każdy horyzont osobno · symulacja na żywo, po kosztach 0,2% na stronę · 10 $ ryzyka na scenariusz</Text>
          {!h ? <ActivityIndicator color={C.accent} style={{ marginVertical: 12 }} /> : rows.map(r => {
            const small = r.tr.n < 30;
            return (
              <View key={r.iv} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 }}>
                <IconCircle icon={r.ic} color={r.col} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: C.text, fontSize: 16, fontWeight: '600' }}>{r.t}</Text>
                  <Text style={s.meta}>{r.tr.n} rozliczonych · {r.tr.n ? pct0(r.tr.win / r.tr.n) + ' na plus' : '–'}{r.tr.pending ? ` · w toku ${r.tr.pending}` : ''}</Text>
                  {small && r.tr.n ? <Text style={[s.meta, { color: C.warn }]}>mała próba – wynik może być przypadkowy</Text> : null}
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ color: !r.tr.n ? C.mute : r.tr.sumR >= 0 ? C.up : C.down, fontSize: 17, fontWeight: '800' }}>{r.tr.n ? fmtUsd(r.tr.sumR * 10) : '–'}</Text>
                  <Text style={s.meta}>{r.tr.n ? fmtR(r.tr.sumR) : ''}</Text>
                </View>
              </View>
            );
          })}
        </TouchableOpacity>
      )}
    </View>
  );
}
function Seg({ items, value, onChange }) {
  return (
    <View style={{ flexDirection: 'row', backgroundColor: C.card2, borderRadius: 999, padding: 3 }}>
      {items.map(([k, t]) => (
        <TouchableOpacity key={String(k)} onPress={() => onChange(k)} style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: value === k ? (C.dark ? C.line : '#fff') : 'transparent' }}>
          <Text style={{ color: value === k ? C.text : C.mute, fontSize: 12, fontWeight: '700' }}>{t}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}
function MarketWidget({ coins, onPick, onAll }) {
  const pick = ['BTC', 'ETH', 'SOL'].map(b => coins.find(c => c.base === b && c.ex === 'binance') || coins.find(c => c.base === b)).filter(Boolean);
  if (!pick.length) return null;
  const col = { BTC: '#f7931a', ETH: '#627eea', SOL: '#14b8a6' };
  const open = !useFolds().market;
  return (
    <View style={s.card}>
      <WidgetHead id="market" title="Rynek teraz" onTitle={onAll} />
      {!open ? <Text style={[s.meta, { marginTop: 4 }]}>{pick.map(c => `${c.base} ${c.chg >= 0 ? '▲' : '▼'}${Math.abs(c.chg).toFixed(1)}%`).join('   ')}</Text> : null}
      {open && pick.map(c => (
        <TouchableOpacity key={c.base} onPress={() => onPick(c)} activeOpacity={0.7} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 }}>
          <IconCircle text={c.base} color={col[c.base] || C.accent} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: C.text, fontSize: 16, fontWeight: '600' }}>{c.base}</Text>
            <Text style={s.meta}>{fmtVol(c.qv)} obrotu</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={{ color: C.text, fontSize: 16, fontWeight: '600' }}>{fmtPrice(c.price)} $</Text>
            <Text style={{ color: c.chg >= 0 ? C.up : C.down, fontSize: 14, fontWeight: '600' }}>{c.chg >= 0 ? '▲' : '▼'} {Math.abs(c.chg).toFixed(2)}%</Text>
          </View>
        </TouchableOpacity>
      ))}
    </View>
  );
}

const uniqBase = coins => { const m = {}; for (const c of coins) { const o = m[c.base]; if (!o || (c.ex === 'binance' && o.ex !== 'binance')) m[c.base] = c; } return Object.values(m); };
function QuickActions({ onLong, onShort, onResults, onGuide }) {
  const items = [['trending-up', 'Longi', onLong, C.up], ['trending-down', 'Shorty', onShort, C.down], ['stats-chart', 'Wyniki', onResults, C.accent], ['book', 'Poradnik', onGuide, C.violet]];
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-around', marginTop: 18 }}>
      {items.map(([ic, t, fn, col]) => (
        <TouchableOpacity key={ic} onPress={fn} activeOpacity={0.75} style={{ alignItems: 'center', width: 76 }}>
          <View style={{ width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: C.dark ? C.card + 'e6' : 'rgba(255,255,255,0.8)', borderWidth: 1, borderColor: C.dark ? C.line + 'aa' : C.line, ...(Platform.OS === 'web' ? { backdropFilter: 'blur(14px)' } : {}) }}>
            <Ionicons name={ic} size={24} color={col} />
          </View>
          <Text style={{ color: C.text, fontSize: 12.5, fontWeight: '600', marginTop: 6 }}>{t}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}
function Tile({ icon, color, title, children, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} disabled={!onPress} activeOpacity={0.85} style={[s.card, { flex: 1, marginTop: 0, padding: 16, minHeight: 138 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={icon} size={15} color="#fff" /></View>
        <Text style={{ color: C.mute, fontSize: 13, fontWeight: '600', flex: 1 }} numberOfLines={1}>{title}</Text>
      </View>
      {children}
    </TouchableOpacity>
  );
}
function TileGrid({ coins, greenN, greenRows, generatedAt, onHorizon, onPickGreen }) {
  const [showG, setShowG] = useState(false); // false | 'all' | '1h' | '4h' | '1d'
  const u = uniqBase(coins).filter(c => c.qv >= 1e6);
  const up = u.filter(c => c.chg > 0).length, share = u.length ? up / u.length : 0;
  // 23.12.2026: trend BTC jak w Trendzie – względem średniej ze 100 dni (wcześniej 24 godz., co myliło)
  const reg = (useTrend() || {}).btc;
  const bt = !reg || typeof reg.up !== 'boolean' ? null : typeof reg.er === 'number' && reg.er < 0.15 ? 0 : reg.up ? 1 : -1;
  const btT = bt === null ? '–' : bt > 0.5 ? 'Wzrostowy' : bt < -0.5 ? 'Spadkowy' : 'Boczny';
  const btC = bt === null ? C.mute : bt > 0.5 ? C.up : bt < -0.5 ? C.down : C.side;
  const btI = bt === null ? 'remove' : bt > 0.5 ? 'arrow-up' : bt < -0.5 ? 'arrow-down' : 'swap-horizontal';
  const totG = Object.values(greenN || {}).reduce((a, b) => a + b, 0);
  const mins = generatedAt ? Math.max(0, Math.round((Date.now() - new Date(generatedAt)) / 6e4)) : null;
  const next = mins === null ? null : Math.max(1, 61 - (mins % 60));
  const open = !useFolds().tiles;
  const big = { color: C.text, fontSize: 26, fontWeight: '800', letterSpacing: -0.5 };
  if (!open) return (
    <View style={[s.card, { flexDirection: 'row', alignItems: 'center', gap: 8 }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.mute, fontSize: 15, fontWeight: '600' }}>Przegląd rynku</Text>
        <Text style={[s.meta, { marginTop: 4 }]}>{pct0(share)} na plusie · BTC: <Text style={{ color: btC, fontWeight: '700' }}>{btT}</Text> · zielone: {totG}{next === null ? '' : ` · skan za ${next} min`}</Text>
      </View>
      <FoldBtn id="tiles" />
    </View>
  );
  return (
    <View style={{ marginTop: 14, gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 }}>
        <Text style={{ color: C.mute, fontSize: 15, fontWeight: '600' }}>Przegląd rynku</Text>
        <FoldBtn id="tiles" />
      </View>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Tile icon="pulse" color="#ec4899" title="Nastrój rynku">
          <Text style={big}>{pct0(share)}</Text>
          <Text style={s.meta}>coinów na plusie dziś</Text>
          <View style={{ flexDirection: 'row', height: 6, borderRadius: 3, overflow: 'hidden', marginTop: 10, backgroundColor: C.down }}>
            <View style={{ width: `${Math.round(share * 100)}%`, backgroundColor: C.up }} />
          </View>
        </Tile>
        <Tile icon="logo-bitcoin" color="#f7931a" title="Trend BTC">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name={btI} size={22} color={btC} />
            <Text style={[big, { color: btC, fontSize: 22 }]}>{btT}</Text>
          </View>
          <Text style={[s.meta, { marginTop: 4 }]}>cena względem średniej ze 100 dni · tak samo ocenia go Trend</Text>
        </Tile>
      </View>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Tile icon="checkmark-circle" color={C.up} title="Zielone teraz" onPress={() => setShowG(showG ? false : 'all')}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={big}>{totG}</Text>
            <Ionicons name={showG ? 'chevron-up' : 'chevron-down'} size={18} color={C.mute} />
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
            {HORIZONS.map(([k, t]) => (
              <TouchableOpacity key={k} onPress={() => setShowG(showG === k ? false : k)} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: greenN[k] ? C.up + '26' : C.card2, borderWidth: 1, borderColor: showG === k ? C.up : 'transparent' }}>
                <Text style={{ color: greenN[k] ? C.up : C.mute, fontSize: 11.5, fontWeight: '700' }}>{HSHORT[k] || k} · {greenN[k] || 0}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </Tile>
        <Tile icon="time" color="#0ea5e9" title="Skaner">
          <Text style={big}>{next === null ? '–' : `${next} min`}</Text>
          <Text style={s.meta}>do następnego skanu</Text>
          <Text style={[s.meta, { marginTop: 6 }]}>{mins === null ? '' : `ostatni ${mins} min temu`}</Text>
        </Tile>
      </View>
      {showG ? (
        <View style={[s.card, { marginTop: 0 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <Text style={{ color: C.mute, fontSize: 15, fontWeight: '600' }}>Zielone scenariusze teraz</Text>
            <TouchableOpacity onPress={() => setShowG(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}><Ionicons name="close" size={20} color={C.mute} /></TouchableOpacity>
          </View>
          <Chips items={[['all', 'Wszystkie'], ...HORIZONS.map(([k]) => [k, `${HSHORT[k] || k} · ${greenN[k] || 0}`])]} value={showG} onChange={setShowG} />
          {!(showG === 'all' ? totG : greenN[showG]) ? <Text style={[s.meta, { marginTop: 8 }]}>Teraz żaden coin nie spełnia wszystkich warunków. Zajrzyj po następnym skanie.</Text> : null}
          {HORIZONS.filter(([k]) => showG === 'all' || showG === k).map(([k, t]) => (greenRows[k] || []).map(r => {
            const lg = r.d.dir === 'LONG', cat = E.CATS[catKey(r.coin)] || E.CATS.other;
            return (
              <TouchableOpacity key={k + r.coin.ex + r.coin.sym} onPress={() => onPickGreen(r.coin, k)} activeOpacity={0.7} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 9 }}>
                <IconCircle text={r.coin.base.slice(0, 3)} color={cat.color} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: C.text, fontSize: 16, fontWeight: '600' }}>{r.coin.base}</Text>
                  <Text style={s.meta}>{t} · {cat.label}</Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ color: lg ? C.up : C.down, fontSize: 13, fontWeight: '800' }}>{lg ? '▲ LONG' : '▼ SHORT'}</Text>
                  <Text style={{ color: C.text, fontSize: 16, fontWeight: '700' }}>{pct0(r.d.p)}</Text>
                </View>
                <Ionicons name="chevron-forward" size={16} color={C.mute} />
              </TouchableOpacity>
            );
          }))}
          {totG ? <Text style={[s.meta, { marginTop: 6 }]}>% = szansa scenariusza wg statystyki · dotknij, żeby zobaczyć cel i stop</Text> : null}
        </View>
      ) : null}
    </View>
  );
}
function MoversWidget({ coins, onPick }) {
  const [side, setSide] = useState('up');
  const open = !useFolds().movers;
  const u = uniqBase(coins).filter(c => c.qv >= 5e6 && typeof c.chg === 'number');
  const list = u.sort((a, b) => (side === 'up' ? b.chg - a.chg : a.chg - b.chg)).slice(0, 5);
  if (!list.length) return null;
  return (
    <View style={s.card}>
      <WidgetHead id="movers" title="Najwięksi ruszający" right={
        <View style={{ flexDirection: 'row', backgroundColor: C.card2, borderRadius: 999, padding: 3 }}>
          {[['up', 'Rosną'], ['down', 'Spadają']].map(([k, t]) => (
            <TouchableOpacity key={k} onPress={() => setSide(k)} style={{ paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: side === k ? (C.dark ? C.line : '#fff') : 'transparent' }}>
              <Text style={{ color: side === k ? C.text : C.mute, fontSize: 12.5, fontWeight: '700' }}>{t}</Text>
            </TouchableOpacity>
          ))}
        </View>
      } />
      {!open ? <Text style={[s.meta, { marginTop: 4 }]}>{list.slice(0, 3).map(c => `${c.base} ${c.chg >= 0 ? '+' : '−'}${Math.abs(c.chg).toFixed(0)}%`).join('   ')}</Text> : null}
      {open && list.map(c => {
        const cat = E.CATS[catKey(c)] || E.CATS.other;
        return (
          <TouchableOpacity key={c.base} onPress={() => onPick(c)} activeOpacity={0.7} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 9 }}>
            <IconCircle text={c.base.slice(0, 3)} color={cat.color} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: C.text, fontSize: 16, fontWeight: '600' }}>{c.base}</Text>
              <Text style={s.meta}>{cat.label} · {fmtVol(c.qv)}</Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ color: C.text, fontSize: 15, fontWeight: '600' }}>{fmtPrice(c.price)} $</Text>
              <Text style={{ color: c.chg >= 0 ? C.up : C.down, fontSize: 14, fontWeight: '700' }}>{c.chg >= 0 ? '▲' : '▼'} {Math.abs(c.chg).toFixed(2)}%</Text>
            </View>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}
function SectorsWidget({ coins, onCat }) {
  const g = {};
  for (const c of uniqBase(coins)) { if (!(c.qv >= 1e6) || typeof c.chg !== 'number') continue; const k = catKey(c); (g[k] = g[k] || []).push(Math.max(-30, Math.min(30, c.chg))); }
  const rows = Object.entries(g).filter(([, a]) => a.length >= 3).map(([k, a]) => [k, a.reduce((x, y) => x + y, 0) / a.length, a.length]).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return null;
  const open = !useFolds().sectors;
  const mx = Math.max(...rows.map(r => Math.abs(r[1])), 0.1);
  return (
    <View style={s.card}>
      <WidgetHead id="sectors" title="Sektory dziś" />
      {!open ? <Text style={[s.meta, { marginTop: 4 }]}>{rows.slice(0, 2).concat(rows.length > 2 ? [rows[rows.length - 1]] : []).map(([k, v]) => `${(E.CATS[k] || E.CATS.other).label} ${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`).join('   ')}</Text> : null}
      {open && rows.map(([k, v, n]) => {
        const cat = E.CATS[k] || E.CATS.other, w = Math.max(3, Math.round(Math.abs(v) / mx * 100));
        return (
          <TouchableOpacity key={k} onPress={() => onCat(k)} activeOpacity={0.7} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7 }}>
            <Text style={{ fontSize: 18, width: 26 }}>{CAT_ICON[k] || CAT_ICON.other}</Text>
            <Text style={{ color: C.text, fontSize: 14.5, fontWeight: '600', width: 92 }} numberOfLines={1}>{cat.label}</Text>
            <View style={{ flex: 1, height: 8, borderRadius: 4, backgroundColor: C.card2, overflow: 'hidden' }}>
              <View style={{ width: `${w}%`, height: 8, borderRadius: 4, backgroundColor: v >= 0 ? C.up : C.down }} />
            </View>
            <Text style={{ color: v >= 0 ? C.up : C.down, fontSize: 13.5, fontWeight: '700', width: 62, textAlign: 'right' }}>{v >= 0 ? '+' : '−'}{Math.abs(v).toFixed(1)}%</Text>
          </TouchableOpacity>
        );
      })}
      {open ? <Text style={[s.meta, { marginTop: 6 }]}>średnia zmiana 24h coinów z sektora · dotknij, żeby filtrować</Text> : null}
    </View>
  );
}


const TABS = [['top', 'TOP 10', 'trophy'], ['all', 'Wszystkie', 'list'], ['results', 'Wyniki', 'stats-chart'], ['guide', 'Poradnik', 'book'], ['support', 'Wsparcie', 'cafe']];
function FloatingTabs({ tab, onChange }) {
  return (
    <View pointerEvents="box-none" style={{ position: Platform.OS === 'web' ? 'fixed' : 'absolute', left: 0, right: 0, bottom: Platform.OS === 'ios' ? 28 : 16, alignItems: 'center' }}>
      <View style={{ flexDirection: 'row', padding: 6, borderRadius: 999, width: '92%', maxWidth: 520, backgroundColor: C.dark ? C.card + 'eb' : 'rgba(250,251,255,0.82)', borderWidth: 1, borderColor: C.dark ? C.line : C.line, ...(Platform.OS === 'web' ? { backdropFilter: 'blur(22px)' } : {}), shadowColor: '#000', shadowOpacity: C.dark ? 0.35 : 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: 8 }, elevation: 10 }}>
        {TABS.map(([k, t, ic]) => {
          const on = tab === k;
          return (
            <TouchableOpacity key={k} onPress={() => onChange(k)} activeOpacity={0.8} style={{ flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 999, backgroundColor: on ? (C.dark ? C.card2 : 'rgba(225,228,245,0.95)') : 'transparent' }}>
              <Ionicons name={on ? ic : ic + '-outline'} size={22} color={on ? C.text : C.mute} />
              <Text style={{ color: on ? C.text : C.mute, fontSize: 10.5, fontWeight: on ? '700' : '500', marginTop: 2 }} numberOfLines={1}>{t}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

function AppMain() {
  const [theme, setThemeState] = useState(readTheme());
  const [wall, setWallState] = useState(readWall);
  applyTheme(theme, wall);
  const setTheme = t => { saveTheme(t); setThemeState(t); };
  const [consent, setConsent] = useState(readConsent());
  const [botView, setBotView] = useState(() => { try { return typeof location !== 'undefined' && location.hash === '#bot'; } catch (e) { return false; } });
  const [data, setData] = useState(null);        // { generatedAt, coins, source }
  setBtcTrend(data); // trend BTC do etykiety „pod prąd BTC”
  const [extra, setExtra] = useState([]);        // coiny przeanalizowane na żądanie
  const [status, setStatus] = useState('');      // komunikat ładowania
  const [err, setErr] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  // link prosto do zakładki: …/tradingjam/#support (też #results, #guide, #all)
  const [tab, setTab] = useState(() => { try { const h = typeof location !== 'undefined' ? location.hash.slice(1) : ''; return ['top', 'all', 'results', 'guide', 'support'].includes(h) ? h : 'top'; } catch (e) { return 'top'; } });
  const [iv, setIv] = useState('trend');
  const ivE = iv === 'trend' ? '1d' : iv; // 18.12.2026: „Trend” ma własną listę – reszta ekranu liczy się dla 14 dni
  const trendData = useTrend();
  const [dir, setDir] = useState('all');
  const [sel, setSel] = useState(null);
  // filtry listy
  const [q, setQ] = useState('');
  const [exF, setExF] = useState('all');
  useEffect(() => { if (data && data.coins) { const m = new Map(); for (const c of data.coins) { if (!(c.price > 0)) continue; m.set(c.ex + '|' + c.sym, c.price); if (!m.has('*|' + c.base)) m.set('*|' + c.base, c.price); } LIVE_PX = m; } }, [data]);
  const hasKraken = useMemo(() => !!(data && data.coins && data.coins.some(c => (c.exs || []).includes('kraken'))), [data]);
  const [minP, setMinP] = useState('0');
  const [shown, setShown] = useState(100);
  const [sortBy, setSortBy] = useState('p');
  const [busy, setBusy] = useState(false);
  const [catF, setCatF] = useState('all');
  const mode = 'big'; // od 9.12.2026 tylko układ 2:1
  const [bybitSet, setBybitSet] = useState(null);
  const scanning = useRef(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const setWall = w => { try { localStorage.setItem(WALL_KEY, w); } catch (e) { } setWallState(w); };
  const searchRef = useRef(null);
  const scrollRef = useRef(null);
  SCROLL_TOP = () => { try { scrollRef.current && scrollRef.current.scrollTo({ y: 0, animated: false }); } catch (e) { } };
  const listY = useRef(0);
  const toList = () => setTimeout(() => { try { scrollRef.current && scrollRef.current.scrollTo({ y: Math.max(0, listY.current - 10), animated: true }); } catch (e) { } }, 60);

  const localScan = useCallback(async () => {
    if (scanning.current) return; scanning.current = true;
    setErr(null); setStatus('Pobieram listę coinów…');
    try {
      let bn = [], bx = [];
      try { bn = await X.binanceTickers(); } catch (e) { }
      try { bx = await X.bingxTickers(); } catch (e) { }
      if (!bn.length && !bx.length) throw new Error('Brak połączenia z giełdami');
      const onBn = new Set(bn.map(t => E.cleanBase(t.base)));
      const list = [
        ...bn.sort((a, b) => b.qv - a.qv).slice(0, LOCAL_BINANCE),
        ...bx.filter(t => !onBn.has(E.cleanBase(t.base)) && t.qv > 5e5).sort((a, b) => b.qv - a.qv).slice(0, LOCAL_BINGX),
      ];
      const coins = [];
      for (let i = 0; i < list.length; i++) {
        setStatus(`Analiza ${list[i].base} (${i + 1}/${list.length})…`);
        const c = await X.analyzeCoin(E, list[i]);
        coins.push(c);
        setData(widenStops({ generatedAt: new Date().toISOString(), coins: [...coins], source: 'local' }));
      }
      setStatus('');
    } catch (e) { setErr(e.message); setStatus(''); }
    scanning.current = false;
  }, []);

  const load = useCallback(async () => {
    if (!SERVER_ON) return localScan();
    setErr(null); setStatus('Wczytuję wyniki skanu…');
    try {
      const r = await fetch(RESULTS_URL + '?t=' + Date.now());
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      setData({ ...widenStops(j), source: 'server' }); setStatus('');
    } catch (e) { setStatus(''); setErr('Nie udało się pobrać wyników z serwera (' + e.message + ').'); }
  }, [localScan]);

  // licznik zakładek w wersji web (GoatCounter) – tylko statystyka wejść, bez wpływu na wyniki
  useEffect(() => { try { if (typeof window !== 'undefined' && window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: '/tab/' + tab, title: tab, event: false }); } catch (e) { } }, [tab]);
  useEffect(() => { load(); }, []);
  // Bybit blokuje serwery skanera, więc listę coinów z Bybit pobiera urządzenie użytkownika
  useEffect(() => { X.bybitBases().then(set => { if (set && set.size) setBybitSet(set); }).catch(() => { }); }, []);
  // Ceny na żywo: co minutę telefon pobiera aktualne ceny z giełd (statystyka zmienia się raz na godzinę ze skanem)
  const [live, setLive] = useState(null);
  const [liveAt, setLiveAt] = useState(null);
  useEffect(() => {
    let alive = true, n = 0;
    const tick = async () => {
      if (typeof document !== 'undefined' && document.hidden) return; // karta w tle – nie pobieramy
      const m = new Map();
      try { for (const t of await X.binanceTickers()) m.set('binance' + t.sym, t); } catch (e) { }
      try { for (const t of await X.bingxTickers()) m.set('bingx' + t.sym, t); } catch (e) { }
      try { for (const t of await X.okxTickers()) m.set('okx' + t.sym, t); } catch (e) { }
      if (alive && m.size) { setLive(m); setLiveAt(new Date()); }
      // co 5 minut sprawdzamy, czy jest nowy skan – wtedy wczytuje się sam, bez odświeżania
      if (SERVER_ON && ++n % 5 === 0) {
        try {
          const r = await fetch(RESULTS_URL + '?t=' + Date.now()); const j = await r.json();
          if (alive && j && j.generatedAt) setData(d => (!d || d.generatedAt !== j.generatedAt ? { ...j, source: 'server' } : d));
        } catch (e) { }
      }
    };
    const first = setTimeout(tick, 4000);
    const id = setInterval(tick, 60000);
    return () => { alive = false; clearTimeout(first); clearInterval(id); };
  }, []);
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const coins = useMemo(() => {
    const base = data ? data.coins : [];
    const seen = new Set(base.map(c => c.ex + c.sym));
    let all = [...base, ...extra.filter(c => !seen.has(c.ex + c.sym))];
    if (live) all = all.map(c => { const t = live.get(c.ex + c.sym); return t ? { ...c, price: t.price, chg: t.chg, qv: t.qv, live: true } : c; });
    if (!bybitSet) return all;
    return all.map(c => (bybitSet.has(E.cleanBase(c.base)) && !(c.exs || []).includes('bybit')
      ? { ...c, exs: [...(c.exs || [c.ex]), 'bybit'] } : c));
  }, [data, extra, bybitSet, live]);

  const catItems = useMemo(() => {
    const n = {}; for (const c of coins) { const k = catKey(c); n[k] = (n[k] || 0) + 1; }
    return [['all', 'Wszystkie', coins.length], ...Object.keys(E.CATS).filter(k => n[k]).map(k => [k, E.CATS[k].label, n[k]])];
  }, [coins]);
  const coinsCat = useMemo(() => (catF === 'all' ? coins : coins.filter(c => catKey(c) === catF)), [coins, catF]);
  const greenRows = useMemo(() => { const o = {}; for (const [k] of HORIZONS) o[k] = E.rankTop(coinsCat, k, dir, 10, 'big', { edge: true }).filter(r => r.tier === 0 && liveStatus(r) === 'active'); return o; }, [coinsCat, coins, dir]);
  const greenN = useMemo(() => { const o = {}; for (const k in greenRows) o[k] = greenRows[k].length; return o; }, [greenRows]);
  const top = useMemo(() => { const t = E.rankTop(coinsCat, ivE, dir, 10, mode, { edge: true }); const done = t.filter(r => liveStatus(r) !== 'active'); return [...t.filter(r => liveStatus(r) === 'active'), ...done.map(r => ({ ...r, tier: Math.max(1, r.tier) }))]; }, [coinsCat, coins, ivE, dir, mode]);
  const horizonTxt = E.CFG[ivE].horizonTxt;

  const filtered = useMemo(() => {
    const Q = q.trim().toUpperCase();
    let rows = coinsCat.map(c => ({ c, d: E.dirOf(c.res[ivE], mode, dir === 'all' ? null : dir), a: c.res[ivE] }))
      .filter(r => (!Q || r.c.base.includes(Q)) && (exF === 'all' || r.c.ex === exF || (r.c.exs || []).includes(exF)))
      .filter(r => minP === '0' || (r.d && r.d.p >= +minP));
    const key = { p: r => (r.d ? r.d.p : -1), v: r => r.c.qv, c: r => r.c.chg }[sortBy];
    return rows.sort((x, y) => key(y) - key(x));
  }, [coinsCat, ivE, q, exF, minP, sortBy, dir, mode]);

  const analyzeOnDemand = async () => {
    const base = q.trim().toUpperCase().replace(/[\s\/\-_]|USDT$/g, ''); if (!base) return;
    setBusy(true); setErr(null);
    try {
      let t;
      try { t = await X.binanceTicker(base + 'USDT'); } catch (e) {
        try { t = await X.bingxTicker(base + '-USDT'); } catch (e2) { t = await X.bybitTicker(base + 'USDT'); }
      }
      const c = await X.analyzeCoin(E, t);
      setExtra(x => [...x, c]); setSel(c);
    } catch (e) { setErr(`Nie znalazłem ${base} na Binance, BingX ani Bybit (albo giełda blokuje połączenie z przeglądarki).`); }
    setBusy(false);
  };

  const age = data && data.generatedAt ? (Date.now() - new Date(data.generatedAt)) / 36e5 : 0;

  const pendingLink = useRef(undefined);
  if (pendingLink.current === undefined) pendingLink.current = readCoinLink();
  useEffect(() => { if (!sel && !botView && !pendingLink.current) setHash(tab === 'top' ? '' : tab); }, [tab, sel, botView]);
  useEffect(() => {
    const l = pendingLink.current;
    if (!l || !coins.length || !data) return;
    pendingLink.current = null;
    const cands = coins.filter(c => c.base === l.base || E.cleanBase(c.base) === l.base);
    if (!cands.length) { setHash(''); return; }
    if (l.iv) setIv(l.iv);
    setSel(cands.find(c => c.ex === 'binance') || cands[0]);
  }, [coins, data]);
  // dopiero po wszystkich hookach – inaczej po akceptacji React się wywraca (czarny ekran)
  if (!consent) return <Consent onAccept={() => { saveConsent(); setConsent(true); }} />;
  if (botView) return <SafeAreaView style={s.root}><BotScreen onBack={() => { try { location.hash = ''; } catch (e) { } setBotView(false); }} /></SafeAreaView>;

  if (sel) {
    return (
      <SafeAreaView style={s.root}><StatusBar barStyle={C.dark ? 'light-content' : 'dark-content'} />
        <Detail coin={(sel && coins.find(c => c.ex + c.sym === sel.ex + sel.sym)) || sel} iv0={ivE} mode0={mode} onBack={() => setSel(null)} />
      </SafeAreaView>
    );
  }

  if (settingsOpen) return (
    <SafeAreaView style={[s.root, wallStyle(wall)]}>
      <StatusBar barStyle={C.dark ? 'light-content' : 'dark-content'} />
      <ScrollView contentContainerStyle={s.pageMain}>
        <Gallery wall={wall} onWall={setWall} theme={theme} onTheme={setTheme} onClose={() => setSettingsOpen(false)} />
      </ScrollView>
    </SafeAreaView>
  );
  return (
    <SafeAreaView style={[s.root, wallStyle(wall)]}>
      <StatusBar barStyle={C.dark ? 'light-content' : 'dark-content'} />
      <TabTint tab={tab} />
      <ScrollView
        ref={scrollRef} contentContainerStyle={s.pageMain} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.accent} />}
      >
        <TopBar settingsOpen={settingsOpen} onSettings={() => setSettingsOpen(!settingsOpen)} onResults={() => setTab('results')}
          onSearch={() => { setTab('all'); setTimeout(() => { try { searchRef.current && searchRef.current.focus(); } catch (e) { } }, 150); }} />
        <TabFade k={tab}>
        <Text style={[s.title, { letterSpacing: -0.8, fontSize: 30, marginTop: 18 }]}>{(tab === 'results' ? 'Wyniki' : tab === 'guide' ? 'Poradnik' : tab === 'support' ? 'Wsparcie' : tab === 'all' ? 'Wszystkie coiny' : 'tradingjam').toLowerCase()}</Text>
        <Text style={s.small}>
          {data ? `${data.source === 'local' ? 'Skan z telefonu' : 'Statystyka'}: ${fmtTime(data.generatedAt)} · ${data.coins.length} coinów · Binance + BingX + OKX${hasKraken ? ' · oznaczone też na Kraken' : ''}${bybitSet ? ' · oznaczone też na Bybit' : ''} · 📊 = giełda, z której liczona jest analiza` : 'Binance + BingX'}
        </Text>
        {liveAt ? <Text style={s.small}><Text style={{ color: C.up }}>●</Text> Ceny na żywo · {liveAt.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })} · statystyka odświeża się co godzinę</Text> : null}
        {age > 3 && data && data.source === 'server' ? <Text style={[s.small, { color: C.warn }]}>Wyniki mają ponad {Math.floor(age)} godz. – sprawdź, czy skaner na GitHubie działa.</Text> : null}
        {status ? <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, alignItems: 'center' }}><ActivityIndicator color={C.accent} /><Text style={s.small}>{status}</Text></View> : null}
        {err ? (
          <View style={[s.card, { borderColor: C.down }]}>
            <Text style={{ color: C.down }}>{err}</Text>
            <TouchableOpacity onPress={localScan} style={{ marginTop: 8 }}><Text style={{ color: C.accent }}>Zrób skan na telefonie ({LOCAL_BINANCE + LOCAL_BINGX} coinów)</Text></TouchableOpacity>
          </View>
        ) : null}

        {tab === 'top' || tab === 'all' ? (
          <TouchableOpacity onPress={() => setTab('guide')} activeOpacity={0.8} style={[s.card, { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 }]}>
            <View style={[s.avatar, { width: 40, height: 40, borderRadius: 20, backgroundColor: C.accent + '22' }]}><Text style={{ fontSize: 18 }}>📘</Text></View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: C.text, fontWeight: '800' }}>Pierwszy raz tutaj?</Text>
              <Text style={s.meta}>Poradnik w 2 min: procenty, cel i stop</Text>
            </View>
            <Text style={{ color: C.mute, fontSize: 22 }}>›</Text>
          </TouchableOpacity>
        ) : null}
        {tab === 'top' && data ? <GreenHero greenRows={greenRows} onPick={(c, k) => { setIv(k); setSel(c); }} /> : null}
        {tab === 'top' ? <DashHead /> : null}
        {tab === 'top' ? <ResultsWidget onOpen={() => setTab('results')} /> : null}
        {tab === 'top' ? <QuickActions onLong={() => { setDir('long'); toList(); }} onShort={() => { setDir('short'); toList(); }} onResults={() => setTab('results')} onGuide={() => setTab('guide')} /> : null}
        {tab === 'top' && data ? <TileGrid coins={coins} greenN={greenN} greenRows={greenRows} onPickGreen={(c, k) => { setIv(k); setSel(c); }} generatedAt={data.generatedAt} onHorizon={k => { setIv(k); toList(); }} /> : null}
        {tab === 'top' ? <MarketWidget coins={coins} onPick={c => setSel(c)} onAll={() => setTab('all')} /> : null}
        {tab === 'top' ? <MoversWidget coins={coins} onPick={c => setSel(c)} /> : null}
        {tab === 'top' ? <SectorsWidget coins={coins} onCat={k => { setCatF(k); toList(); }} /> : null}
        {tab === 'guide' ? <Guide /> : tab === 'support' ? <Support /> : tab === 'results' ? <Results /> : <>
        <View onLayout={e => { listY.current = e.nativeEvent.layout.y; }}>
          <HorizonHero iv={tab === 'all' ? ivE : iv} noTrend={tab === 'all'} onChange={setIv} counts={{ ...greenN, trend: trendData ? trendData.items.filter(p => p.status === 'open').length : 0 }} />
          <Segmented items={[['all', 'Long i Short'], ['long', '▲ LONG', C.up], ['short', '▼ SHORT', C.down]]} value={dir} onChange={setDir} />
          <CatScroller items={catItems} value={catF} onChange={setCatF} />
        </View>
        <Legend />

        {tab === 'top' && iv === 'trend' ? <TrendList data={trendData} coins={coins} dir={dir} onPick={c => setSel(c)} /> : tab === 'top' ? (
          <View>
            <Text style={s.h2}>TOP 10 scenariuszy na {horizonTxt}{catF !== 'all' ? ` · ${E.CATS[catF].label}` : ''}</Text>
            {E.UNPROVEN_IV.has(iv) ? (
              <View style={[s.box, { borderColor: C.warn, marginBottom: 8 }]}>
                <Text style={{ color: C.warn, fontWeight: '800' }}>⚠ {horizonTxt}: brak potwierdzonej przewagi</Text>
                <Text style={[s.li, { marginTop: 4 }]}>Sprawdziliśmy ten horyzont na historii ok. 70 coinów (kilka wersji modelu i zasad): scenariusze wypadały mniej więcej na zero. Dlatego tu nie ma zielonych scenariuszy – lista pokazuje statystykę jako ciekawostkę, a nie wskazówkę.</Text>
              </View>
            ) : null}
            {iv === '30d' ? (
              <Text style={[s.small, { marginBottom: 6 }]}>30 dni: przewaga potwierdzona dopiero po dodaniu wskaźników długiego trendu (średnia z 200 dni, zakres 3 miesięcy, siła względem BTC). W teście na historii 120 coinów: ok. 38% trafień przy progu 33%, średnio +0,13R. To najsłabszy i najmniej pewny horyzont – sprawdzamy go co tydzień na żywych wynikach.</Text>
            ) : null}
            {iv === '1d' ? (
              <Text style={[s.small, { marginBottom: 6 }]}>14 dni: na zielono tylko scenariusze zgodne z trendem coina (LONG, gdy cena jest nad swoją średnią; SHORT, gdy pod nią). Model korzysta też z dodatkowych wskaźników długiego trendu (średnia z 200 dni, zakres 3 miesięcy, siła względem BTC).</Text>
            ) : null}
            {top.length && !top.some(r => r.tier === 0) ? (
              <View style={[s.box, { borderColor: C.line, marginBottom: 8 }]}>
                <Text style={{ color: C.text, fontWeight: '800' }}>Teraz brak zielonych scenariuszy na {horizonTxt}</Text>
                <Text style={s.small}>Żaden coin nie spełnia wszystkich warunków. Poniżej najlepsze z pozostałych – tylko informacyjnie. Sprawdź inne horyzonty albo zajrzyj za godzinę.</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                  {HORIZONS.filter(([k]) => k !== iv && greenN[k]).map(([k, t]) => (
                    <TouchableOpacity key={k} onPress={() => setIv(k)} style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: C.up + '26', borderWidth: 1, borderColor: C.up }}>
                      <Text style={{ color: C.up, fontWeight: '800' }}>Pokaż {t} · zielone: {greenN[k]}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ) : <Text style={[s.small, { marginBottom: 6 }]}>Najpierw zielone (przeszły test na historii i reguły aplikacji), potem pozostałe, na końcu coiny z ostrzeżeniami.</Text>}
            {top.length === 0 && !status ? <Text style={s.small}>{coins.length ? 'Dane dla tego rodzaju celu pojawią się po najbliższym skanie (co godzinę).' : 'Brak wyników.'}</Text> : null}
            {top.map((row, i) => (
              <TopRow key={row.coin.ex + row.coin.sym} rank={i + 1} row={row} horizonTxt={horizonTxt} scanAt={data && data.generatedAt} onPress={() => setSel(row.coin)} />
            ))}
            <Text style={[s.small, { marginTop: 14 }]}>
              Procent = szansa, że cena w ciągu {horizonTxt} najpierw dojdzie do celu, a nie do stopu, według modelu. Te procenty bywają zawyżone (szczegóły w Poradniku). Liczone osobno z historii każdego coina. „✓ powyżej progu” = szansa wyższa niż próg opłacalności dla danego rodzaju celu. Coiny bez potwierdzonej przewagi, z za krótką historią albo po ekstremalnym ruchu (⚡) są wyszarzone i na końcu listy. Treści mają charakter wyłącznie informacyjny i edukacyjny – nie stanowią porady inwestycyjnej ani rekomendacji. Wyniki historyczne nie gwarantują przyszłych wyników.
            </Text>
          </View>
        ) : (
          <View>
            <TextInput ref={searchRef} value={q} onChangeText={setQ} placeholder="Szukaj coina, np. PEPE" placeholderTextColor={C.mute}
              autoCapitalize="characters" autoCorrect={false} style={s.input} />
            <Chips items={[['all', 'Wszystkie giełdy'], ['binance', 'Binance'], ['bingx', 'BingX (lowcapy)'], ['okx', 'OKX'], ...(hasKraken ? [['kraken', 'Też na Krakenie (UE)']] : []), ...(bybitSet ? [['bybit', 'Też na Bybit']] : [])]} value={exF} onChange={setExF} />
            {exF === 'kraken' ? <Text style={s.small}>Coiny dostępne także na Kraken Futures – giełdzie z licencją w UE. Statystyka jest liczona z danych Binance, BingX lub OKX – ceny na Krakenie są zwykle bardzo zbliżone, ale płynność bywa mniejsza.</Text> : null}
            {exF === 'bybit' ? <Text style={s.small}>Coiny dostępne także na Bybit. Statystyka jest liczona z danych Binance lub BingX – ceny na Bybit są zwykle bardzo zbliżone.</Text> : null}
            <Chips items={[['0', 'Każde %'], ['0.5', '≥ 50%'], ['0.6', '≥ 60%'], ['0.7', '≥ 70%']]} value={minP} onChange={setMinP} />
            <Chips items={[['p', 'Sortuj: prawdop.'], ['v', 'Wolumen'], ['c', 'Zmiana 24h']]} value={sortBy} onChange={setSortBy} />
            <Text style={[s.small, { marginVertical: 6 }]}>{filtered.length} coinów</Text>
            {filtered.slice(0, shown).map(({ c, d, a }) => (
              <TouchableOpacity key={c.ex + c.sym} onPress={() => setSel(c)} style={s.coinCard}>
                <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', rowGap: 4 }}>
                    <Text style={{ color: C.text, fontWeight: '700', fontSize: 15 }}>{c.base}</Text><CatBadge coin={c} /><ExBadges coin={c} /><ExtremeBadge coin={c} /><LiquidityBadge coin={c} /><RegimeBadge a={a} />
                  </View>
                  <Text style={s.small}>{fmtPrice(c.price)} $ · <Text style={{ color: c.chg >= 0 ? C.up : C.down }}>{sgn(c.chg)}</Text> · {fmtVol(c.qv)}</Text>
                </View>
                {d ? (
                  <View style={{ alignItems: 'flex-end', flexShrink: 0, maxWidth: '45%' }}>
                    <Text style={{ color: d.weak || d.tooWide ? C.mute : dirColor(d.dir), fontWeight: '800', fontSize: 16 }}>{d.dir} {pct0(d.p)}</Text>
                    <Text style={[s.small, d.weak ? { color: C.warn } : aboveBE(d) ? { color: C.up } : null]}>{d.tooWide ? '⚠ za duże ruchy' : d.weak ? weakShort(E.weakWhy(d)) : `${aboveBE(d) ? '✓ ' : ''}cel ${sgn(d.movePct)} · stop ${sgn(d.stopPct)}`}</Text>
                  </View>
                ) : <Text style={s.small}>brak danych</Text>}
              </TouchableOpacity>
            ))}
            {filtered.length > shown ? (
              <TouchableOpacity onPress={() => setShown(shown + 100)} style={[s.btn, { marginTop: 12 }]}>
                <Text style={s.btnT}>Pokaż więcej ({filtered.length - shown})</Text>
              </TouchableOpacity>
            ) : null}
            {q.trim() && filtered.length === 0 ? (
              <TouchableOpacity onPress={analyzeOnDemand} disabled={busy} style={[s.btn, { marginTop: 12 }]}>
                {busy ? <ActivityIndicator color={C.bg} /> : <Text style={s.btnT}>Przeanalizuj {q.trim().toUpperCase()} teraz</Text>}
              </TouchableOpacity>
            ) : null}
          </View>
        )}
        </>}
        </TabFade>
      </ScrollView>

      <FloatingTabs tab={tab} onChange={k => { if (k !== tab) { try { scrollRef.current && scrollRef.current.scrollTo({ y: 0, animated: false }); } catch (e) { } } setTab(k); setSettingsOpen(false); }} />
    </SafeAreaView>
  );
}

const makeStyles = () => StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, ...(Platform.OS === 'web' ? { backgroundImage: C.dark ? `radial-gradient(900px 520px at 15% -8%, ${C.accent}26, transparent 60%), radial-gradient(700px 500px at 110% 30%, ${C.violet}1f, transparent 60%)` : 'linear-gradient(180deg, #eef0fa 0%, #dfe2f6 55%, #cfd3f1 100%)', backgroundAttachment: 'fixed' } : {}) },
  page: { padding: 16, paddingTop: Platform.OS === 'android' ? 40 : 16, paddingBottom: 130 },
  pageMain: { padding: 16, paddingTop: Platform.OS === 'android' ? 40 : 14, paddingBottom: 130 },
  title: { color: C.text, fontSize: 28, fontWeight: '900', letterSpacing: -0.6 },
  box: { borderWidth: 1, borderRadius: 16, padding: 12, backgroundColor: C.card2 },
  label: { color: C.mute, fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 10 },
  h2: { color: C.text, fontSize: 20, fontWeight: '800', letterSpacing: -0.4, marginTop: 12, marginBottom: 2 },
  h3: { color: C.text, fontWeight: '800', fontSize: 16, letterSpacing: -0.2, marginTop: 16, marginBottom: 8 },
  small: { color: C.mute, fontSize: 13, fontWeight: '500', marginTop: 3, lineHeight: 18 },
  meta: { color: C.mute, fontSize: 12, fontWeight: '500' },
  li: { color: C.text, fontSize: 14, fontWeight: '500', marginBottom: 5, lineHeight: 20 },
  card: { backgroundColor: C.dark ? C.card + 'e6' : 'rgba(255,255,255,0.72)', borderRadius: 28, padding: 18, marginTop: 14, borderWidth: 1, borderColor: C.dark ? C.line + 'aa' : C.line, ...(Platform.OS === 'web' ? { backdropFilter: 'blur(18px)' } : {}), ...(C.dark ? {} : { shadowColor: '#3b3f8a', shadowOpacity: 0.07, shadowRadius: 18, shadowOffset: { width: 0, height: 6 } }) },
  // lista „Wszystkie coiny”: każdy coin w osobnej karcie z ramką, żeby nie zlewał się z kolorowym tłem
  coinCard: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 14, marginTop: 10, borderRadius: 20, borderWidth: 1, backgroundColor: C.dark ? C.card + 'eb' : 'rgba(255,255,255,0.8)', borderColor: C.dark ? C.line : C.line, ...(Platform.OS === 'web' ? { backdropFilter: 'blur(14px)' } : {}) },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.line },
  rank: { color: C.mute, fontSize: 18, fontWeight: '800', width: 30 },
  sym: { color: C.text, fontSize: 19, fontWeight: '800', letterSpacing: -0.3 },
  avatar: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  avatarT: { fontSize: 15, fontWeight: '900', letterSpacing: -0.5 },
  avatarRank: { position: 'absolute', right: -4, bottom: -4, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: C.card2, borderWidth: 2, borderColor: C.card, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  avatarRankT: { color: C.text, fontSize: 10, fontWeight: '900' },
  tile: { flex: 1, backgroundColor: C.card2, borderRadius: 14, paddingVertical: 9, paddingHorizontal: 10 },
  tileL: { color: C.mute, fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  tileV: { fontSize: 15, fontWeight: '800', marginTop: 2 },
  reason: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, marginTop: 8 },
  bigPct: { fontSize: 30, fontWeight: '900', marginTop: 4, letterSpacing: -1 },
  dirPill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  dirPillT: { color: C.bg, fontWeight: '900', fontSize: 11, letterSpacing: 0.5 },
  // plakietki w pełnych ramkach (nieprzezroczyste tło), żeby nie zlewały się z kolorowym tłem
  badge: { borderWidth: 1, borderColor: C.line, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, backgroundColor: C.card2 },
  chip: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999, backgroundColor: C.card2, borderWidth: 1, borderColor: C.line },
  chipOn: { backgroundColor: C.accent, borderColor: C.accent },
  chipTxt: { color: C.text, fontSize: 13, fontWeight: '600' },
  input: { backgroundColor: C.card, color: C.text, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: C.line, marginTop: 12, marginBottom: 4 },
  btn: { backgroundColor: C.accent, borderRadius: 999, padding: 14, alignItems: 'center' },
  btnT: { color: C.bg, fontWeight: '800' },
  tabbar: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: C.line, backgroundColor: C.card },
  tabBtn: { flex: 1, alignItems: 'center', paddingTop: 12, paddingBottom: 10 },
});
let s = makeStyles();


// ---------- Ekran powitalny przy otwarciu (logo + napis, jak w aplikacjach bankowych) ----------
// ekran startowy: zawsze czarne tło i białe logo (niezależnie od wybranego koloru)
function Splash({ onDone }) {
  const logo = useRef(new Animated.Value(0)).current, cover = useRef(new Animated.Value(1)).current;
  const nd = Platform.OS !== 'web';
  useEffect(() => {
    Animated.sequence([
      Animated.timing(logo, { toValue: 1, duration: 450, useNativeDriver: nd }),
      Animated.delay(650),
      Animated.timing(cover, { toValue: 0, duration: 350, useNativeDriver: nd }),
    ]).start(() => onDone());
  }, []);
  return (
    <Animated.View pointerEvents="none" style={{ position: Platform.OS === 'web' ? 'fixed' : 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 999, backgroundColor: '#000000', alignItems: 'center', justifyContent: 'center', opacity: cover }}>
      <Animated.Image source={require('./assets/logo-splash.png')} resizeMode="contain"
        style={{ width: 260, height: 52, opacity: logo, transform: [{ scale: logo.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }] }} />
    </Animated.View>
  );
}

export default function App() {
  applyTheme(readTheme());
  const [splash, setSplash] = useState(true);
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <AppMain />
      {splash ? <Splash onDone={() => setSplash(false)} /> : null}
    </View>
  );
}

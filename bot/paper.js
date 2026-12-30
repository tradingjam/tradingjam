// Bot „na sucho” (paper trading) – dziewięć WIRTUALNYCH kont po 1000 USDT, prawdziwe ceny BingX.
// Co godzinę, po skanie: rozlicza pozycje (cel / stop / koniec czasu) i otwiera nowe.
// Konta różnią się tylko sposobem wyboru scenariuszy – żeby na żywo sprawdzić, co najlepiej mnoży kapitał:
//   A „Duży zysk 2:1”        – zielone scenariusze w układzie 2:1
//   B „Częste trafienia 1:1” – zielone scenariusze 1:1, tylko gdy model daje ≥ 55%
//   C „Złoty środek”         – dla każdego coina bot wybiera układ (2:1 albo 1:1) o wyższym oczekiwanym wyniku po kosztach
//   D „Ciągnięcie zysku”     – jak A, ale po dojściu do celu nie zamyka, tylko ciągnie stop za ceną (1R za szczytem), max 2× czas
//   E „Najlepsze z najlepszych” – idealna okazja: układ 2:1 / 1:1 / 1:2 z najwyższym oczekiwanym wynikiem po kosztach (≥ 0,15R),
//                                przy remisie wyższa szansa; ryzyko 0,5% na pozycję, maks. 4 pozycje
//   F „Kopia aplikacji”      – dokładnie te zielone scenariusze, które aplikacja zapisuje w historii (24 godz. i 3 dni),
//                                nic więcej; wejście zleceniem z limitem po cenie z aplikacji (ważne 1 godz.), cel i stop
//                                z aplikacji; scenariusze z Binance/OKX wchodzą po cenie BingX z celem i stopem w tych samych procentach. Mierzy, ile z wyniku aplikacji
//                                zostaje po kosztach na prawdziwych cenach.
//   G „Wskaźniki + filtr modelu” – gra z trendem na świecach 1h (EMA20/EMA50, RSI, wolumen, ATR). Trend spadkowy → short,
//                                gdy odbicie do EMA20 na słabym wolumenie gaśnie; trend wzrostowy → long po korekcie do EMA20.
//                                Wejście tylko, gdy model 2:1 daje w tym kierunku ≥ 38% (od 21.11; wcześniej 45% – zero wejść).
//                                Stop za szczytem/dołkiem odbicia, cel 2R, po celu ciągnie zysk. Eksperyment – bez testu na historii.
//
// ZASADY ROZLICZANIA (metoda 2, od 16.11.2026) – stosowane do nowych pozycji i dalszej części już otwartych:
// • tylko ZAMKNIĘTE świece; każda świeca przetwarzana dokładnie raz (p.checkedTo = koniec ostatniej przetworzonej),
// • świece 5-minutowe z ostatnich ~25 godz., starsze odcinki świecami 1h,
// • świeca, w której nastąpiło wejście: liczymy w niej tylko stop (nie wiemy, czy ruch był przed, czy po wejściu),
// • cel i stop w tej samej świecy → stop; otwarcie świecy już za stopem → wyjście po cenie otwarcia (luka),
// • ciągnięty stop podnoszony szczytem świecy działa dopiero od następnej świecy,
// • koniec czasu: zamknięcie ostatniej świecy kończącej się przed końcem scenariusza; brak danych → jawny znacznik.
// RYZYKO: 1% equity na pozycję (z kosztami), łącznie maks. 5% equity w otwartych pozycjach, dźwignia łącznie maks. 3×,
// dzienny limit straty 3% equity (dzień wg czasu polskiego) – po przekroczeniu brak nowych wejść do końca dnia.
const fs = require('fs');
const path = require('path');
const E = require('../app/engine.js');
const X = require('../app/exchanges.js');
const { VENUES } = require('./venues.js');

const BASE = {
  startBalance: 1000, riskPct: 0.01, maxOpenRisk: 0.05, maxOpen: 8, maxLeverage: 3,
  feePct: 0.0005, slipPct: 0.0005, dailyLossPct: 0.03, minQv: 3e5,
  // 3 dni wstrzymane 17.11.2026: w teście z ostatnich 3 tygodni i longi, i shorty na minusie, na żywo 23% trafień.
  // 24 godz. w tym samym okresie na plus w obu kierunkach. Do ponownej oceny na przeglądzie.
  horizons: ['1h'],
  maxResultsAgeMs: 3 * 36e5, // starsze wyniki skanu → brak nowych wejść
  dayTZ: 'Europe/Warsaw', method: 2,
  // tryb obserwacji (brak nowych wejść, wyjście tylko ręcznie: BOT_RESUME=1): spadek equity od szczytu ≥ 10%
  // albo suma wyników ostatnich 30 transakcji ≤ −10R (model wyraźnie gorszy niż w teście)
  observeDD: 0.10, observeN: 30, observeR: -10,
};
const ACCOUNTS = {
  // 1.12.2026: zostają 3 boty z tą samą strategią (wnioski z backtestów i transakcji kont A–I), każdy na innej giełdzie.
  // Zielone scenariusze z aplikacji (24 godz. i 3 dni, nowy model z pamięcią 1200 świec), wejście od razu (scenariusz z tej samej giełdy:
  // zlecenie z limitem po cenie z aplikacji), ryzyko 1%, stop stały, po celu ciągnięcie zysku (stop 1R za ceną, do 2× czasu), filtr podwójnego dołka (24 godz.).
  X: { name: 'BingX – kopia aplikacji + ciągnięcie zysku', desc: 'Zielone scenariusze z aplikacji (24 godz. i 3 dni) po cenach BingX. Wejście bliżej stopu: scenariusze 3-dniowe zleceniem z limitem w połowie drogi do stopu (ważne 24 godz.), scenariusze 24 godz. zleceniem na dołku/szczycie z ostatnich 12 godz., jeśli leży między ceną a stopem (cel 2:1 od nowego wejścia, ważne 6 godz.), inaczej od razu. Po dojściu do celu stop idzie 1R za ceną (pozycja do 2× dłużej). Pomija scenariusze 24 godz. z celem przy podwójnym dołku/szczycie. Ryzyko 1% na pozycję, maks. 10 pozycji, łącznie ≤ 10%, dzienny limit straty 6%. Start 1.12.2026.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, copy: true, trail: true, lvlFilter: true, pull: true, resumeTag: '2026-12-16' },
  A: { off: true, name: 'Duży zysk 2:1', desc: 'Zielone scenariusze w układzie 2:1 (cel 2× dalej niż stop).' },
  B: { off: true, name: 'Częste trafienia 1:1', desc: 'Zielone scenariusze w układzie 1:1, tylko gdy model daje co najmniej 55%.' },
  C: { off: true, name: 'Złoty środek', desc: 'Dla każdego coina bot sam wybiera układ 2:1 albo 1:1 – ten o wyższym oczekiwanym wyniku po kosztach.' },
  D: { off: true, name: 'Ciągnięcie zysku', desc: 'Jak A, ale po dojściu do celu pozycja zostaje otwarta, a stop idzie za ceną (zabezpiecza zysk). Pomija scenariusze ze stopem bliżej niż 1,3%.' },
  E: { off: true, name: 'Najlepsze z najlepszych', desc: 'Idealna okazja dla każdego scenariusza: model porównuje układy 2:1, 1:1 i 1:2 i bierze ten z najwyższym oczekiwanym zyskiem po kosztach (łączy szansę trafienia z wielkością wygranej). Tylko scenariusze z oczekiwanym wynikiem ≥ +0,15R. W układzie 2:1 po dojściu do celu ciągnie zysk jak konto D. Dodatkowo gra z trendem na świecach dziennych – wybicie 55 dni albo odbicie do EMA20 przy słabym wolumenie (longi i shorty), ciągnięty stop, do 42 dni. Połowa ryzyka (0,5% na pozycję), maks. 6 pozycji 24 godz. + 3 trendowe.', riskPct: 0.005, maxOpen: 6, maxTrend: 3 },
  F: { off: true, name: 'Kopia aplikacji', desc: 'Gra dokładnie te zielone scenariusze, które widzisz w aplikacji i w historii (24 godz. i 3 dni, bez 14 dni) – nic więcej. Wejście zleceniem z limitem po cenie podanej w aplikacji (ważne 1 godzinę), cel i stop takie same jak w aplikacji. Scenariusze z Binance i OKX wchodzą od razu po cenie BingX, z celem i stopem w tych samych procentach co w aplikacji. Dzięki temu widać, ile z wyniku aplikacji zostaje po prowizjach. Ryzyko 1% na pozycję, maks. 10 pozycji (łącznie do 10% equity w otwartych pozycjach).', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, copy: true },
  H: { off: true, name: 'Kopia aplikacji + ciągnięcie zysku', desc: 'Kandydat na jednego, docelowego bota: to samo co F (dokładnie zielone scenariusze z aplikacji, wejście po cenie z aplikacji, ten sam stop i cel), ale po dojściu do celu NIE zamyka pozycji – stop idzie za ceną 1R za najlepszym poziomem (zysk co najmniej +1R zostaje zabezpieczony), a pozycja może trwać do 2× dłużej niż scenariusz. Pomysł z konta D. Od 27.11.2026 pomija scenariusze 24 godz., w których cel leży przy wsparciu (dla longa: oporze) przetestowanym co najmniej 2 razy w ostatnich 48 godz. – np. short z celem na podwójnym dołku (backtest 513 scenariuszy: takie wejścia średnio −0,15R, reszta +0,27R). Ryzyko 1% na pozycję, maks. 10 pozycji.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, copy: true, trail: true, lvlFilter: true },
  I: { off: true, name: 'Trader – wchodzi od razu, potwierdza w 3 godz.', desc: 'Model podsuwa scenariusz (szersza pula niż zielone: przewaga ≥ 5 pkt, 20 najlepszych na skan, 24 godz., układ 2:1). Bot wchodzi od razu po cenie BingX (poziomy celu i stopu w tych samych % co w aplikacji), a potem przez 3 godziny ocenia wykres jak trader: czeka na wybicie szczytu (dołka) 2 ostatnich świec przy co najmniej 2 z 5 punktów (nie łapie spadającego noża, RSI w dobrym zakresie i w kierunku ruchu, cena po właściwej stronie EMA20, wolumen co najmniej średni, trend 4h nie przeciw). Potwierdzenie = pozycja zostaje. Brak potwierdzenia w 3 godz. = stop przesuwa się na cenę wejścia. Po dojściu do celu nie zamyka – połowa drogi do celu zostaje zabezpieczona, a stop idzie za ceną (1R za najlepszym poziomem), pozycja do 48 godz. Ryzyko 1% na pozycję, maks. 10 pozycji. Konto zresetowane 27.11.2026 (nowa zasada wejścia).', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, trader: true, early: true, resetTag: '2026-11-27-wczesne' },
  O: { name: 'OKX Europe – kopia aplikacji + ciągnięcie zysku', desc: 'Ta sama strategia co konto BingX, ale tylko coiny dostępne na OKX Europe i po cenach OKX Europe. Wejście bliżej stopu jak na koncie BingX (3 dni: połowa drogi do stopu; 24 godz.: dołek/szczyt z 12 godz.). Ryzyko 1%, maks. 10 pozycji, łącznie ≤ 10%, dzienny limit straty 6%. Start 1.12.2026.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, copy: true, venue: 'okx', trail: true, lvlFilter: true, pull: true },
  // 12.12.2026 (prośba Pawła po uczciwym backteście): K gra tylko 3 dni i 14 dni – 24 godz. bez przewagi w teście.
  K: { name: 'Kraken – kopia aplikacji (3 dni i 14 dni) + ciągnięcie zysku', desc: 'Zielone scenariusze z aplikacji tylko na 3 dni i 14 dni (od 12.12.2026 bez 24 godz.), coiny dostępne na Kraken i po cenach Kraken, najpierw te z największą przewagą. Wejście od razu. Po dojściu do celu stop idzie 1R za ceną. Ryzyko 1%, maks. 10 pozycji, łącznie ≤ 10%, dzienny limit straty 6%. Start 1.12.2026.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, copy: true, venue: 'kraken', trail: true, lvlFilter: true, pull: true, ivs: ['4h', '1d'] },
  // 16.12.2026 (prośba Pawła): 3 nowe konta po 1000 USDT – każde gra 24 godz., 7 dni i 14 dni (dokładnie jak aplikacja,
  // history2.json), z ciągnięciem zysku, wejście od razu; różnią się tylko giełdą.
  P: { name: 'Nowy BingX – 24 godz., 7 i 14 dni + ciągnięcie zysku', desc: 'Zielone scenariusze z aplikacji (jedne zasady): 24 godz. ze stopem 1,5× szerszym, 7 dni i 14 dni. Wejście od razu, po dojściu do celu stop idzie 1R za ceną. Ryzyko 1%, maks. 10 pozycji, łącznie ≤ 10%, dzienny limit straty 6%. Start 16.12.2026. Ceny BingX.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, copy: true, trail: true, hist: 'history2', ivs: ['1h', '7dd', '1d'], resetTag: '2026-12-16-nowe-3' },
  S: { name: 'Nowy OKX Europe – 24 godz., 7 i 14 dni + ciągnięcie zysku', desc: 'Zielone scenariusze z aplikacji (jedne zasady): 24 godz. ze stopem 1,5× szerszym, 7 dni i 14 dni. Wejście od razu, po dojściu do celu stop idzie 1R za ceną. Ryzyko 1%, maks. 10 pozycji, łącznie ≤ 10%, dzienny limit straty 6%. Start 16.12.2026. Tylko coiny z OKX Europe, ceny OKX Europe.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, copy: true, trail: true, hist: 'history2', ivs: ['1h', '7dd', '1d'], venue: 'okx', resetTag: '2026-12-16-nowe-3' },
  T: { name: 'Nowy Kraken – 24 godz., 7 i 14 dni + ciągnięcie zysku', desc: 'Zielone scenariusze z aplikacji (jedne zasady): 24 godz. ze stopem 1,5× szerszym, 7 dni i 14 dni. Wejście od razu, po dojściu do celu stop idzie 1R za ceną. Ryzyko 1%, maks. 10 pozycji, łącznie ≤ 10%, dzienny limit straty 6%. Start 16.12.2026. Tylko coiny z Krakena, ceny Kraken.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, copy: true, trail: true, hist: 'history2', ivs: ['1h', '7dd', '1d'], venue: 'kraken', resetTag: '2026-12-16-nowe-3' },
  W: { name: 'Trend 20 dni + scenariusze 7 i 14 dni (Kraken)', desc: 'Nowa metoda (test 17.12.2026: +0,53R na transakcję w latach 2023–2026, ostatni rok +0,27R). Raz dziennie, po zamknięciu świecy dziennej (UTC), bot szuka coinów z topu Binance (obrót ≥ 2 mln $), których zamknięcie wybiło najwyższy szczyt z 20 dni (LONG) albo najniższy dołek z 20 dni (SHORT). Tylko coiny dostępne na Kraken (od 17.12.2026, decyzja Pawła), wejście po cenie Kraken, stop 2 ATR (średni dzienny ruch z 20 dni). Wyjście, gdy zamknięcie dnia przebije dołek z 10 dni (LONG) albo szczyt z 10 dni (SHORT) – bez celu i bez limitu czasu, zysk ciągnie się tak długo, jak trwa trend. Wygrywa tylko ok. 35–40% transakcji, ale wygrane są duże. Ryzyko 1% na pozycję, maks. 10 pozycji, łącznie ≤ 10%, dzienny limit straty 6%. Od 17.12.2026 wieczorem (H1, decyzja Pawła) trend gra dwiema częściami po 0,5% ryzyka (od 18.12.2026: gdy A5+C6 nie wchodzi na coin, A1 gra za pełne 1%): A1 – każde wybicie, wyjście po kanale 10 dni; A5+C6 – tylko zgodnie z BTC (SMA100) i gdy rynek się rusza (wydajność ruchu BTC z 40 dni ≥ 0,15), stop ciągnięty 3 ATR. Na jednym coinie maks. jedna pozycja z każdej części. Test wspólny 2023–2026 (z 7 i 14 dni, 10 pozycji): 1000 → 3401 $, każdy rok na plus, maks. spadek 13%. Dodatkowo gra zielone scenariusze z aplikacji na 7 i 14 dni (jak konto T, z ciągnięciem zysku) – oba rodzaje dzielą jedną pulę: maks. 10 pozycji i ≤ 10% ryzyka. Start 17.12.2026.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, donch: { entryN: 20, exitN: 10, stopATR: 2, n: 100, parts: 'H1' }, copy: true, trail: true, hist: 'history2', ivs: ['7dd', '1d'], venue: 'kraken', resetTag: '2026-12-17-trend-kraken' },
  W2: { name: 'W2 – jak W, trend za 2% (Kraken)', desc: 'Kopia konta W do porównania na żywo (18.12.2026, decyzja Pawła): te same zasady i coiny z Krakena, ale trend gra za podwójne ryzyko – A1 i A5+C6 po 1%, a A1 za 2%, gdy A5+C6 nie wchodzi. Łączne ryzyko otwartych pozycji do 20%. Scenariusze 7 i 14 dni jak w W (1%). Test 2023–2026: 1000 → ok. 7900 $, ale największy spadek konta ok. 44%. Tylko wirtualnie.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.20, dailyLossPct: 0.06, donch: { entryN: 20, exitN: 10, stopATR: 2, n: 100, parts: 'H1' }, copy: true, trail: true, hist: 'history2', ivs: ['7dd', '1d'], venue: 'kraken', resetTag: '2026-12-18-w2', trendRiskX: 2 },
  // 30.12.2026 (decyzja Pawła): W3 – jak W, ale wszystkie coiny BingX (dane dzienne i ceny BingX), żeby sprawdzić małe coiny typu MAGMA. Tylko wirtualnie, do porównania w marcu.
  W3: { name: 'W3 – jak W, wszystkie coiny BingX', desc: 'Konto testowe do porównania z W (30.12.2026, decyzja Pawła): te same zasady trendu (wybicie kanału 20 dni, części A1 i A5+C6, ryzyko 1%, maks. 10 pozycji, łącznie ≤ 10%, dzienny limit straty 6%) i te same scenariusze 7 i 14 dni, ale coiny i świece dzienne z BingX (150 największych, obrót ≥ 3 mln $) i ceny BingX – bez ograniczenia do Krakena. Ma pokazać, czy małe coiny (np. MAGMA) dokładają zysk. Tylko wirtualnie. Start 30.12.2026.', riskPct: 0.01, maxOpen: 10, maxOpenRisk: 0.10, dailyLossPct: 0.06, donch: { entryN: 20, exitN: 10, stopATR: 2, n: 150, parts: 'H1', univ: 'bingx' }, copy: true, trail: true, hist: 'history2', ivs: ['7dd', '1d'], resetTag: '2026-12-30-w3' },
  G: { off: true, name: 'Wskaźniki + filtr modelu', desc: 'Gra z trendem na wykresie godzinowym: trend (EMA20 i EMA50), RSI, wolumen i zmienność (ATR). W trendzie spadkowym czeka na odbicie do EMA20 na słabym wolumenie i wchodzi w shorta, gdy odbicie gaśnie (świeca zamyka się z powrotem pod EMA20, RSI zawraca w dół). W trendzie wzrostowym odwrotnie – long po korekcie. Wchodzi tylko wtedy, gdy model w układzie 2:1 daje w tym kierunku co najmniej 38% (próg opłacalności to ok. 33%). Stop za szczytem (dołkiem) odbicia, cel 2× dalej, po dojściu do celu ciągnie zysk. Eksperyment: tej reguły nie testowaliśmy na historii – wynik na żywo jest testem.', maxOpen: 6, ind: true },
};
// konto F: maks. pogorszenie ceny względem aplikacji i czas ważności zlecenia z limitem
const COPY = { limitMs: 36e5 };
// Reset kont przy zmianie zasad: poprzedni okres trafia do archiwum w tym samym pliku (nic nie jest kasowane)
const RESET_TAG = '2026-12-01-trzy-boty';
const RESET_NOTE = 'Od 1.12.2026 zostają 3 boty (BingX, OKX Europe, Kraken) z tą samą strategią: kopia zielonych scenariuszy (nowy model, pamięć 1200 świec), ryzyko 1%, ciągnięcie zysku po celu, filtr podwójnego dołka. Konta A–I w archiwum.';
const OUT_DIR = process.env.OUT_DIR || path.join(__dirname, '..', 'out');
const H_MS = { '1h': 24 * 36e5, '4h': 72 * 36e5, '7dd': 21 * 864e5, '1d': 42 * 864e5 }; // 7 dni: do 3× horyzontu, jak 14 dni
const IV_LABEL = { '1h': '24 godz.', '4h': '3 dni', '7dd': '7 dni', '1d': '14 dni', trend: 'trend dzienny' };
const M5 = 5 * 6e4, H1 = 36e5;

// ---------- stan: odczyt i zapis ----------
// BOT_IN = plik z poprzednim stanem (workflow pobiera go z gałęzi „data”), BOT_PREV_STATUS = ok | missing | error.
// Pierwszy start tylko wtedy, gdy poprzedniego stanu NA PEWNO nie ma (missing) albo BOT_INIT=1. Każdy inny problem = błąd.
function loadState(env = process.env) {
  const status = env.BOT_PREV_STATUS || (env.BOT_IN ? 'ok' : 'missing');
  if (env.BOT_INIT === '1') return null;
  if (status === 'missing') return null;
  if (status !== 'ok' || !env.BOT_IN) throw new Error(`nie udało się pobrać poprzedniego stanu bota (status: ${status}) – przerywam, żeby nie wyzerować kont`);
  if (!fs.existsSync(env.BOT_IN)) throw new Error('brak pliku z poprzednim stanem bota – przerywam');
  let st;
  try { st = JSON.parse(fs.readFileSync(env.BOT_IN, 'utf8')); } catch (e) { throw new Error('uszkodzony plik stanu bota: ' + e.message); }
  validateState(st);
  return st;
}
function validateState(st) {
  if (!st || typeof st !== 'object') throw new Error('stan bota: brak obiektu');
  if (!st.accounts && st.balance !== undefined) return; // stary format (jedno konto) – migracja w main
  if (!st.accounts || typeof st.accounts !== 'object') throw new Error('stan bota: brak kont');
  for (const [k, a] of Object.entries(st.accounts)) {
    if (!isFinite(a.balance) || a.balance <= 0) throw new Error(`stan bota: konto ${k} ma niepoprawne saldo`);
    if (!Array.isArray(a.positions) || !Array.isArray(a.closed)) throw new Error(`stan bota: konto ${k} – uszkodzone listy pozycji`);
  }
}
function saveState(file, state) {
  validateState(state);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file); // zapis atomowy
}
const fresh = now => ({ startedAt: now, balance: BASE.startBalance, positions: [], closed: [], equity: [], day: null, log: [] });

// ---------- pomocnicze ----------
const fill = (px, side, opening) => px * ((side === 'LONG') === opening ? 1 + BASE.slipPct : 1 - BASE.slipPct);
const pnl = (p, px) => (p.side === 'LONG' ? px - p.entry : p.entry - px) * p.qty;
const stamp = t => new Date(t).toISOString().slice(0, 16);
const dayKey = (t, tz = BASE.dayTZ) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
const costPerUnit = px => px * 2 * (BASE.feePct + BASE.slipPct); // wejście + wyjście
// możliwa strata pozycji przy stopie (z kosztami); po przesunięciu stopu na zysk – 0
const openRisk = p => Math.max(0, (p.side === 'LONG' ? p.entry - p.stop : p.stop - p.entry) * p.qty) + costPerUnit(p.entry) * p.qty;
const unrealized = (st, byBase) => st.positions.reduce((a, p) => {
  const l = byBase.get(E.cleanBase(p.base));
  return a + (l ? pnl(p, l.price) - costPerUnit(p.entry) * p.qty : -costPerUnit(p.entry) * p.qty);
}, 0);

// świece → lista zamkniętych barów { t, dur, o, h, l, c }; 1h tylko dla okresu przed pierwszą świecą 5m
function mergeBars(k1h, k5m, now) {
  const bars = [];
  const first5 = k5m && k5m.t.length ? k5m.t[0] : Infinity;
  if (k1h) for (let i = 0; i < k1h.t.length; i++) if (k1h.t[i] + H1 <= first5 && k1h.t[i] + H1 <= now) bars.push({ t: k1h.t[i], dur: H1, o: k1h.o[i], h: k1h.h[i], l: k1h.l[i], c: k1h.c[i] });
  if (k5m) for (let i = 0; i < k5m.t.length; i++) if (k5m.t[i] + M5 <= now) bars.push({ t: k5m.t[i], dur: M5, o: k5m.o[i], h: k5m.h[i], l: k5m.l[i], c: k5m.c[i] });
  return bars.sort((a, b) => a.t - b.t);
}

// ---------- rozliczenie jednej pozycji na barach (czysta funkcja, testowana) ----------
// zwraca { done: [cena, powód, czas, extra] | null } i aktualizuje p.checkedTo / p.stop / p.best / p.lastClose
function settle(p, bars, now) {
  const L = p.side === 'LONG';
  let done = null;
  if (p.checkedTo === undefined || p.checkedTo < p.openedAt - H1) p.checkedTo = p.openedAt;
  for (const b of bars) {
    const bEnd = b.t + b.dur;
    if (bEnd <= p.checkedTo) continue;            // już przetworzona (każda świeca tylko raz)
    if (b.t < p.checkedTo && b.t >= p.openedAt) continue; // nakłada się z przetworzonym odcinkiem (inna rozdzielczość)
    if (bEnd > now) break;                        // świeca jeszcze trwa
    if (bEnd > p.end) break;                      // kończy się po końcu scenariusza
    const entryBar = b.t < p.openedAt;            // świeca, w której nastąpiło wejście
    // 1) stop – z uwzględnieniem luki
    const hitS = L ? b.l <= p.stop : b.h >= p.stop;
    if (hitS) {
      const gap = !entryBar && (L ? b.o < p.stop : b.o > p.stop);
      done = [gap ? b.o : p.stop, p.trailing ? 'ciągnięty stop' : 'stop', bEnd, gap ? { gap: true } : null];
      p.checkedTo = bEnd; break;
    }
    // 2) cel (nie w świecy wejścia – nie wiemy, czy ruch był po wejściu)
    if (!entryBar && !p.trail) {
      const hitT = L ? b.h >= p.target : b.l <= p.target;
      if (hitT) { done = [p.target, 'cel', bEnd, null]; p.checkedTo = bEnd; break; }
    }
    // 3) ciągnięty stop: nowy poziom obowiązuje od następnej świecy
    if (p.chandelier && !entryBar) {
      // tylko na zamknięciu dnia (UTC): najlepsze zamknięcie − rDist, jak w teście na historii
      if ((b.t + b.dur) % 864e5 === 0) {
        p.best = L ? Math.max(p.best || p.entry, b.c) : Math.min(p.best || p.entry, b.c);
        const ns = L ? p.best - p.rDist : p.best + p.rDist;
        if (L ? ns > p.stop : ns < p.stop) { p.stop = ns; p.trailing = true; }
      }
    } else if (p.trail && !entryBar) {
      p.best = L ? Math.max(p.best || p.entry, b.h) : Math.min(p.best || p.entry, b.l);
      if (L ? p.best >= p.target : p.best <= p.target) {
        let ns = L ? p.best - p.rDist : p.best + p.rDist;
        // konto I: po celu co najmniej połowa drogi do celu zostaje zabezpieczona
        if (p.lockHalf) ns = L ? Math.max(ns, p.entry + (p.lockHalf - p.entry) * 0.5) : Math.min(ns, p.entry - (p.entry - p.lockHalf) * 0.5);
        if (L ? ns > p.stop : ns < p.stop) { p.stop = ns; p.trailing = true; }
      }
    }
    if (!entryBar) p.lastClose = b.c;
    p.checkedTo = bEnd;
  }
  // 4) koniec czasu
  if (!done && now >= p.end) {
    const covered = p.checkedTo >= p.end - H1; // dane prawie do końca scenariusza
    if (covered && p.lastClose !== undefined) done = [p.lastClose, 'czas minął', p.end, null];
    else if (now >= p.end + 3 * H1) {
      if (p.lastClose !== undefined) done = [p.lastClose, 'czas minął (niepełne dane)', p.end, { noData: true }];
      else return { done: null, needLive: true };
    }
  }
  return { done };
}

// ---------- kandydaci dla każdego konta ----------
function candidates(key, res) {
  const out = [];
  for (const iv of BASE.horizons) {
    const big = E.rankTop(res.coins, iv, 'all', 15, 'big').filter(r => r.tier === 0);
    const eq = E.rankTop(res.coins, iv, 'all', 15, 'equal').filter(r => r.tier === 0 && r.d.p >= 0.55);
    const mk = (r, mode) => {
      const mv = Math.abs(r.d.movePct) / 100, sp = Math.abs(r.d.stopPct) / 100, c = 2 * (BASE.feePct + BASE.slipPct);
      // oczekiwany wynik w R po kosztach: p·(cel−koszty) − (1−p)·(stop+koszty), w jednostkach stopu.
      // Przybliżenie: zakończenia po czasie liczone jak brak wyniku (0 R) – nie znamy ich rozkładu dla każdego coina.
      const ev = sp > 0 ? (r.d.p * (mv - c) - (1 - r.d.p) * (sp + c)) / sp : -1;
      return { coin: r.coin, iv, side: r.d.dir, p: r.d.p, mode, lift: r.lift, movePct: mv * 100, stopPct: sp * 100, ev, signalPrice: r.coin.res[iv].price, tickerPrice: r.coin.price };
    };
    if (key === 'A') big.forEach(r => out.push(mk(r, 'big')));
    if (key === 'D') big.forEach(r => { const c = mk(r, 'big'); if (c.stopPct >= 1.3) out.push(c); });
    if (key === 'B') eq.forEach(r => out.push(mk(r, 'equal')));
    if (key === 'E' && iv === BASE.horizons[0]) {
      // E dodatkowo: sygnały „z trendem” ze świec dziennych (wybicie 55 dni, ciągnięty stop 3×ATR, bez stałego celu)
      for (const coin of res.coins) {
        const ts = coin.res && coin.res['1d'] && coin.res['1d'].trendSig; if (!ts) continue;
        out.push({ coin, iv: '1d', side: ts.side, p: 0, mode: 'trend', lift: 0, movePct: 0, stopPct: ts.stopPct, ev: 0.12, signalPrice: ts.price, tickerPrice: coin.price, trendSig: ts });
      }
    }
    if (key === 'E') {
      // idealna okazja dla każdego coina: spośród układów 2:1 / 1:1 / 1:2, które zdały test, ten z najwyższym
      // oczekiwanym wynikiem po kosztach (szansa × wielkość wygranej − strata); przy remisie (±0,03R) wyższa szansa.
      // Tylko scenariusze z wyraźnym zyskiem oczekiwanym (≥ 0,15R).
      const m = new Map();
      for (const mode of ['big', 'equal', 'safe']) for (const r of E.rankTop(res.coins, iv, 'all', 30, mode).filter(r => r.tier === 0)) {
        const c = mk(r, mode); if (c.ev < 0.15) continue;
        const k = c.coin.base + iv, o = m.get(k);
        if (!o || c.ev > o.ev + 0.03 || (Math.abs(c.ev - o.ev) <= 0.03 && c.p > o.p)) m.set(k, c);
      }
      out.push(...m.values());
    }
    if (key === 'C') {
      const m = new Map();
      for (const c of [...big.map(r => mk(r, 'big')), ...eq.map(r => mk(r, 'equal'))]) {
        const k = c.coin.base + iv; if (!m.has(k) || c.ev > m.get(k).ev) m.set(k, c);
      }
      for (const c of m.values()) if (c.ev >= 0.1) out.push(c);
    }
  }
  return out.sort((a, b) => (key === 'C' || key === 'E' ? b.ev - a.ev : b.lift - a.lift));
}

// tryb obserwacji: zwraca powód albo null
function observeCheck(st, equity) {
  const peak = Math.max(st.peakEquity || BASE.startBalance, equity);
  if ((peak - equity) / peak >= BASE.observeDD) return `spadek equity ${((peak - equity) / peak * 100).toFixed(1)}% od szczytu`;
  const last = st.closed.slice(0, BASE.observeN);
  if (last.length >= BASE.observeN) { const sum = last.reduce((a, p) => a + (p.r || 0), 0); if (sum <= BASE.observeR) return `ostatnie ${BASE.observeN} transakcji: ${sum.toFixed(1)}R`; }
  return null;
}

// walidacja wejścia – zwraca powód odrzucenia albo null
function rejectEntry(c, live, now, resAgeMs) {
  if (resAgeMs > BASE.maxResultsAgeMs) return 'nieaktualne wyniki skanu';
  if (!live || !(live.price > 0) || !isFinite(live.price)) return 'brak ceny';
  if (live.qv < BASE.minQv) return 'mały obrót';
  // spread: połowa spreadu to koszt wejścia ponad model kosztów – odrzucamy, gdy przekracza zakładany poślizg
  if (live.bid > 0 && live.ask > 0 && (live.ask - live.bid) / 2 / live.price > BASE.slipPct) return 'za szeroki spread';
  if (c.side !== 'LONG' && c.side !== 'SHORT') return 'zły kierunek';
  const stp = c.stopPct / 100, tgt = c.movePct / 100;
  if (!(stp > 0.001 && stp < 0.5) || (c.mode !== 'trend' && !(tgt > 0 && tgt < 1))) return 'zły cel/stop';
  if (c.mode === 'trend' && c.trendSig && now - c.trendSig.t > 2 * 864e5) return 'stary sygnał trendu';
  // cena uciekła od chwili sygnału o więcej niż połowę odległości stopu → scenariusz nieaktualny
  const ref = c.tickerPrice > 0 ? c.tickerPrice : c.signalPrice;
  if (ref > 0 && Math.abs(live.price / ref - 1) > stp * 0.5) return 'cena uciekła od sygnału';
  return null;
}

// ---------- konto G: wskaźniki (bez modelu) ----------
const emaArr = (x, n) => { const a = 2 / (n + 1), o = [x[0]]; for (let i = 1; i < x.length; i++) o.push(o[i - 1] + a * (x[i] - o[i - 1])); return o; };
function rsiArr(c, n = 14) {
  const o = new Array(c.length).fill(50); let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    if (i >= n) o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return o;
}
// sygnał na ZAMKNIĘTYCH świecach 1h (k = { t,o,h,l,c,v }); zwraca { side, stopPct, price, why } albo null
function indSignal(k, now) {
  const n = k.c.length; if (n < 60) return null;
  let m = n; while (m > 0 && k.t[m - 1] + H1 > now) m--; // tylko zamknięte
  if (m < 60 || now - (k.t[m - 1] + H1) > H1) return null; // ostatnia zamknięta świeca musi być świeża
  const c = k.c.slice(0, m), h = k.h.slice(0, m), l = k.l.slice(0, m), o = k.o.slice(0, m), v = k.v.slice(0, m);
  const e20 = emaArr(c, 20), e50 = emaArr(c, 50), rsi = rsiArr(c), i = m - 1;
  let atr = 0; for (let j = i - 13; j <= i; j++) atr += Math.max(h[j] - l[j], Math.abs(h[j] - c[j - 1]), Math.abs(l[j] - c[j - 1])) / 14;
  const W = 6, from = i - W + 1;
  const volBounce = v.slice(from, i + 1).reduce((a, x) => a + x, 0) / W, volBase = v.slice(i - 26, from).reduce((a, x) => a + x, 0) / 20;
  const down = [...Array(10).keys()].every(d => e20[i - d] < e50[i - d]) && e50[i] < e50[i - 10] && c[i] < e50[i];
  const up = [...Array(10).keys()].every(d => e20[i - d] > e50[i - d]) && e50[i] > e50[i - 10] && c[i] > e50[i];
  const hiW = Math.max(...h.slice(from, i + 1)), loW = Math.min(...l.slice(from, i + 1));
  const rsiMax = Math.max(...rsi.slice(from, i + 1)), rsiMin = Math.min(...rsi.slice(from, i + 1));
  let side = null, stop = 0;
  // short: odbicie do EMA20 (RSI ≥ 50) na słabym wolumenie, ostatnia świeca spadkowa zamyka się pod EMA20, RSI zawraca w dół
  if (down && hiW >= e20[i] && rsiMax >= 50 && c[i] < e20[i] && c[i] < o[i] && rsi[i] < rsi[i - 1] && rsi[i] > 30 && volBounce < volBase) { side = 'SHORT'; stop = hiW + 0.3 * atr; }
  if (up && loW <= e20[i] && rsiMin <= 50 && c[i] > e20[i] && c[i] > o[i] && rsi[i] > rsi[i - 1] && rsi[i] < 70 && volBounce < volBase) { side = 'LONG'; stop = loW - 0.3 * atr; }
  if (!side) return null;
  const stopPct = Math.abs(stop / c[i] - 1) * 100;
  if (stopPct < 1.3 || stopPct > 8) return null;
  return { side, stopPct, price: c[i], t: k.t[i], why: `trend ${side === 'SHORT' ? 'spadkowy' : 'wzrostowy'}, RSI ${rsi[i].toFixed(0)}, wolumen odbicia ${(volBounce / volBase * 100).toFixed(0)}% średniej` };
}
// 21.11.2026: próg obniżony z 45% do 38% – przy 45% przez ~34 godz. sito przechodził 1 coin z ~250 (zero wejść)
const G_MIN_P = 0.38;
const G_P = (co, side) => { const b = co.res && co.res['1h'] && co.res['1h'].big, x = b && b[side === 'LONG' ? 'long' : 'short']; return x && x.p > 0 ? x.p : 0; };
// kandydaci G: wstępne sito z wyników skanu (EMA20/EMA50 i cena), potem świece 1h z BingX dla najmocniejszych trendów
async function indCandidates(res, byBase, now) {
  if (!res.klines1h) return [];
  const seen = new Set();
  // wszystkie giełdy, jeśli coin jest na BingX (np. DODO z Binance); każdy coin raz, pierwszeństwo BingX
  const pre = [...res.coins].sort((a, b) => (b.ex === 'bingx') - (a.ex === 'bingx')).filter(co => !seen.has(E.cleanBase(co.base)) && seen.add(E.cleanBase(co.base)) && co.res && co.res['1h'] && co.res['1h'].ma && byBase.has(E.cleanBase(co.base)))
    .map(co => { const ma = co.res['1h'].ma, pr = co.res['1h'].price; return { co, s: ma.ema50 > 0 ? (ma.ema20 / ma.ema50 - 1) : 0, pr, ma }; })
    .filter(x => (x.s < 0 && x.pr < x.ma.ema50) || (x.s > 0 && x.pr > x.ma.ema50))
    // model w układzie 2:1 musi dawać ≥ G_MIN_P (38%) w kierunku trendu (próg opłacalności ok. 33%) – od 20.11.2026, obniżone 21.11
    .filter(x => G_P(x.co, x.s < 0 ? 'SHORT' : 'LONG') >= G_MIN_P)
    .sort((a, b) => Math.abs(b.s) - Math.abs(a.s)).slice(0, 30);
  const out = [];
  for (const x of pre) {
    let k = null; try { k = await res.klines1h(byBase.get(E.cleanBase(x.co.base)).sym); } catch (e) { }
    const sg = k && indSignal(k, now); if (!sg) continue;
    const p = G_P(x.co, sg.side); if (p < G_MIN_P) continue;
    out.push({ coin: x.co, iv: '1h', side: sg.side, p, mode: 'ind', lift: Math.abs(x.s), movePct: sg.stopPct * 2, stopPct: sg.stopPct, ev: 0, signalPrice: sg.price, tickerPrice: sg.price, why: sg.why + `, model 2:1: ${(p * 100).toFixed(0)}%` });
  }
  return out;
}

// ---------- konto F: kopia aplikacji ----------
// nowe zielone scenariusze z historii aplikacji (zapisane po ostatnim uruchomieniu konta)
function copyCandidates(st, hist, now, ivs = ['1h', '4h']) {
  const since = st.lastPickT || now - 30 * 6e4;
  return (hist || []).filter(p => p.method === 2 && p.status === 'open' && p.t > since && p.t <= now && p.end > now
    && ivs.includes(p.iv) // domyślnie 24 godz. i 3 dni; konto K od 12.12.2026: 3 dni i 14 dni
    && p.price > 0 && p.target > 0 && p.stop > 0 && (p.dir === 'LONG' || p.dir === 'SHORT'))
    .sort((a, b) => (b.lift || 0) - (a.lift || 0));
}
// zlecenie z limitem: pierwsza ZAMKNIĘTA świeca, która zaczęła się po złożeniu zlecenia i dotknęła limitu.
// Świecy, w której złożono zlecenie, nie liczymy (nie wiemy, czy dołek był przed, czy po). Otwarcie świecy
// już po lepszej stronie limitu → wykonanie po cenie otwarcia (tak działa zlecenie z limitem).
function limitFill(o, bars, now) {
  const L = o.side === 'LONG';
  for (const b of bars) {
    if (b.t < o.placedAt) continue;
    if (b.t >= o.expires || b.t + b.dur > now) break;
    if (L ? b.l <= o.limit : b.h >= o.limit) return { t: b.t + 1, px: (L ? b.o < o.limit : b.o > o.limit) ? b.o : o.limit };
  }
  return null;
}
// otwarcie pozycji F (cel i stop z aplikacji, wielkość wg ryzyka konta) – zwraca pozycję albo powód odrzucenia
const DIR_PER_HOUR = 2; // ograniczenie korelacji: maks. 2 nowe pozycje w tym samym kierunku w ciągu godziny (konta F, H, I)
function copyOpen(st, o, entry, t, byBase, key) {
  const A = ACCOUNTS[key], riskPct = A.riskPct || BASE.riskPct, L = o.side === 'LONG';
  const sameDir = [...st.positions, ...st.closed.slice(-30)].filter(p => p.side === o.side && Math.abs(t - p.openedAt) < 36e5).length;
  if (sameDir >= DIR_PER_HOUR) return `już ${sameDir} nowe pozycje ${L ? 'LONG' : 'SHORT'} w tej godzinie (limit korelacji)`;
  if (L ? !(o.stop < entry && entry < o.target) : !(o.target < entry && entry < o.stop)) return 'cena poza celem/stopem';
  const dist = Math.abs(entry - o.stop), eqNow = st.balance + unrealized(st, byBase);
  let qty = eqNow * riskPct / (dist + costPerUnit(entry));
  const riskRoom = eqNow * (A.maxOpenRisk || BASE.maxOpenRisk) - st.positions.reduce((a, p) => a + openRisk(p), 0);
  if (riskRoom <= eqNow * riskPct * 0.3) return 'limit łącznego ryzyka';
  qty = Math.min(qty, riskRoom / (dist + costPerUnit(entry)));
  const room = eqNow * BASE.maxLeverage - st.positions.reduce((a, p) => a + p.entry * p.qty, 0);
  if (room <= eqNow * 0.05) return 'limit dźwigni';
  if (qty * entry > room) qty = room / entry;
  if (!(qty > 0) || !isFinite(qty)) return 'zła wielkość pozycji';
  const ext = A.trail && o.pickT ? Math.max(0, o.end - o.pickT) : A.trader ? TR.H : 0;
  const pos = { id: `${t}-${o.sym}`, base: o.base, sym: o.sym, side: o.side, iv: o.iv, mode: o.mode || (A.trail ? 'copytrail' : 'copy'), openedAt: t, end: o.end + ext,
    qv: (byBase.get(E.cleanBase(o.base)) || {}).qv ?? null,
    ...(A.trail ? { trail: true, rDist: dist, best: entry } : {}),
    ...(A.trader ? { trail: true, rDist: dist, best: entry, lockHalf: o.target } : {}),
    entry, qty, target: o.target, stop: o.stop, p: o.p || 0, ev: 0, lift: o.lift || 0, costR: +(costPerUnit(entry) / dist).toFixed(3),
    checkedTo: t, method: BASE.method, appPrice: o.limit, pickId: o.pickId, fillType: o.fillType || 'limit', spreadPct: o.spreadPct ?? null };
  pos.risk = openRisk(pos);
  st.positions.push(pos);
  st.log.unshift(`${stamp(t)} otwarto ${o.base} ${o.side} (${IV_LABEL[o.iv] || o.iv}, ${o.label || (A.trail ? 'kopia + ciągnięcie zysku' : 'kopia aplikacji 2:1')}) po ${entry.toPrecision(5)}${pos.fillType === 'limit' ? ' (zlecenie z limitem)' : ''}${o.why ? ' – ' + o.why : ''}`);
  return pos;
}
// 0. czekające zlecenia z limitem: wykonane → pozycja, po czasie → anulowane
async function copyFills(key, st, barsFor, byBase, now) {
  st.pending = st.pending || [];
  for (const o of [...st.pending]) {
    const f = limitFill(o, (await barsFor(o.sym)) || [], now);
    const sh = (st.shadow || []).find(x => x.id === o.id);
    if (f && (o.side === 'LONG' ? f.px <= o.stop : f.px >= o.stop)) { if (sh) sh.status = 'anulowane'; st.log.unshift(`${stamp(now)} zlecenie ${o.base} ${o.side} anulowane – cena przeskoczyła stop`); st.pending = st.pending.filter(x => x !== o); continue; }
    if (f) {
      const r = copyOpen(st, o, f.px, f.t, byBase, key); if (sh) sh.status = typeof r === 'string' ? 'pominięte' : 'wykonane';
      if (typeof r === 'string') st.log.unshift(`${stamp(now)} zlecenie ${o.base} ${o.side} wykonane, ale pominięte: ${r}`);
      else if (COPY_CHART[key]) await copyChart(key, o, 'WEJŚCIE – zlecenie z limitem wykonane', { entry: f.px, entryLabel: 'wejście', checks: `scenariusz z aplikacji · ${IV_LABEL[o.iv] || o.iv} · układ 2:1` }, st);
      st.pending = st.pending.filter(x => x !== o);
    } else if (now >= o.expires) {
      if (sh) sh.status = 'wygasło';
      st.log.unshift(`${stamp(now)} zlecenie z limitem ${o.base} ${o.side} po ${o.limit.toPrecision(5)} wygasło – cena nie wróciła`);
      st.pending = st.pending.filter(x => x !== o);
    }
  }
}
// Pomiar „co by było przy wejściu od razu” dla zleceń z limitem (tylko statystyka, nie zmienia pozycji ani salda).
// Cel i stop jak w aplikacji, bez ciągnięcia zysku i bez kosztów; stop i cel w tej samej świecy = stop (ostrożnie).
async function shadowResolve(st, barsFor, now) {
  for (const s of st.shadow || []) {
    if (s.r !== null) continue;
    const bars = (await barsFor(s.sym)) || []; const L = s.side === 'LONG', risk = Math.abs(s.mkt - s.stop); if (!(risk > 0)) { s.r = 0; continue; }
    let last = null;
    for (const b of bars) {
      if (b.t < s.placedAt) continue; if (b.t + b.dur > now) break;
      if (b.t >= s.end) { if (last !== null) { s.r = +((L ? last - s.mkt : s.mkt - last) / risk).toFixed(2); s.how = 'czas minął'; } break; }
      if (L ? b.l <= s.stop : b.h >= s.stop) { s.r = -1; s.how = 'stop'; break; }
      if (L ? b.h >= s.mktTgt : b.l <= s.mktTgt) { s.r = +(Math.abs(s.mktTgt - s.mkt) / risk).toFixed(2); s.how = 'cel'; break; }
      last = b.c;
    }
    if (s.r === null && now > s.end + 6 * 36e5) { s.r = last !== null ? +((L ? last - s.mkt : s.mkt - last) / risk).toFixed(2) : 0; s.how = 'czas minął (dane)'; }
  }
}
// Wynik „realistyczny” (tylko statystyka, nie zmienia salda): dodatkowy poślizg zależny od płynności coina,
// na wejściu po cenie rynkowej i na wyjściu stopem / ciągniętym stopem / po czasie (cel = zlecenie z limitem, bez poślizgu).
function slipTier(qv) { if (!(qv > 0)) return 0.002; return qv >= 50e6 ? 0.0005 : qv >= 10e6 ? 0.001 : qv >= 2e6 ? 0.002 : 0.004; }
function realistic(st, key, byBase) {
  const venueX = ACCOUNTS[key].venue === 'kraken' ? 1.5 : 1;
  const start = st.balance - st.closed.reduce((q, c) => q + (c.net || 0), 0);
  let extra = 0;
  for (const c of st.closed) {
    if (!(c.qty > 0)) continue;
    const qv = c.qv ?? (byBase.get(E.cleanBase(c.base)) || {}).qv, x = slipTier(qv) * venueX;
    const inX = c.fillType === 'limit' ? 0 : x, outX = c.reason === 'cel' ? 0 : x;
    extra += (c.entry * inX + c.exit * outX) * c.qty;
  }
  const bal = st.balance - extra;
  st.realistic = { balance: +bal.toFixed(2), extraCost: +extra.toFixed(2), pct: +((bal / start - 1) * 100).toFixed(2), n: st.closed.length,
    note: 'dodatkowy poślizg 0,05–0,4% na stronę wg obrotu coina (Kraken ×1,5), cel bez poślizgu' };
}
// Poziom przy celu: dołki (szczyty) lokalne z ±2 świec w ostatnich 48 zamkniętych świecach 1h; ≥ 2 w odległości ≤ 0,25 ATR = wsparcie (opór).
// Zwraca poziom, jeśli leży ±0,5 ATR od celu (np. short z celem na podwójnym dołku), inaczej null. Ta sama zasada co levelAt w scripts/backtest-top.js.
function levelNearTarget(k, now, long, target) {
  if (!k || !k.t) return null;
  let idx = k.t.length - 1; while (idx >= 0 && k.t[idx] + 36e5 > now) idx--;
  if (idx < 52) return null;
  let atr = 0; for (let i = idx - 13; i <= idx; i++) atr += Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - k.c[i - 1]), Math.abs(k.l[i] - k.c[i - 1])); atr /= 14;
  if (!(atr > 0)) return null;
  const pts = [];
  for (let m = idx - 48; m <= idx - 2; m++) {
    let ok = true; for (let x = m - 2; x <= m + 2; x++) if (x !== m && (long ? k.h[x] > k.h[m] : k.l[x] < k.l[m])) { ok = false; break; }
    if (ok) pts.push(long ? k.h[m] : k.l[m]);
  }
  for (const a of pts) { const g = pts.filter(b => Math.abs(b - a) <= 0.25 * atr); if (g.length < 2) continue;
    const lv = g.reduce((q, b) => q + b, 0) / g.length; if (Math.abs(lv - target) <= 0.5 * atr) return lv; }
  return null;
}
// 3. nowe wejścia F
async function copyEntries(key, st, hist, byBase, now, skip) {
  st.pending = st.pending || [];
  const picks = copyCandidates(st, hist, now, ACCOUNTS[key].ivs);
  st.lastPickT = Math.max(st.lastPickT || now - 30 * 6e4, ...picks.map(p => p.t));
  let opened = 0;
  const pass = (p, why) => { skip(why); st.log.unshift(`${stamp(now)} pominięto ${p.base} ${p.dir} (${IV_LABEL[p.iv] || p.iv}): ${why}`); };
  for (const p of picks) {
    const live = byBase.get(E.cleanBase(p.base));
    const VN = ACCOUNTS[key].venue ? VENUES[ACCOUNTS[key].venue].name : 'BingX';
    if (!live || !(live.price > 0)) { pass(p, 'brak coina na ' + VN); continue; }
    if (st.positions.length + st.pending.length >= ACCOUNTS[key].maxOpen) { pass(p, 'maks. liczba pozycji'); continue; }
    const cb = E.cleanBase(p.base);
    if (st.positions.some(x => E.cleanBase(x.base) === cb) || st.pending.some(x => E.cleanBase(x.base) === cb)) { pass(p, 'już ma otwartą pozycję na tym coinie'); continue; }
    const L = p.dir === 'LONG';
    if (ACCOUNTS[key].lvlFilter && p.iv === '1h' && (ACCOUNTS[key].venue || (CHART_RES && CHART_RES.klines1h))) {
      let k = null; try { k = ACCOUNTS[key].venue ? await VENUES[ACCOUNTS[key].venue].klines(live.sym, '1h', 120) : await CHART_RES.klines1h(live.sym); } catch (e) { }
      const tg = p.ex !== 'bingx' ? p.target * live.price / p.price : p.target;
      const lv = levelNearTarget(k, now, L, tg);
      if (lv !== null) { pass(p, `cel przy ${L ? 'oporze' : 'wsparciu'} ${lv.toPrecision(5)} przetestowanym 2× (${L ? 'podwójny szczyt' : 'podwójny dołek'})`); continue; }
    }
    // wejście bliżej stopu (backtest 2.12.2026, konta z flagą pull): 3 dni → limit w połowie drogi do stopu (ważny 24 godz.);
    // 24 godz. → limit na dołku/szczycie z 12 ostatnich świec 1h, jeśli leży między ceną a stopem (cel 2:1 od nowego wejścia, ważny 6 godz.), inaczej od razu
    if (ACCOUNTS[key].pull) {
      const kk = live.price / p.price, e = live.price, stop = p.stop * kk, d = Math.abs(e - stop);
      let lim = null, tgt = p.target * kk, valid = 0, why = '';
      if (p.iv === '4h') { lim = L ? e - 0.5 * d : e + 0.5 * d; valid = 24 * 36e5; why = `zlecenie w połowie drogi do stopu (${lim.toPrecision(5)}) zamiast od razu po ${e.toPrecision(5)} – stop 2× bliżej, cel bez zmian`; }
      else if (p.iv === '1h') {
        let k = null; try { k = ACCOUNTS[key].venue ? await VENUES[ACCOUNTS[key].venue].klines(live.sym, '1h', 120) : await CHART_RES.klines1h(live.sym); } catch (e2) { }
        if (k && k.t) { let q = k.t.length - 1; while (q >= 0 && k.t[q] + 36e5 > now) q--;
          if (q >= 12) { let x = L ? Infinity : -Infinity; for (let i = q - 11; i <= q; i++) x = L ? Math.min(x, k.l[i]) : Math.max(x, k.h[i]);
            const ok = L ? (x >= stop + 0.15 * d && x <= e - 0.15 * d) : (x <= stop - 0.15 * d && x >= e + 0.15 * d);
            if (ok) { lim = L ? x + 0.05 * d : x - 0.05 * d; tgt = L ? lim + 2 * (lim - stop) : lim - 2 * (stop - lim); valid = 6 * 36e5;
              why = `zlecenie na ${L ? 'wsparciu' : 'oporze'} ${lim.toPrecision(5)} (${L ? 'dołek' : 'szczyt'} z ostatnich 12 godz.) zamiast od razu po ${e.toPrecision(5)} – stop bliżej, cel 2:1 od nowego wejścia`; } } }
      }
      if (lim !== null) {
        const o = { id: `${now}-${live.sym}`, pickId: p.id, pickT: p.t, base: p.base, sym: live.sym, side: p.dir, iv: p.iv, end: p.end, placedAt: now, expires: Math.min(now + valid, p.end), p: p.p, lift: p.lift,
          limit: lim, target: tgt, stop, why, fillType: 'limit', spreadPct: null };
        st.pending.push(o);
        // pomiar (bez wpływu na handel): co by było przy wejściu od razu po cenie rynkowej z celem z aplikacji
        st.shadow = st.shadow || []; st.shadow.unshift({ id: o.id, base: p.base, sym: live.sym, side: p.dir, iv: p.iv, placedAt: now, end: p.end, mkt: e, mktTgt: p.target * kk, stop, limit: lim, status: 'czeka', r: null });
        if (st.shadow.length > 300) st.shadow.length = 300;
        if (COPY_CHART[key]) await copyChart(key, o, 'zlecenie z limitem – czeka na lepszą cenę', { entry: lim, entryLabel: 'limit', checks: `cena teraz ${e.toPrecision(5)} · ważne ${valid / 36e5} godz. · ${IV_LABEL[o.iv] || o.iv}` });
        st.log.unshift(`${stamp(now)} ${p.base} ${p.dir} (${IV_LABEL[p.iv] || p.iv}): ${why}, ważne ${valid / 36e5} godz.`);
        skip('czeka zlecenie z limitem'); continue;
      }
    }
    const base = { id: `${now}-${live.sym}`, pickId: p.id, pickT: p.t, base: p.base, sym: live.sym, side: p.dir, iv: p.iv, end: p.end, placedAt: now, expires: now + COPY.limitMs, p: p.p, lift: p.lift,
      spreadPct: live.bid > 0 && live.ask > 0 ? +((live.ask - live.bid) / live.price * 100).toFixed(3) : null };
    if (p.ex !== (ACCOUNTS[key].venue || 'bingx')) {
      // scenariusz z innej giełdy (Binance/OKX): ceny różnią się między giełdami, więc wejście po cenie BingX,
      // a cel i stop w tych samych procentach co w aplikacji
      const k = live.price / p.price, px = fill(live.price, p.dir, true);
      const o = { ...base, limit: live.price, target: p.target * k, stop: p.stop * k, fillType: 'od razu (scenariusz z ' + ({ okx: 'OKX', bingx: 'BingX' }[p.ex] || 'Binance') + ', ceny z ' + VN + ')' };
      const r = copyOpen(st, o, px, now, byBase, key);
      if (typeof r === 'string') pass(p, r); else { opened++; if (COPY_CHART[key]) await copyChart(key, o, 'WEJŚCIE – po cenie ' + VN, { entry: px, entryLabel: 'wejście', checks: `scenariusz z aplikacji (${({ okx: 'OKX', bingx: 'BingX' })[p.ex] || 'Binance'}) · ${IV_LABEL[o.iv] || o.iv} · cel i stop w tych samych %` }, st); }
      continue;
    }
    // scenariusz z BingX: zlecenie z limitem dokładnie po cenie z aplikacji
    const o = { ...base, limit: p.price, target: p.target, stop: p.stop };
    if (L ? live.price >= p.target : live.price <= p.target) { pass(p, 'cena już doszła do celu'); continue; }
    if (L ? live.price <= p.stop : live.price >= p.stop) { pass(p, 'cena już za stopem'); continue; }
    const worse = L ? live.price / p.price - 1 : 1 - live.price / p.price;
    if (worse <= 0) {
      const px = L ? Math.min(fill(live.price, 'LONG', true), p.price) : Math.max(fill(live.price, 'SHORT', true), p.price);
      const r = copyOpen(st, { ...o, fillType: 'od razu' }, px, now, byBase, key);
      if (typeof r === 'string') pass(p, r); else { opened++; if (COPY_CHART[key]) await copyChart(key, o, 'WEJŚCIE – po cenie z aplikacji', { entry: px, entryLabel: 'wejście', checks: `scenariusz z aplikacji · ${IV_LABEL[o.iv] || o.iv} · układ 2:1` }, st); }
    } else {
      // cena uciekła: zlecenie czeka godzinę na powrót do ceny z aplikacji (nie wchodzi drożej)
      st.pending.push(o);
      if (COPY_CHART[key]) await copyChart(key, o, 'zlecenie z limitem – czeka na cenę z aplikacji', { entry: o.limit, entryLabel: 'limit', checks: `cena teraz ${live.price.toPrecision(5)} · zlecenie ważne 1 godz. · ${IV_LABEL[o.iv] || o.iv}` });
      st.log.unshift(`${stamp(now)} zlecenie z limitem ${p.base} ${p.dir} po ${p.price.toPrecision(5)} (cena teraz ${live.price.toPrecision(5)}, ${IV_LABEL[p.iv] || p.iv})`);
      skip('czeka zlecenie z limitem');
    }
  }
  return opened;
}


// ---------- Warianty w cieniu (od 10.12.2026) – tylko statystyka, NIE zmieniają handlu ani salda ----------
// Każdy zielony scenariusz z aplikacji dostępny na giełdzie konta (także gdy konto stoi w obserwacji albo ma limit pozycji)
// liczymy na tych samych świecach w kilku wersjach, z wejściem po cenie rynkowej w chwili scenariusza i wynikiem w R (bez kosztów):
//  base – jak bot (cel 2:1, po celu stop 1R za ceną, do 2× dłużej) · half – połowa na +1R i stop na wejście, reszta jak base
//  wide – stop za dołkiem/szczytem z 12 świec 1h (jeśli dalej niż stop z aplikacji), cel 2:1 od nowego stopu, dalej jak base
// Filtry liczone na base: trend BTC zgodny · bez świeżego wybicia szyi formacji w przeciwną stronę · maks. 5 pozycji w jedną stronę
const VAR_START = Date.UTC(2026, 11, 10, 13, 0);
function simPath(o, bars, now) {
  // o.half → część zysku (o.part, domyślnie 0,5) na +1R; stop na wejście po o.beR (domyślnie 1R, gdy jest o.half albo o.beR)
  const L = o.side === 'LONG', d = o.rDist, part = o.half ? (o.part ?? 0.5) : 0, beR = o.beR ?? (o.half ? 1 : null);
  let stop = o.stop, best = o.entry, half = false, last = null;
  const t1 = L ? o.entry + d : o.entry - d, tg = L ? o.entry + 2 * d : o.entry - 2 * d, tb = beR ? (L ? o.entry + beR * d : o.entry - beR * d) : null;
  const R = px => { const rr = (L ? px - o.entry : o.entry - px) / d; return +(half && part ? part + (1 - part) * rr : rr).toFixed(2); };
  for (const b of bars) {
    const bEnd = b.t + b.dur; if (bEnd <= o.openedAt) continue; if (bEnd > now) return null; if (bEnd > o.end) break;
    const entryBar = b.t < o.openedAt;
    if (L ? b.l <= stop : b.h >= stop) return { r: R(!entryBar && (L ? b.o < stop : b.o > stop) ? b.o : stop), te: bEnd };
    if (entryBar) continue;
    // wyjście czasowe: po o.cutAfter ms, jeśli cena nie doszła nawet do +o.cutMinR, zamykamy po zamknięciu świecy
    if (o.cutAfter && bEnd >= o.openedAt + o.cutAfter && !half && (L ? Math.max(best, b.h) - o.entry : o.entry - Math.min(best, b.l)) < (o.cutMinR ?? 0.5) * d) return { r: R(b.c), te: bEnd };
    if (part && !half && (L ? b.h >= t1 : b.l <= t1)) half = true;
    if (tb !== null && (L ? b.h >= tb : b.l <= tb) && (L ? o.entry > stop : o.entry < stop)) stop = o.entry;
    best = L ? Math.max(best, b.h) : Math.min(best, b.l);
    if (L ? best >= tg : best <= tg) { const ns = L ? best - d : best + d; if (L ? ns > stop : ns < stop) stop = ns; }
    last = b.c;
  }
  if (now < o.end) return null;
  return { r: last === null ? 0 : R(last), te: o.end };
}
async function varCollect(key, st, hist, byBase, barsFor, now) {
  if (now < VAR_START) return;
  st.vars = st.vars || [];
  const since = Math.max(st.varPickT || now - 30 * 6e4, VAR_START - 30 * 6e4);
  const picks = (hist || []).filter(p => p.method === 2 && p.status === 'open' && p.t > since && p.t <= now && p.end > now && (p.iv === '1h' || p.iv === '4h')
    && p.price > 0 && p.target > 0 && p.stop > 0 && (p.dir === 'LONG' || p.dir === 'SHORT'));
  st.varPickT = Math.max(since, ...picks.map(p => p.t));
  for (const p of picks) {
    const live = byBase.get(E.cleanBase(p.base)); if (!live || !(live.price > 0)) continue;
    if (st.vars.some(v => v.base === p.base && v.r === undefined)) continue; // jeden scenariusz na coin naraz (jak bot)
    const kk = live.price / p.price, L = p.dir === 'LONG', entry = live.price, stop = p.stop * kk, d = Math.abs(entry - stop);
    if (!(d > 0) || (L ? stop >= entry : stop <= entry)) continue;
    const v = { id: `${now}-${live.sym}`, pickId: p.id, base: p.base, sym: live.sym, side: p.dir, iv: p.iv, openedAt: now, end: p.end + Math.max(0, p.end - p.t), entry, stop, rDist: d, btc: p.btcTrend ?? null };
    try {
      const bars = ((await barsFor(live.sym)) || []).filter(b => b.dur === H1 && b.t + H1 <= now);
      if (bars.length >= 30) {
        const k = { o: bars.map(b => b.o), h: bars.map(b => b.h), l: bars.map(b => b.l), c: bars.map(b => b.c) }, q = bars.length - 1;
        let atr = 0; for (let i = q - 13; i <= q; i++) atr += Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - k.c[i - 1]), Math.abs(k.l[i] - k.c[i - 1])); atr /= 14;
        let x = L ? Infinity : -Infinity; for (let i = q - 11; i <= q; i++) x = L ? Math.min(x, k.l[i]) : Math.max(x, k.h[i]);
        const ws = L ? x - 0.1 * atr : x + 0.1 * atr; v.wStop = (L ? ws < stop : ws > stop) ? ws : stop;
        const z = E.patternsAt(k, q, atr); v.neck = L ? /-b$/.test(z.top || '') : /-b$/.test(z.bot || '');
        v.patW = (L ? z.bot : z.top) || null; v.patA = (L ? z.top : z.bot) || null; v.eng = z.eng * (L ? 1 : -1);
      }
    } catch (e) { }
    st.vars.unshift(v);
  }
  if (st.vars.length > 400) st.vars.length = 400;
}
async function varResolve(st, barsFor, now) {
  for (const v of st.vars || []) {
    if (v.r !== undefined) continue;
    const bars = (await barsFor(v.sym)) || [];
    const a = simPath({ ...v, half: false }, bars, now), b = simPath({ ...v, half: true }, bars, now);
    const ws = v.wStop ?? v.stop, c = simPath({ ...v, stop: ws, rDist: Math.abs(v.entry - ws), half: false }, bars, now);
    const q = simPath({ ...v, half: true, part: 0.3 }, bars, now), e = simPath({ ...v, half: false, beR: 1.5 }, bars, now);
    const sw = (k) => { const st = v.side === 'LONG' ? v.entry - k * v.rDist : v.entry + k * v.rDist; return simPath({ ...v, stop: st, rDist: k * v.rDist, half: false }, bars, now); };
    const w15 = sw(1.5), t07 = sw(0.7), hz = (v.end - v.openedAt) / 2, tc = simPath({ ...v, half: false, cutAfter: hz / 3, cutMinR: 0.5 }, bars, now);
    if (a && b && c && q && e && w15 && t07 && tc) { v.r = a.r; v.te = a.te; v.rh = b.r; v.rw = c.r; v.rq = q.r; v.rb = e.r; v.r15 = w15.r; v.r07 = t07.r; v.rtc = tc.r; }
    else if (now > v.end + 12 * H1) { v.r = 0; v.rh = 0; v.rw = 0; v.rq = 0; v.rb = 0; v.r15 = 0; v.r07 = 0; v.rtc = 0; v.te = v.end; v.noData = true; }
  }
}
function varStats(st) {
  const V = (st.vars || []).filter(v => v.r !== undefined && !v.noData).sort((a, b) => a.openedAt - b.openedAt);
  const agree = v => v.btc !== null && v.btc !== undefined && (v.side === 'LONG' ? v.btc > 0.5 : v.btc < -0.5);
  const capped = []; for (const v of V) { const openSame = capped.filter(x => x.side === v.side && x.openedAt <= v.openedAt && x.te > v.openedAt).length; if (openSame < 5) capped.push(v); }
  const row = (name, arr, key = 'r') => { arr = arr.filter(x => typeof x[key] === 'number'); const n = arr.length, w = arr.filter(x => x[key] > 0).length, sum = arr.reduce((a, x) => a + x[key], 0); return { name, n, win: n ? +(w / n).toFixed(3) : 0, sumR: +sum.toFixed(1) }; };
  return { since: VAR_START, open: (st.vars || []).filter(v => v.r === undefined).length, rows: [
    row('jak teraz (wejście od razu)', V), row('połowa zysku na +1R, stop na wejście', V, 'rh'), row('stop za dołkiem/szczytem z 12 godz.', V, 'rw'),
    row('tylko zgodnie z trendem BTC', V.filter(agree)), row('bez wybicia szyi formacji przeciw', V.filter(v => !v.neck)), row('maks. 5 pozycji w jedną stronę', capped),
    row('trend BTC + połowa na +1R', V.filter(agree), 'rh'), row('30% zysku na +1R, stop na wejście', V, 'rq'), row('bez częściowego zysku, stop na wejście po +1,5R', V, 'rb'),
    row('stop 1,5× szerszy (cel 2:1 od nowego stopu)', V, 'r15'), row('stop 0,7× węższy (cel 2:1 od nowego stopu)', V, 'r07'),
    row('szybkie cięcie: po 1/3 czasu bez +0,5R – wyjście', V, 'rtc'),
    row('tylko z formacją zgodną (szczyt/dno, gł. z ramionami)', V.filter(v => v.patW)), row('tylko z engulfingiem zgodnym', V.filter(v => v.eng === 1)) ] };
}

// ---------- konto I: trader – model podsuwa, bot sam potwierdza ----------
var TR = { lift: 0.05, top: 20, minScore: 2, watchMs: 3 * 36e5, H: 24 * 36e5, minRR: 1.2 };
const rrAt = (w, e) => Math.abs(w.target - e) / Math.abs(e - w.stop);
// kandydaci: 24 godz., układ 2:1, p > próg + 2 pkt, skill ≥ 1%, przewaga ≥ 5 pkt, stop ≥ 1,3%, bez ostrzeżeń
function traderCandidates(res, now) {
  const out = [];
  for (const co of res.coins || []) {
    const a = co.res && co.res['1h']; if (!a || a.error || a.regime || !a.big) continue;
    if ((E.isExtreme && E.isExtreme(co)) || (E.isIlliquid && E.isIlliquid(co))) continue;
    let best = null;
    for (const side of ['long', 'short']) {
      const d = E.dirOf(a, 'big', side); if (!d || d.p === null || d.weak || d.tooWide) continue;
      const lift = d.p - d.hist;
      if (!(d.p > 1 / 3 + 0.02 && (d.skill || 0) >= 0.01 && lift >= TR.lift && Math.abs(d.stopPct) >= E.MIN_STOP_PCT)) continue;
      if (!best || lift > best.lift) best = { co, a, d, lift };
    }
    if (best) out.push(best);
  }
  return out.sort((x, y) => y.lift - x.lift).slice(0, TR.top);
}
// punkty potwierdzenia na ostatniej ZAMKNIĘTEJ świecy 1h (q); k4 – świece 4h do trendu
function traderScore(k, k4, q, long) {
  const c = k.c, a = 2 / 21, ema = [c[0]], rsi = new Array(c.length).fill(50); let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) { ema.push(ema[i - 1] + a * (c[i] - ema[i - 1])); const d = c[i] - c[i - 1], u = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= 14) { g += u / 14; l += dn / 14; } else { g = (g * 13 + u) / 14; l = (l * 13 + dn) / 14; } if (i >= 14) rsi[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
  const recent = long ? Math.min(k.l[q], k.l[q - 1]) : Math.max(k.h[q], k.h[q - 1]); let ext = recent;
  for (let m = q - 23; m <= q - 2; m++) if (m >= 0) ext = long ? Math.min(ext, k.l[m]) : Math.max(ext, k.h[m]);
  let vav = 0; for (let m = q - 19; m <= q; m++) vav += (k.v[Math.max(0, m)] || 0) / 20;
  let t4ok = false, t4 = null;
  if (k4 && k4.c.length > 25) { const e4 = [k4.c[0]]; for (let i = 1; i < k4.c.length; i++) e4.push(e4[i - 1] + a * (k4.c[i] - e4[i - 1])); const j = e4.length - 1; t4 = e4[j] - e4[j - 3]; t4ok = long ? t4 >= 0 : t4 <= 0; }
  const ch = {
    'nie nóż': long ? recent > ext : recent < ext,
    [`RSI ${rsi[q].toFixed(0)}`]: long ? rsi[q] >= 40 && rsi[q] <= 75 && rsi[q] > rsi[q - 2] : rsi[q] <= 60 && rsi[q] >= 25 && rsi[q] < rsi[q - 2],
    'EMA20': long ? c[q] > ema[q] : c[q] < ema[q],
    [`wolumen ${vav > 0 ? (k.v[q] / vav).toFixed(1) : '?'}×`]: vav > 0 && k.v[q] >= vav,
    'trend 4h': t4ok,
  };
  const sc = Object.values(ch).filter(Boolean).length;
  return { sc, txt: Object.entries(ch).map(([n, v]) => `${n} ${v ? '✓' : '✗'}`).join(', ') };
}
// wykresy na Telegram (konto I): zbierane w trakcie przebiegu, wysyłane po zapisie stanu
const PHOTOS = [];
let CHART_RES = null; // wyniki skanu (świece) dla wykresów konta F
async function queueChart(res, w, status, extra = {}) {
  if (!process.env.TELEGRAM_TOKEN || PHOTOS.length >= 10) return;
  // to samo wejście kilku kont (F i H z tego samego scenariusza) = jeden wykres z dopiskiem obu kont
  if (w.pickId) {
    const same = PHOTOS.find(ph => ph.pickId === w.pickId && ph.o.status === status);
    if (same) { if (!same.accts.includes(w.acctKey)) { same.accts.push(w.acctKey); same.o.sub = same.o.sub.replace(/konto .*$/, `konto ${same.accts.join(' + ')} (to samo wejście)`); } return; }
  }
  try { const k = w.venue ? await VENUES[w.venue].klines(w.sym, '1h', 120) : await res.klines1h(w.sym); if (k) PHOTOS.push({ k, pickId: w.pickId || null, accts: [w.acctKey || 'I'], text: w.story ? w.story(k) : null, o: { base: w.base, side: w.side, status, lvl: w.lvl, stop: w.stop, target: w.target, sub: `model ${((w.p || 0) * 100).toFixed(0)}% · przewaga +${((w.lift || 0) * 100).toFixed(0)} pkt · konto ${w.acct || 'I (trader)'}`, checks: (w.scoreTxt || w.lastTxt || '').replace(/, /g, '  '), venueName: w.venue ? VENUES[w.venue].name : 'BingX', ...extra } }); } catch (e) { }
}
const COPY_CHART = { F: 'F (kopia aplikacji)', H: 'H (kopia + ciągnięcie zysku)', O: 'OKX Europe', K: 'Kraken', X: 'BingX' };
async function copyChart(key, o, status, extra, st) {
  if (!COPY_CHART[key] || !CHART_RES) return;
  const w = { ...o, acct: COPY_CHART[key], acctKey: key, venue: ACCOUNTS[key].venue || null };
  if (STORY_NAME[key] && /^WEJŚCIE/.test(status) && extra && extra.entry) { const bk = await btcK(), now = Date.now(); w.story = k => entryStory(key, o, extra.entry, k, bk, now, st); }
  await queueChart(CHART_RES, w, status, extra);
}
// ---------- opisy na Telegram: plan wejścia i analiza straty (konta X, O, K) ----------
const STORY_NAME = { X: 'konto BingX', O: 'konto OKX Europe', K: 'konto Kraken', W: 'konto Trend (Kraken)', W2: 'konto W2 (Trend 2%, Kraken)', W3: 'konto W3 (Trend, wszystkie coiny BingX)', P: 'konto P (BingX, jak aplikacja)', S: 'konto S (OKX Europe, jak aplikacja)', T: 'konto T (Kraken, jak aplikacja)' };
let BTC_K = null;
async function btcK() { if (BTC_K === null) { try { BTC_K = await X.bingxKlines('BTC-USDT', '1h', 120); } catch (e) { BTC_K = false; } } return BTC_K || null; }
const plNum = (v, d = 1) => v.toFixed(d).replace('.', ',');
const pctTxt = v => (v >= 0 ? '+' : '−') + plNum(Math.abs(v)) + '%';
const fx = v => (+v).toPrecision(5);
const stampPL = t => new Date(t).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const lastClosedAt = (k, t) => { let q = k.t.length - 1; while (q >= 0 && k.t[q] + 36e5 > t) q--; return q; };
// wskaźniki na zamkniętej świecy q: trend (odległość od EMA 50 w ATR), RSI 14, pozycja w zakresie 20 świec, wolumen (3 ostatnie / 20)
function indAt(k, q) {
  if (!k || !k.c || q < 55) return null;
  const c = k.c, a = 2 / 51; let e50 = c[0]; for (let i = 1; i <= q; i++) e50 += a * (c[i] - e50);
  let atr = 0; for (let i = q - 13; i <= q; i++) atr += Math.max(k.h[i] - k.l[i], Math.abs(k.h[i] - c[i - 1]), Math.abs(k.l[i] - c[i - 1])); atr /= 14;
  let g = 0, l = 0; for (let i = q - 13; i <= q; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
  let hi = -Infinity, lo = Infinity, v20 = 0; for (let i = q - 19; i <= q; i++) { hi = Math.max(hi, k.h[i]); lo = Math.min(lo, k.l[i]); v20 += ((k.v && k.v[i]) || 0) / 20; }
  const v3 = k.v ? ((k.v[q] || 0) + (k.v[q - 1] || 0) + (k.v[q - 2] || 0)) / 3 : 0;
  return { trend: atr > 0 ? (c[q] - e50) / atr : 0, rsi: l === 0 ? 100 : 100 - 100 / (1 + g / l), pos: hi > lo ? (c[q] - lo) / (hi - lo) : 0.5, vol: v20 > 0 ? v3 / v20 : 1 };
}
const trendTxt = x => x.trend > 1 ? `trend wzrostowy (cena ${plNum(x.trend)} ATR nad średnią EMA 50)` : x.trend < -1 ? `trend spadkowy (cena ${plNum(-x.trend)} ATR pod średnią EMA 50)` : 'bez wyraźnego trendu (cena przy średniej EMA 50)';
const rsiTxt = r => r >= 70 ? 'przegrzany' : r <= 30 ? 'wyprzedany' : 'neutralny';
const posTxt = p => p >= 0.8 ? 'przy szczycie z ostatnich 20 świec' : p <= 0.2 ? 'przy dołku z ostatnich 20 świec' : `w środku zakresu z 20 świec (${(p * 100).toFixed(0)}% drogi od dołka)`;
function entryStory(key, o, entry, k, bk, now, st) {
  const L = o.side === 'LONG', q = k ? lastClosedAt(k, now) : -1, x = q > 0 ? indAt(k, q) : null;
  const pos = st ? st.positions.find(p => p.pickId === o.pickId && p.sym === o.sym) : null;
  const slP = (o.stop / entry - 1) * 100, tpP = (o.target / entry - 1) * 100, rr = Math.abs(tpP / slP);
  const p = o.p || 0, lift = o.lift || 0, norm = p - lift;
  const qb = bk ? lastClosedAt(bk, now) : -1, btc = qb >= 24 ? (bk.c[qb] / bk.c[qb - 24] - 1) * 100 : null;
  return [
    `${L ? '🟢' : '🔴'} WEJŚCIE · ${o.base} ${o.side} · ${STORY_NAME[key]}`,
    `Dlaczego: model daje ${(p * 100).toFixed(0)}% szansy, że w ciągu ${IV_LABEL[o.iv] || o.iv} cena dojdzie do celu, zanim dotknie stopu. Normalnie ${o.base} robi taki ruch w ${(norm * 100).toFixed(0)}% przypadków, więc przewaga to +${(lift * 100).toFixed(0)} pkt. Przy układzie 2:1 opłaca się już od 33%.`,
    x ? `Wykres 1h teraz: ${trendTxt(x)}, RSI ${x.rsi.toFixed(0)} (${rsiTxt(x.rsi)}), wolumen ${plNum(x.vol)}× średniej, cena ${posTxt(x.pos)}.${btc !== null ? ` BTC w 24 godz.: ${pctTxt(btc)}.` : ''}` : null,
    o.why ? `Wejście: ${o.why}.` : null,
    o.iv === '1h' ? `Filtr podwójnego ${L ? 'szczytu' : 'dołka'}: cel nie leży na poziomie, który 2× zatrzymał cenę ✓` : null,
    `Plan: wejście ${fx(entry)} · stop ${fx(o.stop)} (${pctTxt(slP)}${pos ? `, ok. −${pos.risk.toFixed(0)} $` : ''}) · cel ${fx(o.target)} (${pctTxt(tpP)}${pos ? `, ok. +${(pos.risk * rr).toFixed(0)} $` : ''}).`,
    pos ? `Wielkość pozycji ok. ${(pos.entry * pos.qty).toFixed(0)} $ – tyle, żeby stop kosztował 1% konta (z prowizjami).` : null,
    `Po dojściu do celu bot nie zamyka: stop idzie 1R za ceną i ciągnie zysk. Najpóźniej zamknie ${stampPL(pos ? pos.end : o.end)}.`,
    `Scenariusz przestaje działać, gdy cena dotknie ${fx(o.stop)} – wtedy strata ok. 1% konta i koniec.`,
  ].filter(Boolean).join('\n\n');
}
// analiza straty: co się stało od wejścia do wyjścia (świece 1h) i co mogło zawinić
let LESSON_ST = {};
function smallWinStory(key, c) {
  const held = (c.closedAt - c.openedAt) / 36e5, big = c.net > 0.5 * (c.risk || 10);
  return [`${big ? '✅ ZYSK' : '🟡 MAŁY PLUS'} · ${c.base} ${c.side} · ${STORY_NAME[key]}`,
    `Wejście ${fx(c.entry)} → wyjście ${fx(c.exit)} (${c.reason}) po ${held < 1 ? 'niecałej godzinie' : plNum(held, 0) + ' godz.'} · +${c.net.toFixed(2)} $ (${c.r}R).`].join('\n\n');
}
function lossStory(key, c, k, bk) {
  const L = c.side === 'LONG', unit = c.rDist || Math.abs(c.entry - c.stop) || 1, held = (c.closedAt - c.openedAt) / 36e5;
  let i0 = -1, i1 = -1; if (k) for (let i = 0; i < k.t.length; i++) { if (i0 < 0 && k.t[i] + 36e5 > c.openedAt) i0 = i; if (k.t[i] <= c.closedAt) i1 = i; }
  // ruch w stronę celu liczony od świecy PO świecy wejścia: w świecy wejścia nie wiemy, co było przed, a co po wejściu
  let mfe = 0; if (i0 >= 0) for (let i = i0 + 1; i <= i1; i++) mfe = Math.max(mfe, L ? k.h[i] - c.entry : c.entry - k.l[i]);
  const mR = mfe / unit, xe = i0 > 0 ? indAt(k, i0 - 1) : null;
  const bA = bk ? lastClosedAt(bk, c.openedAt) : -1, bB = bk ? lastClosedAt(bk, c.closedAt + 36e5) : -1, bm = bA >= 0 && bB >= 0 ? (bk.c[bB] / bk.c[bA] - 1) * 100 : null;
  const why = [], isStop = /^stop/.test(c.reason);
  if (mR >= 1) why.push(`Był blisko: cena przeszła już +${plNum(mR)}R w stronę celu (połowa drogi i więcej), a potem zawróciła aż do stopu.`);
  else if (isStop && held <= 2 && mR < 0.3) why.push(`Rynek od razu poszedł przeciw: stop padł po ${held < 1 ? 'niecałej godzinie' : plNum(held, 0) + ' godz.'}, a cena prawie nie ruszyła w stronę celu (najwyżej +${plNum(mR)}R).`);
  if (isStop && i1 >= 0) { const cb = k.c[i1]; if (L ? cb > c.stop : cb < c.stop) why.push(`Stop wybił knot: świeca dotknęła ${fx(c.stop)}, ale zamknęła się z powrotem ${L ? 'nad' : 'pod'} stopem (${fx(cb)}). To był krótki zryw, a nie trwały ruch – taka jest cena ciasnego stopu.`); }
  if (bm !== null && (L ? bm <= -0.8 : bm >= 0.8)) why.push(`Cały rynek poszedł przeciw: BTC ${L ? 'spadł' : 'wzrósł'} w tym czasie o ${plNum(Math.abs(bm))}%, a ${c.base} poszedł za nim.`);
  if (xe) {
    if (L ? xe.trend < -1 : xe.trend > 1) why.push(`Wejście pod prąd trendu: przy wejściu cena była ${plNum(Math.abs(xe.trend))} ATR ${L ? 'pod' : 'nad'} średnią EMA 50. Model liczył na odbicie, a trend wygrał.`);
    if (L ? xe.rsi >= 70 : xe.rsi <= 30) why.push(`Wejście po dużym ruchu: RSI przy wejściu ${xe.rsi.toFixed(0)} (${rsiTxt(xe.rsi)}) – ruch mógł być już na wyczerpaniu.`);
    if (L ? xe.pos >= 0.85 : xe.pos <= 0.15) why.push(`Wejście przy ${L ? 'szczycie' : 'dołku'} zakresu z 20 świec – tam najczęściej czeka ${L ? 'opór' : 'wsparcie'}.`);
  }
  if (i1 >= 20 && k.v) { let a = 0; for (let i = i1 - 20; i < i1; i++) a += (k.v[i] || 0) / 20; if (a > 0 && k.v[i1] > 2 * a) why.push(`W świecy wyjścia wolumen był ${plNum(k.v[i1] / a)}× wyższy niż zwykle – ktoś mocno ${L ? 'sprzedawał' : 'kupował'}.`); }
  if (/czas/.test(c.reason)) why.push(`Czas minął: przez ${plNum(held, 0)} godz. cena nie doszła ani do celu, ani do stopu – ruch był za słaby.`);
  if (bm !== null && Math.abs(bm) < 0.8 && !why.some(w => /BTC/.test(w))) why.push(`BTC w tym czasie prawie stał (${pctTxt(bm)}), więc to był ruch samego ${c.base}, a nie całego rynku.`);
  if (!why.length) why.push('Brak jednej wyraźnej przyczyny – zwykły ruch przeciwny, który mieści się w statystyce.');
  const lose = Math.round((1 - (c.p || 0.4)) * 10);
  return [
    `❌ STRATA · ${c.base} ${c.side} · ${STORY_NAME[key]}`,
    `Wejście ${fx(c.entry)} → wyjście ${fx(c.exit)} (${c.reason}) po ${held < 1 ? 'niecałej godzinie' : plNum(held, 0) + ' godz.'} · ${c.net.toFixed(2)} $ (${c.r}R).`,
    'Co zawiniło:\n' + why.map(w => '• ' + w).join('\n'),
    `Co to znaczy: przy szansie ok. ${((c.p || 0.4) * 100).toFixed(0)}% model przegrywa średnio ${lose} z 10 wejść. Pojedyncza strata to nie błąd, dopóki straty są małe (−1R), a wygrane 2× większe.`,
  ].join('\n\n');
}
// ---------- 17.12.2026 (prośba Pawła): wnioski po stracie albo małym plusie – „co by było, gdyby” na świecach 1h ----------
// Bot sprawdza na tym samym ruchu ceny kilka poprawek (szerszy stop, lepsze wejście, szybkie cięcie, bliższy ciągnięty stop)
// i podaje, która by pomogła i o ile. Sumuje to w st.lessons, żeby było widać, która poprawka pomaga najczęściej.
function simOn(k, i0, end, L, entry, stop, target, gap) {
  const unit = Math.abs(entry - stop); let st = stop, best = entry, hit = false;
  for (let i = i0; i < k.t.length && k.t[i] < end; i++) {
    if (L ? k.l[i] <= st : k.h[i] >= st) return (L ? st - entry : entry - st) / unit;
    best = L ? Math.max(best, k.h[i]) : Math.min(best, k.l[i]);
    if (L ? best >= target : best <= target) { hit = true; const ns = L ? best - gap * unit : best + gap * unit; if (L ? ns > st : ns < st) st = ns; }
  }
  const q = Math.min(k.t.length - 1, k.t.findIndex(t => t >= end) - 1 < 0 ? k.t.length - 1 : k.t.findIndex(t => t >= end) - 1);
  return (L ? k.c[q] - entry : entry - k.c[q]) / unit;
}
function lessons(key, c, k, st) {
  const L = c.side === 'LONG', unit = c.rDist || Math.abs(c.entry - c.stop0 || 0) || Math.abs(c.entry - c.stop); if (!k || !(unit > 0)) return null;
  const sl0 = L ? c.entry - unit : c.entry + unit, risk = c.risk || 10, usd = r => `${r >= 0 ? '+' : '−'}${Math.abs(r * risk).toFixed(2)} $`;
  const i0 = k.t.findIndex(t => t + 36e5 > c.openedAt); if (i0 < 1) return null;
  const end = Math.min(c.end || c.closedAt, Date.now()), rNow = c.net / risk, out = [], tally = [];
  const add = (id, txt, r) => { const gain = r - rNow; out.push({ id, txt, r, gain }); };
  // 1) szerszy stop 1,5× (cel bez zmian)
  const w = simOn(k, i0 + 1, end, L, c.entry, L ? c.entry - 1.5 * unit : c.entry + 1.5 * unit, c.target, 1); // pozycja liczona tak, żeby stop dalej kosztował 1R
  add('stop15', 'stop 1,5× szerszy', w);
  // 2) lepsze wejście: zlecenie 0,3R lepiej w ciągu 6 godzin, ten sam stop i cel
  const be = L ? c.entry - 0.3 * unit : c.entry + 0.3 * unit; let fi = -1;
  for (let i = i0 + 1; i < Math.min(k.t.length, i0 + 7); i++) if (L ? k.l[i] <= be : k.h[i] >= be) { fi = i; break; }
  if (fi > 0) add('entry', `wejście 0,3R lepiej (${fx(be)})`, simOn(k, fi + 1, end, L, be, sl0, c.target, 1));
  else out.push({ id: 'entry', txt: `wejście 0,3R lepiej (${fx(be)}) – cena tam nie wróciła, transakcji by nie było`, r: 0, gain: -rNow });
  // 3) szybkie cięcie: brak postępu +0,3R w pierwszej 1/3 czasu → zamknięcie po cenie
  const dur = Math.max(1, Math.round(((c.end || c.closedAt) - c.openedAt) / 36e5 / 3)); let mfe = 0, cut = null;
  for (let i = i0 + 1; i < Math.min(k.t.length, i0 + 1 + dur); i++) { mfe = Math.max(mfe, (L ? k.h[i] - c.entry : c.entry - k.l[i]) / unit); if (L ? k.l[i] <= sl0 : k.h[i] >= sl0) { cut = -1; break; } if (i === i0 + dur) cut = mfe < 0.3 ? (L ? k.c[i] - c.entry : c.entry - k.c[i]) / unit : null; }
  if (cut !== null && cut > -1) add('cut', `szybkie cięcie po ${dur} godz. bez postępu`, cut);
  // 4) bliższy ciągnięty stop (0,5R) – głównie dla małych plusów po dojściu do celu
  if (c.best && (L ? c.best >= c.target : c.best <= c.target)) add('trail05', 'ciągnięty stop 0,5R zamiast 1R', simOn(k, i0 + 1, end, L, c.entry, sl0, c.target, 0.5));
  // wskaźniki przy wejściu – zasady, które by odsiały wejście
  const x = indAt(k, i0 - 1), rules = [];
  if (x) {
    if (L ? x.trend < -1 : x.trend > 1) rules.push(`nie grać ${c.side} pod prąd średniej EMA 50 (cena była ${plNum(Math.abs(x.trend))} ATR ${L ? 'pod' : 'nad'} nią)`);
    if (L ? x.pos >= 0.75 : x.pos <= 0.25) rules.push(`nie wchodzić przy ${L ? 'szczycie' : 'dołku'} zakresu 20 świec (cena była na ${(x.pos * 100).toFixed(0)}%)`);
    if (L ? x.rsi >= 70 : x.rsi <= 30) rules.push(`nie wchodzić po dużym ruchu (RSI ${x.rsi.toFixed(0)})`);
  }
  // podsumowanie w st.lessons (do przeglądu 28.12)
  st.lessons = st.lessons || {}; const L2 = st.lessons;
  for (const o of out) { const t = (L2[o.id] = L2[o.id] || { n: 0, better: 0, gainR: 0 }); t.n++; if (o.gain > 0.05) t.better++; t.gainR = +(t.gainR + o.gain).toFixed(2); }
  const won = c.net > 0; for (const r of rules) { const id = (won ? 'rulewin:' : 'rule:') + r.split(' (')[0]; L2[id] = (L2[id] || 0) + 1; }
  const best = out.filter(o => o.gain > 0.05).sort((a, b) => b.gain - a.gain)[0];
  const lines = out.map(o => `• ${o.txt}: ${usd(o.r)} (${o.gain > 0.05 ? `lepiej o ${Math.abs(o.gain * risk).toFixed(2)} $` : o.gain < -0.05 ? `gorzej o ${Math.abs(o.gain * risk).toFixed(2)} $` : 'bez różnicy'})`);
  const stat = best && L2[best.id] ? `Ta poprawka pomogła w ${L2[best.id].better} z ${L2[best.id].n} sprawdzonych pozycji tego konta (łącznie ${L2[best.id].gainR >= 0 ? '+' : ''}${L2[best.id].gainR}R).` : null;
  return [
    `🧠 Wnioski bota (sprawdzone na tym samym ruchu ceny, świece 1h):\n${lines.join('\n')}`,
    best ? `Najlepiej zadziałałoby: ${best.txt} – ${usd(best.r)} zamiast ${usd(rNow)}.` : won ? 'Żadna z poprawek nie dałaby tu więcej – pozycja rozegrana dobrze.' : 'Żadna z poprawek nie dałaby tu wyraźnie lepszego wyniku – to zwykły ruch przeciwny, mieszczący się w statystyce.',
    rules.length ? (won ? `Uwaga: to wejście łamało zasadę: ${rules.join('; ')} – a mimo to wyszło na plus – to argument, żeby tej zasady nie wprowadzać na ślepo.` : `Zasada, która odsiałaby to wejście: ${rules.join('; ')}.`) : null,
    stat, 'Jedna transakcja to nie dowód – poprawka wchodzi do bota dopiero, gdy pomaga w większości przypadków i potwierdzi ją roczny test.',
  ].filter(Boolean).join('\n\n');
}
async function lossChart(key, c, res) {
  if (!process.env.TELEGRAM_TOKEN || PHOTOS.length >= 10 || !STORY_NAME[key]) return;
  try {
    const hrs = Math.min(500, Math.ceil((Date.now() - c.openedAt) / 36e5) + 80), v = ACCOUNTS[key].venue, k = v ? await VENUES[v].klines(c.sym, '1h', Math.max(120, hrs)) : await res.klines1h(c.sym), bk = await btcK();
    if (!k) return;
    const les = (() => { try { return lessons(key, c, k, LESSON_ST); } catch (e) { return null; } })();
    PHOTOS.push({ k, pickId: null, accts: [key], text: (c.net < 0 ? lossStory(key, c, k, bk) : smallWinStory(key, c)) + (les ? '\n\n' + les : ''), o: { base: c.base, side: c.side, status: c.net < 0 ? `STRATA – ${c.reason}` : c.net > 0.5 * (c.risk || 10) ? `ZYSK – ${c.reason}` : `MAŁY PLUS – ${c.reason}`, stop: c.stop, target: c.target, entry: c.entry, exit: c.exit, exitLabel: /^stop/.test(c.reason) ? 'stop' : 'wyjście', post: true, openedAt: c.openedAt, closedAt: c.closedAt,
      sub: `${STORY_NAME[key]} · ${c.net.toFixed(2)} $ (${c.r}R)`, venueName: v ? VENUES[v].name : 'BingX', checks: `wejście ${stampPL(c.openedAt)} · wyjście ${stampPL(c.closedAt)}` } });
  } catch (e) { }
}
const closedIdx = (k, now) => { let q = k.t.length - 1; while (q >= 0 && k.t[q] + 36e5 > now) q--; return q; };
// 0. obserwowane scenariusze: wybicie (zlecenie stop wykonane na 5m), stop przed wybiciem, uzbrajanie na kolejną godzinę
async function traderWatch(key, st, res, barsFor, byBase, now) {
  st.watch = st.watch || [];
  for (const w of [...st.watch]) {
    const L = w.side === 'LONG'; let done = null;
    const bars = (await barsFor(w.sym)) || [];
    for (const b of bars) {
      if (b.t + b.dur <= (w.checked || w.sigT) || b.t + b.dur > now) continue;
      // świeca, w której uzbrojono zlecenie, liczy się, jeśli w chwili uzbrojenia cena była jeszcze przed poziomem wybicia
      const armed = w.armedAt && b.t < w.armedUntil && (b.t >= w.armedAt || (b.t + b.dur > w.armedAt && w.armPrice && (L ? w.armPrice < w.lvl : w.armPrice > w.lvl)));
      if (armed && (L ? b.h >= w.lvl : b.l <= w.lvl)) {
        const fp = b.t >= w.armedAt ? (L ? Math.max(w.lvl, b.o) : Math.min(w.lvl, b.o)) : w.lvl;
        done = rrAt(w, fp) >= TR.minRR ? { fill: fp, t: Math.max(b.t, w.armedAt) + 1 } : { cancel: `cena przeskoczyła za daleko za poziom wybicia (zostało tylko ${rrAt(w, fp).toFixed(1)}R do celu)` }; break; }
      if (L ? b.l <= w.stop : b.h >= w.stop) { done = { cancel: 'cena dotknęła stopu przed wybiciem' }; break; }
      w.checked = b.t + b.dur;
    }
    if (done && done.fill) {
      const r = copyOpen(st, { ...w, mode: 'trader', label: 'trader + ciągnięcie zysku', fillType: 'wybicie', why: `wybicie ${w.lvl.toPrecision(5)} ✓, ${w.scoreTxt}`, limit: w.lvl }, done.fill, done.t, byBase, key);
      if (typeof r !== 'string') await queueChart(res, w, 'WEJŚCIE – wybicie potwierdzone', { entry: done.fill });
      if (typeof r === 'string') st.log.unshift(`${stamp(now)} pominięto ${w.base} ${w.side} (trader): ${r}`);
      st.watch = st.watch.filter(x => x !== w); continue;
    }
    if (done && done.cancel) { st.log.unshift(`${stamp(now)} pominięto ${w.base} ${w.side} (trader): ${done.cancel}`); st.watch = st.watch.filter(x => x !== w); continue; }
    if (now >= w.expires) { st.log.unshift(`${stamp(now)} pominięto ${w.base} ${w.side} (trader): brak potwierdzenia w 3 godz.${w.lastTxt ? ' (ostatnio: ' + w.lastTxt + ')' : ''}`); st.watch = st.watch.filter(x => x !== w); continue; }
    // uzbrojenie na następną godzinę wg ostatniej zamkniętej świecy
    let k = null, k4 = null; try { k = await res.klines1h(w.sym); k4 = res.klines4h ? await res.klines4h(w.sym) : null; } catch (e) { }
    if (!k) continue;
    const q = closedIdx(k, now); if (q < 25) continue;
    const s = traderScore(k, k4, q, L); w.lastTxt = `${s.sc}/5: ${s.txt}`;
    if (s.sc >= TR.minScore) {
      const live = byBase.get(E.cleanBase(w.base));
      // wybicie już nastąpiło (cena za poziomem w chwili oceny) → wejście od razu po cenie rynkowej, o ile zostaje ≥ 1,2R do celu
      if (live && live.price > 0 && (L ? live.price >= w.lvl : live.price <= w.lvl)) {
        const fp = fill(live.price, w.side, true); w.scoreTxt = `${s.sc}/5: ${s.txt}`;
        if (rrAt(w, fp) >= TR.minRR) { const r = copyOpen(st, { ...w, mode: 'trader', label: 'trader + ciągnięcie zysku', fillType: 'wybicie', why: `wybicie ${w.lvl.toPrecision(5)} ✓ (już nastąpiło), ${w.scoreTxt}`, limit: w.lvl }, fp, now, byBase, key);
          if (typeof r === 'string') st.log.unshift(`${stamp(now)} pominięto ${w.base} ${w.side} (trader): ${r}`);
          else await queueChart(res, w, 'WEJŚCIE – wybicie już nastąpiło', { entry: fp }); }
        else st.log.unshift(`${stamp(now)} pominięto ${w.base} ${w.side} (trader): cena już za daleko za poziomem wybicia (zostało tylko ${rrAt(w, fp).toFixed(1)}R do celu)`);
        st.watch = st.watch.filter(x => x !== w); continue;
      }
      const was = !!(w.armedUntil && w.armedUntil > now - 6e4); w.armedAt = now; w.armedUntil = Math.min(w.expires, now + 36e5); w.scoreTxt = `${s.sc}/5: ${s.txt}`; w.armPrice = live ? live.price : null;
      if (!was) { st.log.unshift(`${stamp(now)} czeka na wybicie ${w.base} ${w.side} ${L ? 'powyżej' : 'poniżej'} ${w.lvl.toPrecision(5)} (${w.scoreTxt})`); await queueChart(res, w, 'czeka na wybicie'); } }
    else { w.armedAt = null; w.armedUntil = null; }
  }
}
// 0c. konto I (wejście od razu): w ciągu 3 godz. wybicie szczytu/dołka 2 świec przy ≥ 2/5 punktów = pozycja zostaje,
// brak potwierdzenia = stop na cenę wejścia
async function traderConfirm(key, st, res, barsFor, now) {
  for (const p of st.positions) {
    if (!p.confirm) continue;
    const L = p.side === 'LONG', c = p.confirm; let ok = null;
    const bars = (await barsFor(p.sym)) || [];
    let k = null, k4 = null; try { k = await res.klines1h(p.sym); k4 = res.klines4h ? await res.klines4h(p.sym) : null; } catch (e) { }
    for (const b of bars) {
      if (b.t < c.sigT || b.t + b.dur > Math.min(now, c.until) || b.t + b.dur <= (c.checked || 0)) continue;
      c.checked = b.t + b.dur;
      if (!(L ? b.h >= c.lvl : b.l <= c.lvl) || !k) continue;
      let q = k.t.length - 1; while (q >= 0 && k.t[q] + 36e5 > b.t) q--;
      if (q < 25) continue;
      const s = traderScore(k, k4, q, L);
      if (s.sc >= TR.minScore) { ok = `${s.sc}/5: ${s.txt}`; break; }
      c.lastTxt = `${s.sc}/5: ${s.txt}`;
    }
    if (ok) { delete p.confirm; p.confirmed = true; st.log.unshift(`${stamp(now)} potwierdzone ${p.base} ${p.side} (trader): wybicie ${c.lvl.toPrecision(5)} ✓, ${ok} – pozycja zostaje`); continue; }
    if (now >= c.until) {
      delete p.confirm;
      const ns = L ? Math.max(p.stop, p.entry) : Math.min(p.stop, p.entry);
      if (ns !== p.stop) { p.stop = ns; p.risk = openRisk(p); }
      st.log.unshift(`${stamp(now)} brak potwierdzenia ${p.base} ${p.side} (trader) w 3 godz.${c.lastTxt ? ' (ostatnio: ' + c.lastTxt + ')' : ''} – stop przesunięty na wejście ${p.entry.toPrecision(5)}`);
    }
  }
}
// 3. nowe scenariusze do obserwacji
async function traderEntries(key, st, res, byBase, now, skip) {
  st.watch = st.watch || []; st.seen = st.seen || {};
  for (const [kk, until] of Object.entries(st.seen)) if (until <= now) delete st.seen[kk];
  let added = 0;
  for (const x of traderCandidates(res, now)) {
    const cb = E.cleanBase(x.co.base), live = byBase.get(cb), L = x.d.dir === 'LONG', key2 = cb + x.d.dir;
    if (st.seen[key2]) continue;
    st.seen[key2] = now + TR.H;
    if (!live || !(live.price > 0)) { skip('brak coina na BingX'); continue; }
    if (st.positions.some(p => E.cleanBase(p.base) === cb) || st.watch.some(w => E.cleanBase(w.base) === cb)) { skip('już ma pozycję lub obserwuje ten coin'); continue; }
    if (st.positions.length >= ACCOUNTS[key].maxOpen) { skip('maks. liczba pozycji'); continue; }
    let k = null; try { k = await res.klines1h(live.sym); } catch (e) { }
    if (!k) { skip('brak świec'); continue; }
    const q = closedIdx(k, now); if (q < 25) { skip('za mało świec'); continue; }
    const kx = live.price / x.a.price; // poziomy scenariusza w procentach, przeniesione na cenę BingX
    const w = { base: x.co.base, sym: live.sym, side: x.d.dir, iv: '1h', sigT: now, expires: now + TR.watchMs, end: now + TR.H,
      lvl: L ? Math.max(k.h[q], k.h[q - 1]) : Math.min(k.l[q], k.l[q - 1]), stop: x.d.stop * kx, target: x.d.target * kx, p: x.d.p, lift: x.lift, src: x.co.ex };
    if (L ? !(w.stop < live.price && w.lvl < w.target) : !(w.stop > live.price && w.lvl > w.target)) { skip('poziomy poza zakresem'); continue; }
    // wejście na poziomie wybicia musi dawać sensowny układ (≥ 1,2 : 1), inaczej szkoda obserwować
    if (!ACCOUNTS[key].early && rrAt(w, w.lvl) < TR.minRR) { skip('poziom wybicia za blisko celu'); st.log.unshift(`${stamp(now)} pominięto ${w.base} ${w.side} (trader): poziom wybicia ${w.lvl.toPrecision(5)} za blisko celu – zysk : ryzyko tylko ${rrAt(w, w.lvl).toFixed(1)} : 1`); continue; }
    if (ACCOUNTS[key].early) {
      const fp = fill(live.price, w.side, true);
      const r = copyOpen(st, { ...w, mode: 'trader', label: 'trader: wejście od razu', fillType: 'od razu', why: `model ${(x.d.p * 100).toFixed(0)}%, przewaga +${(x.lift * 100).toFixed(0)} pkt · potwierdzenie (wybicie ${w.lvl.toPrecision(5)} i ≥ 2/5) w ciągu 3 godz., inaczej stop na wejście`, limit: live.price }, fp, now, byBase, key);
      if (typeof r === 'string') { skip(r); st.log.unshift(`${stamp(now)} pominięto ${w.base} ${w.side} (trader): ${r}`); continue; }
      r.confirm = { lvl: w.lvl, sigT: now, until: now + TR.watchMs };
      added++; await queueChart(res, { ...w, acct: 'I (trader)', acctKey: 'I' }, 'WEJŚCIE od razu – czeka na potwierdzenie 3 godz.', { entry: fp }); continue;
    }
    st.watch.push(w); added++;
    st.log.unshift(`${stamp(now)} obserwuje ${w.base} ${w.side} (model ${(x.d.p * 100).toFixed(0)}%, przewaga +${(x.lift * 100).toFixed(0)} pkt) – czeka na potwierdzenie do 3 godz.`);
  }
  // od razu ocena i uzbrojenie świeżo dodanych (pierwsza godzina obserwacji)
  return added;
}

// ---------- 17.12.2026: konto W – podążanie za trendem (wybicie kanału Donchiana na świecach dziennych) ----------
// Raz dziennie (pierwszy skan po zamknięciu dnia UTC): 1) wyjścia – zamknięcie dnia przebiło kanał 10 dni,
// 2) nowe sygnały – zamknięcie dnia wybiło kanał 20 dni; wejście w tym samym skanie po cenie giełdy konta (Kraken).
const D1 = 864e5;
function donchSignal(k, i, entryN, exitN) {
  const hiN = (n, j = i) => Math.max(...k.h.slice(j - n, j)), loN = (n, j = i) => Math.min(...k.l.slice(j - n, j));
  let a = null; for (let j = 1; j <= i; j++) { const tr = Math.max(k.h[j] - k.l[j], Math.abs(k.h[j] - k.c[j - 1]), Math.abs(k.l[j] - k.c[j - 1])); a = a === null ? tr : (a * 19 + tr) / 20; }
  return { up: k.c[i] > hiN(entryN), dn: k.c[i] < loN(entryN), exitL: k.c[i] < loN(exitN), exitS: k.c[i] > hiN(exitN), atr: a, hi: hiN(entryN), lo: loN(entryN), c: k.c[i] };
}
// 17.12.2026 (H1, decyzja Pawła): dwie części po 0,5% ryzyka, na jednym coinie maks. jedna pozycja z każdej części.
//   A1 – każde wybicie 20 dni (LONG i SHORT), wyjście gdy zamknięcie dnia przebije kanał 10 dni.
//   A5 – tylko zgodnie z BTC (LONG gdy BTC nad SMA100, SHORT pod) i gdy rynek się rusza (wydajność ruchu BTC z 40 dni ≥ 0,15);
//        stop ciągnięty 3 ATR za najlepszym zamknięciem, przesuwany raz dziennie.
const DONCH_PARTS = { A1: { name: 'A1', exitN: 10, risk: 0.005 }, A5: { name: 'A5+C6', trailATR: 3, regime: true, chop: 0.15, risk: 0.005 } };
async function donchDaily(key, st, res, byBase, now) {
  const cfg = ACCOUNTS[key].donch, day = Math.floor(now / D1) * D1; // początek bieżącego dnia UTC = koniec ostatniej pełnej świecy
  if (st.donchDay === day) return; st.donchDay = day; st.donchSig = [];
  // nastrój rynku z BTC: nad/pod SMA100 i wydajność ruchu z 40 dni
  let btcUp = null, btcEr = null;
  try { const b = await X.binanceKlines('BTCUSDT', '1d', 160); let i = b.t.length - 1; while (i >= 0 && b.t[i] + D1 > now) i--;
    if (i >= 100) { const sma = b.c.slice(i - 99, i + 1).reduce((q, x) => q + x, 0) / 100; btcUp = b.c[i] > sma; let sm = 0; for (let j = i - 39; j <= i; j++) sm += Math.abs(b.c[j] - b.c[j - 1]); btcEr = sm ? Math.abs(b.c[i] - b.c[i - 40]) / sm : 0; } } catch (e) { }
  st.donchMkt = { btcUp, btcEr: btcEr === null ? null : +btcEr.toFixed(3) };
  const bx = cfg.univ === 'bingx', dK = sym => bx ? X.bingxKlines(sym, '1d', 120) : X.binanceKlines(sym, '1d', 120);
  const tk = (await (bx ? X.bingxTickers() : X.binanceTickers())).filter(t => t.qv >= 3e6 && !X.isJunk?.(t.base)).sort((a, b) => b.qv - a.qv).slice(0, cfg.n);
  const want = new Set([...tk.map(t => t.sym), ...st.positions.map(p => p.donchSym).filter(Boolean)]);
  for (const sym of want) {
    let k; try { k = await dK(sym); } catch (e) { continue; }
    if (!k || !k.t) continue;
    let i = k.t.length - 1; while (i >= 0 && k.t[i] + D1 > now) i--; // tylko zamknięte świece
    if (i < Math.max(cfg.entryN, 30) + 1 || k.t[i] + D1 !== day) continue;
    const s = donchSignal(k, i, cfg.entryN, DONCH_PARTS.A1.exitN), base = sym.replace(/-?USDT$/, '');
    for (const p of st.positions.filter(p => p.donchSym === sym)) {
      const L = p.side === 'LONG', sc = (live => live && live.price > 0 ? live.price / s.c : 1)(byBase.get(E.cleanBase(p.base)));
      p.bestC = L ? Math.max(p.bestC ?? p.entry, s.c * sc) : Math.min(p.bestC ?? p.entry, s.c * sc); p.best = p.bestC;
      if ((p.donchPart || 'A1') === 'A5') { // stop ciągnięty 3 ATR za zamknięciem dnia (tylko w stronę zysku)
        const ns = L ? s.c * sc - DONCH_PARTS.A5.trailATR * s.atr * sc : s.c * sc + DONCH_PARTS.A5.trailATR * s.atr * sc;
        if (L ? ns > p.stop : ns < p.stop) { p.stop = ns; p.trailMoved = true; }
        continue;
      }
      if (L ? !s.exitL : !s.exitS) continue;
      const live = byBase.get(E.cleanBase(p.base)); const px = live ? live.price : s.c;
      const exit = fill(px, p.side, false), fees = (p.entry + exit) * p.qty * BASE.feePct, net = pnl(p, exit) - fees, how = `wyjście z trendu (kanał ${DONCH_PARTS.A1.exitN} dni)`;
      st.balance += net; p.closedAt = now;
      st.closed.unshift({ ...p, exit, closedAt: now, reason: how, net: +net.toFixed(4), fees: +fees.toFixed(4), r: +(net / p.risk).toFixed(2), method: BASE.method });
      st.log.unshift(`${stamp(now)} zamknięto ${p.base} ${p.side} (${how}) ${net >= 0 ? '+' : ''}${net.toFixed(2)} USDT${closeStory(p, exit, how, net)}`);
      st.positions = st.positions.filter(x => x !== p);
      LESSON_ST = st; await lossChart(key, st.closed[0], res);
    }
    const t = tk.find(x => x.sym === sym);
    if (!(t && k.v && k.v[i] * k.c[i] >= 2e6 && (s.up || s.dn) && s.atr > 0)) continue;
    const side = s.up ? 'LONG' : 'SHORT', g = { base, sym, side, atr: s.atr, close: s.c, strength: Math.abs(s.c - (s.up ? s.hi : s.lo)) / s.atr, lvl: s.up ? s.hi : s.lo };
    st.donchSig.push({ ...g, part: 'A1' });
    const okBtc = btcUp === null || (side === 'LONG' ? btcUp : !btcUp), okChop = btcEr === null || btcEr >= DONCH_PARTS.A5.chop;
    if (okBtc && okChop) st.donchSig.push({ ...g, part: 'A5' });
  }
  st.donchSig = st.donchSig.filter(g => byBase.has(E.cleanBase(g.base))); // tylko coiny dostępne na giełdzie konta
  st.donchSig.sort((a, b) => b.strength - a.strength || (a.part === 'A5' ? -1 : 1));
  const n1 = st.donchSig.filter(x => x.part === 'A1'), n5 = st.donchSig.filter(x => x.part === 'A5');
  st.log.unshift(`${stamp(now)} trend: przegląd dnia – ${n1.length} wybić kanału ${cfg.entryN} dni${n1.length ? ': ' + n1.slice(0, 8).map(x => `${x.base} ${x.side}`).join(', ') : ''}; część A5+C6: ${n5.length} (BTC ${btcUp === null ? '?' : btcUp ? 'nad' : 'pod'} SMA100, rynek ${btcEr === null ? '?' : btcEr >= DONCH_PARTS.A5.chop ? 'w ruchu' : 'boczny – A5+C6 czeka'})`);
}
function donchEntries(key, st, byBase, now, skip, riskPct, maxOpen) {
  const cfg = ACCOUNTS[key].donch; let opened = 0; const sig = st.donchSig || []; st.donchSig = [];
  // 18.12.2026 (decyzja Pawła, test 1000 → 3775 $ zamiast 2949 $, maks. spadek 22% zamiast 18%): gdy A5+C6 nie wchodzi na ten coin, część A1 gra za pełne 1%
  const a5set = new Set(sig.filter(x => x.part === 'A5').map(x => x.base));
  for (const g of sig) {
    const P = DONCH_PARTS[g.part];
    if (st.positions.length >= maxOpen) { skip('maks. liczba pozycji'); continue; }
    if (st.positions.some(p => E.cleanBase(p.base) === E.cleanBase(g.base) && (p.donchPart || (p.donch ? 'A1' : 'scen')) === g.part)) { skip('już otwarta pozycja tej części na coinie'); continue; }
    const live = byBase.get(E.cleanBase(g.base)); if (!live || !(live.price > 0)) { skip('brak coina na ' + (ACCOUNTS[key].venue ? VENUES[ACCOUNTS[key].venue].name : 'BingX')); continue; }
    // cena na giełdzie nie może już uciec daleko od wybicia (maks. 0,5 ATR od zamknięcia dnia)
    if (Math.abs(live.price - g.close) > 0.5 * g.atr) { skip('cena uciekła od wybicia'); continue; }
    const L = g.side === 'LONG', entry = fill(live.price, g.side, true), unit = cfg.stopATR * g.atr * (live.price / g.close), stp = unit / entry;
    if (!(stp > 0) || stp > 0.5) { skip('zbyt szeroki stop'); continue; }
    const eqNow = st.balance + unrealized(st, byBase), rp = (g.part === 'A1' && !a5set.has(g.base) ? 0.01 : (P.risk || riskPct)) * (ACCOUNTS[key].trendRiskX || 1);
    let qty = (eqNow * rp) / (unit + costPerUnit(entry));
    const riskRoom = eqNow * (ACCOUNTS[key].maxOpenRisk || BASE.maxOpenRisk) - st.positions.reduce((a, p) => a + openRisk(p), 0);
    if (riskRoom <= eqNow * rp * 0.3) { skip('limit łącznego ryzyka'); continue; }
    qty = Math.min(qty, riskRoom / (unit + costPerUnit(entry)));
    const room = eqNow * BASE.maxLeverage - st.positions.reduce((a, p) => a + p.entry * p.qty, 0);
    if (room <= eqNow * 0.05) { skip('limit dźwigni'); break; }
    if (qty * entry > room) qty = room / entry;
    const pos = { id: `${now}-${live.sym}-${g.part}`, base: g.base, sym: live.sym, donchSym: g.sym, donch: P.exitN || 0, donchPart: g.part, side: g.side, iv: 'trend', mode: 'donch', openedAt: now, end: now + 365 * D1,
      entry, qty, target: L ? entry * 1e6 : entry * 1e-6, stop: L ? entry - unit : entry + unit, stop0: L ? entry - unit : entry + unit, rDist: unit, best: entry, bestC: entry, checkedTo: now, method: BASE.method, lvl: g.lvl, close: g.close, atrD: g.atr };
    pos.risk = openRisk(pos); pos.riskPct = rp;
    if (!(pos.qty > 0) || !isFinite(pos.qty)) continue;
    st.positions.push(pos); opened++;
    const exitTxt = g.part === 'A5' ? `stop idzie ${P.trailATR} ATR za ceną (część A5+C6, ryzyko ${plNum(rp * 100)}%)` : `wyjście gdy zamknięcie dnia przebije ${L ? 'dołek' : 'szczyt'} z ${P.exitN} dni (część A1, ryzyko ${plNum(rp * 100)}%)`;
    st.log.unshift(`${stamp(now)} otwarto ${g.base} ${g.side} (trend dzienny, wybicie ${L ? 'szczytu' : 'dołka'} z ${cfg.entryN} dni ${(+g.lvl.toPrecision(5))}) po ${entry.toPrecision(5)} – stop ${(+pos.stop.toPrecision(5))} (2 ATR), ${exitTxt}`);
  }
  return opened;
}
// 18.12.2026 (prośba Pawła): wejścia konta Trend na Telegram tak dokładnie jak u innych kont – wykres dzienny + opis planu
async function trendAnnounce(key, st, now) {
  if (!process.env.TELEGRAM_TOKEN) return;
  for (const p of st.positions.filter(x => x.mode === 'donch' && !x.tgSent)) {
    if (PHOTOS.length >= 10) break;
    p.tgSent = true;
    try {
      const k = ACCOUNTS[key].donch?.univ === 'bingx' ? await X.bingxKlines(p.donchSym, '1d', 60) : await X.binanceKlines(p.donchSym, '1d', 60); if (!k || !k.t) continue;
      let i = k.t.length - 1; while (i >= 0 && k.t[i] + D1 > now) i--;
      const L = p.side === 'LONG', A5 = p.donchPart === 'A5', slP = (p.stop0 / p.entry - 1) * 100;
      const lo10 = i >= 10 ? Math.min(...k.l.slice(i - 9, i + 1)) : null, hi10 = i >= 10 ? Math.max(...k.h.slice(i - 9, i + 1)) : null;
      const mkt = st.donchMkt || {}, btcTxt = mkt.btcUp === null || mkt.btcUp === undefined ? '' : `BTC jest ${mkt.btcUp ? 'nad' : 'pod'} średnią 100 dni, rynek ${mkt.btcEr >= DONCH_PARTS.A5.chop ? 'w ruchu' : 'boczny'}`;
      const lvl = p.lvl || (i >= 21 ? (L ? Math.max(...k.h.slice(i - 21, i - 1)) : Math.min(...k.l.slice(i - 21, i - 1))) : null);
      const text = [
        `${L ? '🟢' : '🔴'} WEJŚCIE · ${p.base} ${p.side} · ${STORY_NAME[key]} · ${A5 ? 'część A5+C6' : 'część A1'}`,
        `Dlaczego: zamknięcie dnia wybiło ${L ? 'najwyższy szczyt' : 'najniższy dołek'} z 20 dni${lvl ? ` (${fx(lvl)})` : ''}. Takie wybicie często zaczyna dłuższy ruch w tę stronę.`,
        A5 ? `Część A5+C6 wchodzi, bo kierunek zgadza się z BTC i rynek się rusza${btcTxt ? ` (${btcTxt})` : ''}.` : `Część A1 gra każde wybicie, bez potwierdzenia BTC${btcTxt ? ` (teraz ${btcTxt})` : ''}.${(p.riskPct || 0.005) >= 0.01 * (ACCOUNTS[key].trendRiskX || 1) ? ` A5+C6 tu nie wchodzi, więc A1 gra za pełne ${plNum((p.riskPct || 0.01) * 100)}% konta.` : ''}`,
        `Plan: wejście ${fx(p.entry)} · stop ${fx(p.stop0)} (${pctTxt(slP)}, ok. −${p.risk.toFixed(0)} $ = ${plNum((p.riskPct || 0.005) * 100)}% konta) · bez stałego celu.`,
        A5 ? `Wyjście: stop przesuwa się raz dziennie na 3 ATR za najlepszym zamknięciem – tylko w stronę zysku.`
           : `Wyjście: gdy zamknięcie dnia przebije ${L ? 'dołek' : 'szczyt'} z 10 dni (teraz ${fx(L ? lo10 : hi10)}).`,
        `Wielkość pozycji ok. ${(p.entry * p.qty).toFixed(0)} $. Stop jest daleko (2 średnie dzienne ruchy), więc pozycja jest mniejsza – strata na stopie to nadal ok. ${p.risk.toFixed(0)} $.`,
        `Czego się spodziewać: na plus kończy się ok. 35–40% takich wejść, ale wygrane bywają kilka razy większe niż strata i trwają nawet tygodniami. Bez limitu czasu.`,
      ].join('\n\n');
      PHOTOS.push({ k, pickId: null, accts: [key], text, o: { base: p.base, side: p.side, status: 'WEJŚCIE – trend dzienny', lvl, stop: p.stop0, entry: p.entry, sub: `wybicie kanału 20 dni · ${A5 ? 'część A5+C6' : 'część A1'} · konto ${key} (Trend)`, checks: A5 ? 'stop idzie 3 ATR za ceną · bez celu' : 'wyjście po kanale 10 dni · bez celu', venueName: ACCOUNTS[key].donch?.univ === 'bingx' ? 'BingX' : 'Binance (wejście po cenie Kraken)', tfLabel: 'świece dzienne (2 mies.)' } });
    } catch (e) { }
  }
}
async function runAccount(key, st, res, byBase, barsFor, now) {
  const riskPct = ACCOUNTS[key].riskPct || BASE.riskPct, maxOpen = ACCOUNTS[key].maxOpen || BASE.maxOpen;
  // 0. dzień (czas polski) – baza dnia = equity PRZED rozliczeniem tego skanu
  const today = dayKey(now);
  if (!st.day || st.day.date !== today) st.day = { date: today, startEquity: +(st.balance + unrealized(st, byBase)).toFixed(4), halted: false };
  if (st.day.startEquity === undefined) st.day.startEquity = st.day.startBalance || st.balance; // stary format
  // 0b. konto F: wykonanie / wygaśnięcie zleceń z limitem (przed rozliczeniem – nowa pozycja rozlicza się od świecy wejścia)
  if (ACCOUNTS[key].copy) { CHART_RES = res; await copyFills(key, st, barsFor, byBase, now); }
  if (ACCOUNTS[key].pull) { try { await shadowResolve(st, barsFor, now); } catch (e) { console.log('pomiar limitów: błąd', e.message); } }
  if (ACCOUNTS[key].copy) { try { await varCollect(key, st, histFor(key, res), byBase, barsFor, now); await varResolve(st, barsFor, now); st.varStats = varStats(st); } catch (e) { console.log('warianty w cieniu: błąd', e.message); } }
  if (ACCOUNTS[key].donch) { try { await donchDaily(key, st, res, byBase, now); } catch (e) { console.log('trend: błąd', e.message); } }
  if (ACCOUNTS[key].trader && ACCOUNTS[key].early) await traderConfirm(key, st, res, barsFor, now);
  else if (ACCOUNTS[key].trader) await traderWatch(key, st, res, barsFor, byBase, now);
  // 1. rozliczanie
  for (const p of [...st.positions]) {
    const bars = await barsFor(p.sym);
    let { done, needLive } = settle(p, bars || [], now);
    const live = byBase.get(E.cleanBase(p.base));
    if (needLive && live) done = [live.price, 'czas minął (brak danych świec)', now, { noData: true }];
    // 16.12.2026 (prośba Pawła): na koniec czasu bot liczy na nowo szansę dla tej pozycji (model na świeżych świecach coina)
    // i decyduje: trzymać jeszcze jeden horyzont (gdy model nadal daje zielony scenariusz w tę samą stronę) albo zamknąć.
    // Decyzja i liczby idą na prywatny Telegram Pawła (TELEGRAM_ADMIN_CHAT_ID). Przedłużenie tylko raz na pozycję.
    if (done && done[1] === 'czas minął' && ACCOUNTS[key].copy && ACCOUNTS[key].trail) {
      const dec = holdDecision(key, p, res, now);
      if (dec.hold) { p.end = now + H_MS[p.iv]; p.extended = 1; p.holdInfo = dec; done = null; st.log.unshift(`${stamp(now)} ${p.base} ${p.side}: czas minął – bot TRZYMA dalej (szansa ${dec.pct}%, do ${stamp(p.end)})`); }
      else { done = [...done.slice(0, 3), { ...(done[3] || {}), holdInfo: dec }]; }
      ADMIN_MSGS.push(holdMsg(key, p, dec));
    }
    if (done) {
      const exit = fill(done[0], p.side, false), fees = (p.entry + exit) * p.qty * BASE.feePct, net = pnl(p, exit) - fees;
      st.balance += net;
      st.closed.unshift({ ...p, exit, closedAt: done[2], reason: done[1], net: +net.toFixed(4), fees: +fees.toFixed(4), r: +(net / p.risk).toFixed(2), method: BASE.method, ...(done[3] || {}) });
      st.log.unshift(`${stamp(Math.min(done[2], now))} zamknięto ${p.base} ${p.side} (${done[1]}) ${net >= 0 ? '+' : ''}${net.toFixed(2)} USDT${closeStory(p, exit, done[1], net)}`);
      st.positions = st.positions.filter(x => x !== p);
      // 17.12.2026: raport z wnioskami także przy małym plusie (do +0,5R, np. ok. +3–5 $)
      if (STORY_NAME[key]) { LESSON_ST = st; await lossChart(key, st.closed[0], res); }
    }
  }
  try { realistic(st, key, byBase); } catch (e) { console.log('wynik realistyczny: błąd', e.message); }
  // 2. dzienny limit straty – na equity (saldo + wynik otwartych pozycji po kosztach), blokada do końca dnia
  const equity = st.balance + unrealized(st, byBase);
  const dlp = ACCOUNTS[key].dailyLossPct || BASE.dailyLossPct;
  if (!st.day.halted && (st.day.startEquity - equity) / st.day.startEquity >= dlp) {
    st.day.halted = true; st.log.unshift(`${stamp(now)} dzienny limit straty (−${(dlp * 100).toFixed(0)}% equity) – brak nowych wejść do końca dnia`);
  }
  // 2b. tryb obserwacji – pogorszenie wyników
  const obs = observeCheck(st, equity);
  if (obs && !st.observe) { st.observe = { since: now, reason: obs }; st.log.unshift(`${stamp(now)} TRYB OBSERWACJI: ${obs} – brak nowych wejść do ręcznego wznowienia`); }
  if (st.observe && process.env.BOT_RESUME === '1') { st.log.unshift(`${stamp(now)} wznowiono handel (ręcznie)`); st.observe = null; st.peakEquity = equity; }
  // jednorazowe wznowienie z kodu (resumeTag w ACCOUNTS) – na prośbę Pawła
  const RT = ACCOUNTS[key] && ACCOUNTS[key].resumeTag;
  if (RT && st.resumedTag !== RT) { st.resumedTag = RT; if (st.observe) { st.log.unshift(`${stamp(now)} wznowiono handel (decyzja Pawła ${RT})`); st.observe = null; st.peakEquity = equity; } }
  // 3. wejścia (z zapisem powodów odrzucenia)
  let opened = 0; const resAge = now - Date.parse(res.generatedAt || 0); const rej = {};
  const skip = r => { rej[r] = (rej[r] || 0) + 1; };
  if (st.day.halted) {
    skip('dzienny limit straty');
    // konta-kopie: scenariusze z czasu blokady oznaczamy jako pominięte, żeby następnego dnia nie wchodzić w stare
    if (ACCOUNTS[key].copy) for (const p of copyCandidates(st, histFor(key, res), now, ACCOUNTS[key].ivs)) { st.lastPickT = Math.max(st.lastPickT || 0, p.t); st.log.unshift(`${stamp(now)} pominięto ${p.base} ${p.dir} (${IV_LABEL[p.iv] || p.iv}): dzienny limit straty`); }
  }
  else if (st.observe) skip('tryb obserwacji');
  else if (ACCOUNTS[key].copy) { CHART_RES = res; opened = await copyEntries(key, st, histFor(key, res), byBase, now, skip); if (ACCOUNTS[key].donch) { opened += donchEntries(key, st, byBase, now, skip, riskPct, maxOpen); await trendAnnounce(key, st, now); } }
  else if (ACCOUNTS[key].donch) opened = donchEntries(key, st, byBase, now, skip, riskPct, maxOpen);
  else if (ACCOUNTS[key].trader && ACCOUNTS[key].early) await traderEntries(key, st, res, byBase, now, skip);
  else if (ACCOUNTS[key].trader) { await traderEntries(key, st, res, byBase, now, skip); await traderWatch(key, st, res, async () => [], byBase, now); }
  else {
    const list = ACCOUNTS[key].ind ? await indCandidates(res, byBase, now) : candidates(key, res);
    for (const c of list) {
      // konto E: pozycje trendowe (dzienne, długie) mają osobną pulę 3 miejsc, żeby nie wypychały transakcji 24 godz.
      // (symulacja 18.11.2026: wspólna pula obniżała wynik E z ok. +8,6% do +4,5% mies.)
      const isTrend = c.mode === 'trend', nTrend = st.positions.filter(p => p.mode === 'trend').length;
      if (isTrend ? nTrend >= (ACCOUNTS[key].maxTrend || 0) : st.positions.length - nTrend >= maxOpen) { skip(isTrend ? 'maks. pozycji trendowych' : 'maks. liczba pozycji'); continue; }
      const live = byBase.get(E.cleanBase(c.coin.base));
      const why = rejectEntry(c, live, now, resAge); if (why) { skip(why); continue; }
      if (st.positions.some(p => E.cleanBase(p.base) === E.cleanBase(c.coin.base))) { skip('już otwarta pozycja na coinie'); continue; }
      // ten sam coin w tym samym kierunku dopiero po upływie horyzontu poprzedniej pozycji (jak w teście na historii)
      if (st.closed.some(p => E.cleanBase(p.base) === E.cleanBase(c.coin.base) && p.side === c.side && (p.mode === 'trend' ? (p.closedAt || 0) + 864e5 : p.openedAt + H_MS[p.iv]) > now)) { skip('przerwa po poprzedniej pozycji'); continue; }
      const tgt = c.movePct / 100, stp = c.stopPct / 100;
      // ciągnięcie zysku: konto D zawsze; konto E tylko w układzie 2:1 – tylko tam sprawdziliśmy je w teście na historii
      // (24 godz.: +0,15R → +0,42R na transakcję); przy 1:1 i 1:2 E zamyka na celu
      const trail = key === 'D' || (key === 'E' && c.mode === 'big') || c.mode === 'ind';
      const chand = c.mode === 'trend'; // stop ciągnięty od wejścia, aktualizowany tylko na zamknięciach dnia
      const entry = fill(live.price, c.side, true);
      const eqNow = st.balance + unrealized(st, byBase);
      // wielkość pozycji: 1% equity na stratę przy stopie WRAZ z kosztami wejścia i wyjścia
      let qty = (eqNow * riskPct) / (entry * stp + costPerUnit(entry));
      // limit łącznego ryzyka otwartych pozycji
      const riskRoom = eqNow * BASE.maxOpenRisk - st.positions.reduce((a, p) => a + openRisk(p), 0);
      if (riskRoom <= eqNow * riskPct * 0.3) { skip('limit łącznego ryzyka'); break; }
      qty = Math.min(qty, riskRoom / (entry * stp + costPerUnit(entry)));
      // limit dźwigni
      const room = eqNow * BASE.maxLeverage - st.positions.reduce((a, p) => a + p.entry * p.qty, 0);
      if (room <= eqNow * 0.05) { skip('limit dźwigni'); break; }
      if (qty * entry > room) qty = room / entry;
      const pos = {
        id: `${now}-${live.sym}`, base: c.coin.base, sym: live.sym, side: c.side, iv: c.iv, mode: c.mode, openedAt: now, end: now + (chand ? H_MS['1d'] : H_MS[c.iv] * (trail ? 2 : 1)),
        entry, qty, target: chand ? (c.side === 'LONG' ? entry * 1e6 : entry * 1e-6) : c.side === 'LONG' ? entry * (1 + tgt) : entry * (1 - tgt), stop: c.side === 'LONG' ? entry * (1 - stp) : entry * (1 + stp),
        p: +c.p.toFixed(3), ev: +c.ev.toFixed(2), lift: +c.lift.toFixed(3), costR: +(costPerUnit(entry) / (entry * stp)).toFixed(3), checkedTo: now, method: BASE.method,
        ...(live.bid > 0 ? { spreadPct: +((live.ask - live.bid) / live.price * 100).toFixed(3) } : { spreadPct: null }),
        ...(trail ? { trail: true, rDist: entry * stp, best: entry } : {}),
        ...(chand ? { trail: true, chandelier: true, rDist: entry * ((c.trendSig && c.trendSig.trailPct) || c.stopPct) / 100, best: entry, setup: c.trendSig && c.trendSig.kind } : {}),
      };
      pos.risk = openRisk(pos);
      if (!(pos.qty > 0) || !isFinite(pos.qty) || (pos.side === 'LONG' ? !(pos.stop < pos.entry && pos.entry < pos.target) : !(pos.target < pos.entry && pos.entry < pos.stop))) continue;
      st.positions.push(pos);
      st.log.unshift(`${stamp(now)} otwarto ${c.coin.base} ${c.side} (${c.iv === '1h' ? '24 godz.' : c.iv === '1d' ? 'do 42 dni' : c.iv === '7dd' ? 'do 21 dni' : '3 dni'}, ${c.mode === 'trend' ? 'z trendem: ' + ((c.trendSig && c.trendSig.kind) || 'dzienne') : c.mode === 'ind' ? 'wskaźniki 2:1' : c.mode === 'big' ? '2:1' : c.mode === 'safe' ? '1:2' : '1:1'}) po ${entry.toPrecision(5)}${c.why ? ' – ' + c.why : ''}`);
      opened++;
    }
  }
  // 4. saldo, equity, ryzyko
  const eqEnd = st.balance + unrealized(st, byBase);
  st.openRiskPct = +(st.positions.reduce((a, p) => a + openRisk(p), 0) / eqEnd * 100).toFixed(2);
  st.peakEquity = Math.max(st.peakEquity || BASE.startBalance, eqEnd);
  st.lastScan = { at: now, opened, rejected: rej, long: st.positions.filter(p => p.side === 'LONG').length, short: st.positions.filter(p => p.side === 'SHORT').length };
  st.equity.push([now, +st.balance.toFixed(2), +eqEnd.toFixed(2)]);
  st.equity = st.equity.slice(-24 * 90); st.closed = st.closed.slice(0, 1000); st.log = st.log.slice(0, 200);
  return `${key} ${ACCOUNTS[key].name}: saldo ${st.balance.toFixed(2)}, equity ${eqEnd.toFixed(2)}, otwarte ${st.positions.length} (ryzyko ${st.openRiskPct}%), nowe ${opened}${st.day.halted ? ', limit dzienny' : ''}`;
}

const histFor = (key, res) => (ACCOUNTS[key].hist === 'history2' ? res.history2 : res.history) || [];
const ACTIVE = () => Object.keys(ACCOUNTS).filter(k => !ACCOUNTS[k].off);
async function main() {
  const now = Date.now();
  const res = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'results.json'), 'utf8'));
  // historia zielonych scenariuszy aplikacji (zapisana przez skaner w tym samym przebiegu) – dla konta F
  try { res.history = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'history.json'), 'utf8')); } catch (e) { res.history = []; console.log('Bot: brak historii aplikacji – konto F bez nowych wejść'); }
  // konta testowe P/S/T (15.12.2026) kopiują scenariusze z nowymi regułami aplikacji
  try { res.history2 = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'history2.json'), 'utf8')); } catch (e) { res.history2 = []; console.log('Bot: brak history2.json – konta testowe bez nowych wejść'); }
  let prev = loadState();
  if (prev && !prev.accounts && prev.balance !== undefined) prev = { accounts: { A: prev } }; // stary format
  if (!prev) console.log('Bot: pierwszy start – nowe konta po 1000 USDT');
  const state = { cfg: BASE, version: 2, resetTag: RESET_TAG, resetNote: RESET_NOTE, archive: (prev && prev.archive) || [], accounts: {} };
  if (prev && prev.accounts && prev.resetTag !== RESET_TAG) {
    // archiwum poprzedniego okresu: podsumowanie + wszystkie zamknięte transakcje i pozycje otwarte w chwili resetu
    state.archive.unshift({ tag: prev.resetTag || 'start', until: now, accounts: Object.fromEntries(Object.entries(prev.accounts).map(([k, a]) => [k, {
      name: a.name, startedAt: a.startedAt, balance: a.balance, closed: a.closed, openAtReset: a.positions,
      n: a.closed.length, wins: a.closed.filter(p => p.net > 0).length, net: +a.closed.reduce((x, p) => x + p.net, 0).toFixed(2) }])) });
    console.log('Bot: reset kont (nowe zasady) – poprzedni okres zapisany w archiwum');
    prev = null;
  }
  for (const key of ACTIVE()) {
    let old = prev && prev.accounts && prev.accounts[key] ? prev.accounts[key] : null;
    // reset pojedynczego konta (nowa zasada): poprzedni okres do archiwum, konto od nowa z 1000 USDT
    if (old && ACCOUNTS[key].resetTag && old.acctReset !== ACCOUNTS[key].resetTag) {
      state.archive.unshift({ tag: `${key}: ${old.acctReset || 'start'}`, until: now, accounts: { [key]: { name: old.name, startedAt: old.startedAt, balance: old.balance, closed: old.closed, openAtReset: old.positions,
        n: old.closed.length, wins: old.closed.filter(p => p.net > 0).length, net: +old.closed.reduce((x, p) => x + p.net, 0).toFixed(2) } } });
      console.log(`Bot: reset konta ${key} (${ACCOUNTS[key].resetTag}) – poprzedni okres w archiwum`);
      old = null;
    }
    state.accounts[key] = { ...(old || { ...fresh(now), acctReset: ACCOUNTS[key].resetTag }), ...ACCOUNTS[key] };
    if (!state.accounts[key].acctReset && ACCOUNTS[key].resetTag) state.accounts[key].acctReset = ACCOUNTS[key].resetTag;
  }

  const tick = await X.bingxTickers();
  if (!tick.length) throw new Error('brak tickerów BingX');
  const byBase = new Map(tick.map(t => [E.cleanBase(t.base), t]));
  const cache = new Map();
  const barsFor = async sym => {
    if (!cache.has(sym)) {
      let k1 = null, k5 = null;
      try { k1 = await X.bingxKlines(sym, '1h', 200); } catch (e) { }
      try { k5 = await X.bingxKlines(sym, '5m', 300); } catch (e) { }
      cache.set(sym, mergeBars(k1, k5, now));
    }
    return cache.get(sym);
  };

  // konto G: świece 1h z BingX (tylko dla wstępnie wybranych coinów)
  const k1Cache = new Map();
  res.klines1h = async sym => { if (!k1Cache.has(sym)) k1Cache.set(sym, await X.bingxKlines(sym, '1h', 120)); return k1Cache.get(sym); };
  const k4Cache = new Map();
  res.klines4h = async sym => { if (!k4Cache.has(sym)) k4Cache.set(sym, await X.bingxKlines(sym, '4h', 60)); return k4Cache.get(sym); };
  const logLen = Object.fromEntries(ACTIVE().map(k => [k, (state.accounts[k].log || []).length]));
  // konta O i K: ceny i świece z OKX / Krakena
  const VCTX = {};
  for (const v of new Set(ACTIVE().map(k => ACCOUNTS[k].venue).filter(Boolean))) {
    try {
      const tk = await VENUES[v].tickers(); if (!tk.length) throw new Error('pusta lista');
      const vc = new Map();
      VCTX[v] = { byBase: new Map(tk.map(t => [E.cleanBase(t.base), t])), barsFor: async sym => {
        if (!vc.has(sym)) { let k1 = null, k5 = null;
          try { k1 = await VENUES[v].klines(sym, '1h', 200); } catch (e) { }
          try { k5 = await VENUES[v].klines(sym, '5m', 288); } catch (e) { }
          vc.set(sym, mergeBars(k1, k5, now)); }
        return vc.get(sym); } };
    } catch (e) { console.log(`Ceny ${VENUES[v].name} niedostępne: ${e.message}`); }
  }
  for (const key of ACTIVE()) {
    const v = ACCOUNTS[key].venue;
    if (v && !VCTX[v]) { console.log(`Bot (na sucho) ${key}: pominięte – brak cen ${VENUES[v].name}`); continue; }
    const cx = v ? VCTX[v] : { byBase, barsFor };
    console.log('Bot (na sucho) ' + await runAccount(key, state.accounts[key], res, cx.byBase, cx.barsFor, now));
  }
  state.updatedAt = now;
  saveState(path.join(OUT_DIR, 'bot.json'), state);
  await sendTelegram(buildNotice(state, logLen, now));
  await sendAdmin();
  await sendCharts();
}
// podpis pod wykresem: poziom wybicia tylko dla konta I (konta-kopie F/H go nie mają)
function chartCaption(o) {
  const n = v => (v > 0 ? v.toPrecision(5) : null);
  const lv = [o.lvl > 0 ? `wybicie ${n(o.lvl)}` : null, o.entry > 0 ? `${o.entryLabel || 'wejście'} ${n(o.entry)}` : null,
    o.stop > 0 ? `stop ${n(o.stop)}` : null, o.target > 0 ? `cel ${n(o.target)}` : null].filter(Boolean).join(' · ');
  const acct = (o.sub || '').match(/konto (.*)$/);
  return [`📊 ${o.base} ${o.side} · ${o.status}`, acct ? `konto ${acct[1]}` : null, lv, o.checks || null].filter(Boolean).join('\n');
}
// kanał PL: TELEGRAM_CHAT_ID; kanał EN (opcjonalny): TELEGRAM_CHAT_ID_EN – te same wykresy i opisy po angielsku
async function sendPhotoTo(token, chat, png, caption, text) {
  const fd = new FormData(); fd.append('chat_id', chat);
  const long = text && text.length > 1000;
  fd.append('caption', text && !long ? text : caption);
  fd.append('photo', new Blob([png], { type: 'image/png' }), 'chart.png');
  const r = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: 'POST', body: fd });
  console.log('Telegram wykres:', r.ok ? 'wysłano' : 'błąd ' + r.status);
  if (long) { const m = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4000) }) }); console.log('Telegram opis:', m.ok ? 'wysłano' : 'błąd ' + m.status); }
}
async function sendCharts() {
  const token = process.env.TELEGRAM_TOKEN, chat = process.env.TELEGRAM_CHAT_ID, chatEn = process.env.TELEGRAM_CHAT_ID_EN;
  if (!token || !chat || !PHOTOS.length) return;
  const { chartSVG, renderPng } = require('./chart.js');
  const { en } = require('./tg-en.js');
  for (const ph of PHOTOS) {
    try {
      const png = renderPng(chartSVG(ph.k, ph.o)); if (!png) { console.log('Telegram: brak modułu do wykresów – pomijam zdjęcia'); return; }
      await sendPhotoTo(token, chat, png, chartCaption(ph.o), ph.text);
    } catch (e) { console.log('Telegram wykres: nie udało się'); }
    if (chatEn) try {
      const oe = { ...ph.o, lang: 'en', status: en(ph.o.status), sub: en(ph.o.sub), checks: en(ph.o.checks), entryLabel: ph.o.entryLabel };
      const png = renderPng(chartSVG(ph.k, oe));
      if (png) await sendPhotoTo(token, chatEn, png, en(chartCaption(ph.o)), en(ph.text));
    } catch (e) { console.log('Telegram EN wykres: nie udało się'); }
  }
}

// ---------- powiadomienia na Telegram (tylko gdy coś się wydarzyło) ----------
// sekrety TELEGRAM_TOKEN i TELEGRAM_CHAT_ID ustawia właściciel w GitHubie; bez nich nic nie jest wysyłane
const NOTICE_ICON = l => / otwarto .* LONG/.test(l) ? '🟢' : / otwarto .* SHORT/.test(l) ? '🔴' : / zamknięto [^—]*\) \+/.test(l) ? '✅' : / zamknięto /.test(l) ? '❌'
  : /zlecenie z limitem .* po .* \(cena teraz/.test(l) ? '⏳' : /wygasło|pominięte/.test(l) ? '⌛' : /pominięto/.test(l) ? '⚪' : /obserwuje|czeka na wybicie/.test(l) ? '👀' : '⚠️';
function buildNotice(state, logLen, now) {
  const out = [];
  for (const [k, a] of Object.entries(state.accounts)) {
    const fresh = (a.log || []).slice(0, Math.max(0, (a.log || []).length - (logLen[k] || 0))).reverse();
    for (const l of fresh) out.push(`${NOTICE_ICON(l)} ${k} · ${l.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d\s+/, '')}`);
  }
  if (!out.length) return null;
  const bal = Object.entries(state.accounts).map(([k, a]) => `${k} ${a.balance.toFixed(0)}`).join(' · ');
  const hhmm = new Date(now).toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' });
  return `🤖 TradingJam bot (na sucho) · ${hhmm}\n\n${out.join('\n')}\n\nSalda: ${bal}`.slice(0, 4000);
}
// 16.12.2026 (prośba Pawła): przy każdym zamknięciu dokładnie, co się wydarzyło – wejście, cel, najdalszy ruch i wynik w R
function closeStory(p, exit, how, net) {
  try {
    const L = p.side === 'LONG', rd = p.rDist || Math.abs(p.entry - (p.stop0 || p.stop)); if (!(rd > 0)) return '';
    const R = v => (L ? v - p.entry : p.entry - v) / rd, f = v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}R`, pr = v => (+v.toPrecision(5)).toString();
    const rT = R(p.target), rB = p.best ? R(p.best) : null, rE = p.risk ? net / p.risk : R(exit);
    if (p.mode === 'donch') return ` — trend dzienny${p.donchPart === 'A5' ? ' (część A5+C6)' : p.donchPart === 'A1' ? ' (część A1)' : ''}: wejście ${pr(p.entry)} → wyjście ${pr(exit)} po ${Math.max(1, Math.round(((p.closedAt || Date.now()) - p.openedAt) / 864e5))} dn.; ${/^stop/.test(how) ? (p.trailMoved ? 'cena cofnęła się 3 ATR od najlepszego zamknięcia – zysk zabrany' : 'cena doszła do stopu 2 ATR – wybicie się nie utrzymało') : `zamknięcie dnia przebiło ${p.side === 'LONG' ? 'dołek' : 'szczyt'} z ${p.donch} dni – trend się skończył`}${rB !== null && rB > 0.05 ? ` (najdalej ${f(rB)})` : ''}; wynik ${f(rE)} po kosztach`;
    const hz = { '1h': '24 godz.', '4h': '3 dni', '7dd': '7 dni', '1d': '14 dni' }[p.iv] || p.iv || '';
    let why;
    if (/ciągnięty/.test(how)) why = `cena doszła do celu (${f(rT)}), najdalej ${f(rB ?? rT)}, potem zawróciła i stop idący 1R za najlepszą ceną zamknął pozycję`;
    else if (/^stop/.test(how)) why = `cena doszła do stopu przed celem${rB !== null && rB > 0.05 ? ` (wcześniej najdalej ${f(rB)} w stronę celu)` : ''}`;
    else if (/cel/.test(how)) why = `cena doszła do celu ${f(rT)}`;
    else if (/czas/.test(how)) why = `w czasie scenariusza cena nie doszła ani do stopu, ani${rB !== null && rB >= rT ? ' (po celu) do ciągniętego stopu' : ' do celu'}${rB !== null ? ` (najdalej ${f(rB)})` : ''} – zamknięcie po cenie rynkowej`;
    else why = how;
    return ` — ${hz}: wejście ${pr(p.entry)} → wyjście ${pr(exit)}, cel ${pr(p.target)} (${f(rT)}); ${why}; wynik ${f(rE)} po kosztach`;
  } catch (e) { return ''; }
}
// ---------- decyzja „trzymać czy zamknąć” na koniec czasu ----------
const ADMIN_MSGS = [];
const IV_TXT = { '1h': '24 godz.', '4h': '3 dni', '7dd': '7 dni', '1d': '14 dni' };
function holdDecision(key, p, res, now) {
  const L = p.side === 'LONG', px = p.lastClose, rd = p.rDist || Math.abs(p.entry - p.stop);
  const rNow = rd ? +(((L ? px - p.entry : p.entry - px) / rd)).toFixed(2) : 0;
  const rBest = rd && p.best ? +(((L ? p.best - p.entry : p.entry - p.best) / rd)).toFixed(2) : rNow;
  const base = { rNow, rBest, at: now, price: px };
  if (p.extended) return { ...base, hold: false, why: 'pozycja była już raz przedłużona – zamknięcie' };
  const coin = (res.coins || []).find(c => E.cleanBase(c.base) === E.cleanBase(p.base) && c.res && c.res[p.iv] && !c.res[p.iv].error);
  if (!coin) return { ...base, hold: false, why: 'brak świeżej analizy coina w skanie – zamknięcie' };
  let r = null; try { r = E.rankTop([coin], p.iv, p.side.toLowerCase(), 1, 'big')[0] || null; } catch (e) { r = null; }
  if (!r || !r.d || r.d.p === null) return { ...base, hold: false, why: 'model nie widzi już scenariusza w tę stronę – zamknięcie' };
  const pct = +(r.d.p * 100).toFixed(0), lift = r.lift !== undefined ? +(r.lift * 100).toFixed(0) : null;
  const hold = r.tier === 0 && r.d.dir === p.side;
  return { ...base, pct, lift, tier: r.tier, hold,
    why: hold ? `model na świeżych świecach nadal daje ${p.side} – ${pct}% przy progu 33%${lift !== null ? `, przewaga +${lift} pkt nad średnią coina` : ''}`
              : `szansa ${p.side} spadła do ${pct}%${r.tier !== 0 ? ' – poniżej progu przewagi' : ''} – zamknięcie` };
}
function holdMsg(key, p, d) {
  const usd = v => `${v >= 0 ? '+' : '−'}${Math.abs(v * p.risk).toFixed(2)} $`;
  return [`⏱ ${key} · ${p.base} ${p.side} (${IV_TXT[p.iv] || p.iv}) – koniec czasu`,
    `Teraz: ${d.rNow >= 0 ? '+' : ''}${d.rNow}R (${usd(d.rNow)}) · najlepiej było ${d.rBest >= 0 ? '+' : ''}${d.rBest}R`,
    d.pct !== undefined ? `Szansa liczona teraz: ${d.pct}% (próg 33%)` : null,
    `Decyzja: ${d.hold ? `TRZYMAM jeszcze ${IV_TXT[p.iv] || ''}, stop dalej idzie za ceną` : 'ZAMYKAM'} – ${d.why}`].filter(Boolean).join('\n');
}
async function sendAdmin() {
  // 28.12.2026: kanał Pawła jest prywatny (tylko on ma dostęp), więc bez osobnego TELEGRAM_ADMIN_CHAT_ID wiadomości prywatne idą na ten sam kanał
  const token = process.env.TELEGRAM_TOKEN, chat = process.env.TELEGRAM_ADMIN_CHAT_ID || process.env.TELEGRAM_CHAT_ID;
  if (!ADMIN_MSGS.length) return;
  if (!token || !chat) { console.log('Decyzje trzymać/zamknąć: brak TELEGRAM_ADMIN_CHAT_ID – tylko w dzienniku'); return; }
  const text = (`🤖 Decyzje botów (na sucho)\n\n` + ADMIN_MSGS.join('\n\n')).slice(0, 4000);
  try { const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) }); console.log('Telegram (prywatny):', r.ok ? 'wysłano' : 'błąd ' + r.status); } catch (e) { console.log('Telegram (prywatny): nie udało się'); }
}
async function sendTelegram(text) {
  const token = process.env.TELEGRAM_TOKEN, chat = process.env.TELEGRAM_CHAT_ID, chatEn = process.env.TELEGRAM_CHAT_ID_EN;
  if (!text || !token || !chat) return;
  const { en } = require('./tg-en.js');
  for (const [c, t] of [[chat, text], ...(chatEn ? [[chatEn, en(text)]] : [])]) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: c, text: t, disable_web_page_preview: true }) });
      console.log('Telegram' + (c === chatEn ? ' EN' : '') + ':', r.ok ? 'wysłano' : 'błąd ' + r.status);
    } catch (e) { console.log('Telegram: nie udało się wysłać'); }
  }
}

if (require.main === module) main().catch(e => { console.error('Bot – błąd:', e.message); process.exit(1); });
module.exports = { donchSignal, donchEntries, lessons, closeStory, holdDecision, holdMsg, simPath, varStats, entryStory, lossStory, indAt, ACTIVE, levelNearTarget, traderConfirm, ACCOUNTS, chartCaption, _queueChart: (...a) => queueChart(...a), _PHOTOS: PHOTOS, traderScore, traderCandidates, buildNotice, indSignal, limitFill, copyCandidates, observeCheck, settle, mergeBars, loadState, saveState, validateState, runAccount, rejectEntry, dayKey, openRisk, BASE, H_MS };

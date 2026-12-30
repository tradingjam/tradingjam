// Angielska wersja wiadomości na Telegram (kanał EN). Polskie teksty bota zostają bez zmian –
// ten moduł tłumaczy gotowy tekst regułami (od najdłuższych zwrotów do pojedynczych słów).
// Gdy jakiś zwrot nie ma reguły, zostaje po polsku – lepiej to niż zgubiona wiadomość.
const R = [];
const add = (re, to) => R.push([re, to]);

// ---------- wnioski bota (lessons, 17.12.2026) ----------
add(/🧠 Wnioski bota \(sprawdzone na tym samym ruchu ceny, świece 1h\):/g, '🧠 Bot takeaways (checked on the same price move, 1h candles):');
add(/stop 1,5× szerszy/g, 'stop 1.5× wider'); add(/wejście 0,3R lepiej/g, 'entry 0.3R better'); add(/ – cena tam nie wróciła, transakcji by nie było/g, ' – price did not come back there, no trade');
add(/szybkie cięcie po (\d+) godz\. bez postępu/g, 'quick cut after $1h without progress'); add(/ciągnięty stop 0,5R zamiast 1R/g, 'trailing stop 0.5R instead of 1R');
add(/lepiej o /g, 'better by '); add(/gorzej o /g, 'worse by '); add(/bez różnicy/g, 'no difference');
add(/Najlepiej zadziałałoby: (.+?) – ([+−][\d.]+ \$) zamiast ([+−][\d.]+ \$)\./g, 'Would have worked best: $1 – $2 instead of $3.');
add(/Żadna z poprawek nie dałaby tu wyraźnie lepszego wyniku – to zwykły ruch przeciwny, mieszczący się w statystyce\./g, 'None of the fixes would have clearly helped here – a normal adverse move within the statistics.');
add(/Zasada, która odsiałaby to wejście: /g, 'Rule that would have filtered this entry: ');
add(/nie grać (LONG|SHORT) pod prąd średniej EMA 50 \(cena była ([\d,]+) ATR (pod|nad) nią\)/g, (m, s, v, d) => `do not play ${s} against the EMA 50 (price was ${v} ATR ${d === 'pod' ? 'below' : 'above'} it)`);
add(/nie wchodzić przy (szczycie|dołku) zakresu 20 świec \(cena była na (\d+)%\)/g, (m, w, v) => `do not enter at the ${w === 'szczycie' ? 'top' : 'bottom'} of the 20-candle range (price at ${v}%)`);
add(/nie wchodzić po dużym ruchu \(RSI (\d+)\)/g, 'do not enter after a big move (RSI $1)');
add(/Ta poprawka pomogła w (\d+) z (\d+) sprawdzonych pozycji tego konta \(łącznie ([^)]+)\)\./g, 'This fix helped in $1 of $2 checked positions of this account (total $3).');
add(/Jedna transakcja to nie dowód – poprawka wchodzi do bota dopiero, gdy pomaga w większości przypadków i potwierdzi ją roczny test\./g, 'One trade is not proof – a fix goes into the bot only if it helps in most cases and the one-year test confirms it.');
add(/🟡 MAŁY PLUS/g, '🟡 SMALL WIN');
add(/✅ ZYSK · /g, '✅ PROFIT · ');
add(/Żadna z poprawek nie dałaby tu więcej – pozycja rozegrana dobrze\./g, 'None of the fixes would have made more here – the position was played well.');
add(/Uwaga: to wejście łamało zasadę: (.+) – a mimo to wyszło na plus – to argument, żeby tej zasady nie wprowadzać na ślepo\./g, (m, r) => `Note: this entry broke a rule: ${en(r)} – yet it ended in profit – an argument not to add that rule blindly.`);
// ---------- konto Trend (17.12.2026) ----------
add(/trend dzienny, wybicie (szczytu|dołka) z (\d+) dni (\S+)\) po (\S+) – stop (\S+) \(2 ATR\)/g, (m, a, n, l, e, s) => `daily trend, breakout of the ${n}-day ${a === 'szczytu' ? 'high' : 'low'} ${l}) at ${e} – stop ${s} (2 ATR)`);
add(/ — trend dzienny: wejście (\S+) → wyjście (\S+) po (\d+) dn\.; /g, ' — daily trend: entry $1 → exit $2 after $3 d; ');
add(/cena doszła do stopu 2 ATR – wybicie się nie utrzymało/g, 'price hit the 2 ATR stop – the breakout did not hold');
add(/zamknięcie dnia przebiło (dołek|szczyt) z (\d+) dni – trend się skończył/g, (m, w, n) => `a daily close broke the ${n}-day ${w === 'dołek' ? 'low' : 'high'} – the trend ended`);
add(/wyjście z trendu \(kanał (\d+) dni\)/g, 'trend exit ($1-day channel)');
add(/, stop idzie (\d+) ATR za ceną \(część A5\+C6, ryzyko ([\d,.]+)%\)/g, (m, a, r) => `, stop trails ${a} ATR behind price (part A5+C6, risk ${r.replace(',', '.')}%)`);
add(/, wyjście gdy zamknięcie dnia przebije (dołek|szczyt) z (\d+) dni \(część A1, ryzyko ([\d,.]+)%\)/g, (m, b, x, r) => `, exit when a daily close breaks the ${x}-day ${b === 'dołek' ? 'low' : 'high'} (part A1, risk ${r.replace(',', '.')}%)`);
add(/ — trend dzienny \(część (A1|A5\+C6)\): wejście (\S+) → wyjście (\S+) po (\d+) dn\.; /g, ' — daily trend (part $1): entry $2 → exit $3 after $4 d; ');
add(/cena cofnęła się 3 ATR od najlepszego zamknięcia – zysk zabrany/g, 'price pulled back 3 ATR from the best close – profit taken');
add(/; część A5\+C6: (\d+) \(BTC (nad|pod|\?) SMA100, rynek (w ruchu|boczny – A5\+C6 czeka|\?)\)/g, (m, n, b, r) => `; part A5+C6: ${n} (BTC ${b === 'nad' ? 'above' : b === 'pod' ? 'below' : '?'} SMA100, market ${r === 'w ruchu' ? 'trending' : r === '?' ? '?' : 'sideways – A5+C6 waits'})`);
add(/trend: przegląd dnia – (\d+) wybić kanału (\d+) dni/g, 'trend: daily review – $1 breakouts of the $2-day channel');
add(/konto Trend \(Kraken\)/g, 'Trend account (Kraken)');
add(/konto W2 \(Trend 2%, Kraken\)/g, 'W2 account (Trend 2%, Kraken)');
add(/konto W3 \(Trend, wszystkie coiny BingX\)/g, 'W3 account (Trend, all BingX coins)');
add(/ \(najdalej ([+−-]?[\d.]+R)\)/g, ' (best $1)');
// ---------- opis zamknięcia (closeStory, 16.12.2026) ----------
add(/ — 24 godz\.: /g, ' — 24h: '); add(/ — 3 dni: /g, ' — 3 days: '); add(/ — 7 dni: /g, ' — 7 days: '); add(/ — 14 dni: /g, ' — 14 days: ');
add(/wejście (\S+) → wyjście (\S+), cel (\S+) \(([^)]+)\); /g, 'entry $1 → exit $2, target $3 ($4); ');
add(/cena doszła do celu \(([^)]+)\), najdalej (\S+), potem zawróciła i stop idący 1R za najlepszą ceną zamknął pozycję/g, 'price reached the target ($1), went as far as $2, then reversed and the stop trailing 1R behind the best price closed the position');
add(/cena doszła do stopu przed celem \(wcześniej najdalej (\S+) w stronę celu\)/g, 'price hit the stop before the target (earlier it moved $1 toward the target)');
add(/cena doszła do stopu przed celem/g, 'price hit the stop before the target');
add(/cena doszła do celu (\S+)/g, 'price reached the target $1');
add(/w czasie scenariusza cena nie doszła ani do stopu, ani \(po celu\) do ciągniętego stopu/g, 'within the scenario time price hit neither the stop nor (after the target) the trailing stop');
add(/w czasie scenariusza cena nie doszła ani do stopu, ani do celu/g, 'within the scenario time price hit neither the stop nor the target');
add(/ \(najdalej (\S+)\) – zamknięcie po cenie rynkowej/g, ' (furthest $1) – closed at market price');
add(/; wynik (\S+) po kosztach/g, '; result $1 after fees');
// ---------- opis wejścia (entryStory) ----------
add(/WEJŚCIE · /g, 'ENTRY · ');
add(/konto BingX/g, 'BingX bot'); add(/konto OKX Europe/g, 'OKX Europe bot'); add(/konto Kraken/g, 'Kraken bot');
add(/Dlaczego: model daje (\d+)% szansy, że w ciągu (.+?) cena dojdzie do celu, zanim dotknie stopu\. Normalnie (\S+) robi taki ruch w (\d+)% przypadków, więc przewaga to \+(\d+) pkt\. Przy układzie 2:1 opłaca się już od 33%\./g,
  'Why: the model gives a $1% chance that within $2 price reaches the target before the stop. Normally $3 makes this move $4% of the time, so the edge is +$5 pts. With a 2:1 setup it pays off from 33%.');
add(/Wykres 1h teraz: /g, '1h chart now: ');
add(/trend wzrostowy \(cena ([\d,]+) ATR nad średnią EMA 50\)/g, 'uptrend (price $1 ATR above EMA 50)');
add(/trend spadkowy \(cena ([\d,]+) ATR pod średnią EMA 50\)/g, 'downtrend (price $1 ATR below EMA 50)');
add(/bez wyraźnego trendu \(cena przy średniej EMA 50\)/g, 'no clear trend (price near EMA 50)');
add(/\(przegrzany\)/g, '(overbought)'); add(/\(wyprzedany\)/g, '(oversold)'); add(/\(neutralny\)/g, '(neutral)');
add(/wolumen ([\d,]+)× średniej/g, 'volume $1× average');
add(/cena przy szczycie z ostatnich 20 świec/g, 'price near the high of the last 20 candles');
add(/cena przy dołku z ostatnich 20 świec/g, 'price near the low of the last 20 candles');
add(/cena w środku zakresu z 20 świec \((\d+)% drogi od dołka\)/g, 'price mid-range of 20 candles ($1% up from the low)');
add(/BTC w 24 godz\.: /g, 'BTC 24h: ');
add(/Wejście: zlecenie w połowie drogi do stopu \(([^)]+)\) zamiast od razu po (\S+) – stop 2× bliżej, cel bez zmian\./g,
  'Entry: limit order halfway to the stop ($1) instead of buying now at $2 – stop 2× closer, same target.');
add(/zlecenie w połowie drogi do stopu \(([^)]+)\) zamiast od razu po (\S+) – stop 2× bliżej, cel bez zmian/g,
  'limit order halfway to the stop ($1) instead of entering now at $2 – stop 2× closer, same target');
add(/zlecenie na wsparciu (\S+) \(dołek z ostatnich 12 godz\.\) zamiast od razu po (\S+) – stop bliżej, cel 2:1 od nowego wejścia/g,
  'limit order at support $1 (low of the last 12h) instead of entering now at $2 – closer stop, 2:1 target from the new entry');
add(/zlecenie na oporze (\S+) \(szczyt z ostatnich 12 godz\.\) zamiast od razu po (\S+) – stop bliżej, cel 2:1 od nowego wejścia/g,
  'limit order at resistance $1 (high of the last 12h) instead of entering now at $2 – closer stop, 2:1 target from the new entry');
add(/^Wejście: /gm, 'Entry: ');
add(/Filtr podwójnego szczytu: cel nie leży na poziomie, który 2× zatrzymał cenę ✓/g, 'Double-top filter: the target is not at a level that stopped price twice ✓');
add(/Filtr podwójnego dołka: cel nie leży na poziomie, który 2× zatrzymał cenę ✓/g, 'Double-bottom filter: the target is not at a level that stopped price twice ✓');
add(/Plan: wejście /g, 'Plan: entry ');
add(/, ok\. −(\d+) \$\)/g, ', approx. −$$$1)'); add(/, ok\. \+(\d+) \$\)/g, ', approx. +$$$1)');
add(/Wielkość pozycji ok\. (\d+) \$ – tyle, żeby stop kosztował 1% konta \(z prowizjami\)\./g, 'Position size approx. $$$1 – so that the stop costs 1% of the account (incl. fees).');
add(/Po dojściu do celu bot nie zamyka: stop idzie 1R za ceną i ciągnie zysk\. Najpóźniej zamknie (\d\d\.\d\d, \d\d:\d\d)\./g, 'At the target the bot does not close: the stop trails 1R behind price to let the profit run. Closes at the latest on $1 (Warsaw time).');
add(/Scenariusz przestaje działać, gdy cena dotknie (\S+) – wtedy strata ok\. 1% konta i koniec\./g, 'The setup is invalid if price touches $1 – then a loss of about 1% of the account and done.');

// ---------- analiza straty (lossStory) ----------
add(/STRATA – /g, 'LOSS – '); add(/STRATA · /g, 'LOSS · ');
add(/Wejście (\S+) → wyjście (\S+) \(/g, 'Entry $1 → exit $2 (');
add(/\) po niecałej godzinie · /g, ') after less than an hour · '); add(/\) po ([\d,]+) godz\. · /g, ') after $1h · ');
add(/Co zawiniło:/g, 'What went wrong:');
add(/Był blisko: cena przeszła już \+([\d,]+)R w stronę celu \(połowa drogi i więcej\), a potem zawróciła aż do stopu\./g, 'It was close: price had already moved +$1R toward the target (halfway or more), then reversed all the way to the stop.');
add(/Rynek od razu poszedł przeciw: stop padł po niecałej godzinie, a cena prawie nie ruszyła w stronę celu \(najwyżej \+([\d,]+)R\)\./g, 'The market went against us right away: stopped out in under an hour, and price barely moved toward the target (max +$1R).');
add(/Rynek od razu poszedł przeciw: stop padł po ([\d,]+) godz\., a cena prawie nie ruszyła w stronę celu \(najwyżej \+([\d,]+)R\)\./g, 'The market went against us right away: stopped out after $1h, and price barely moved toward the target (max +$2R).');
add(/Stop wybił knot: świeca dotknęła (\S+), ale zamknęła się z powrotem (nad|pod) stopem \(([^)]+)\)\. To był krótki zryw, a nie trwały ruch – taka jest cena ciasnego stopu\./g,
  (m, a, b, c) => `A wick hit the stop: the candle touched ${a} but closed back ${b === 'nad' ? 'above' : 'below'} the stop (${c}). It was a short spike, not a lasting move – the price of a tight stop.`);
add(/Cały rynek poszedł przeciw: BTC (spadł|wzrósł) w tym czasie o ([\d,]+)%, a (\S+) poszedł za nim\./g,
  (m, a, b, c) => `The whole market moved against us: BTC ${a === 'spadł' ? 'fell' : 'rose'} ${b}% in that time and ${c} followed it.`);
add(/Wejście pod prąd trendu: przy wejściu cena była ([\d,]+) ATR (pod|nad) średnią EMA 50\. Model liczył na odbicie, a trend wygrał\./g,
  (m, a, b) => `Entry against the trend: at entry price was ${a} ATR ${b === 'pod' ? 'below' : 'above'} EMA 50. The model expected a bounce, the trend won.`);
add(/Wejście po dużym ruchu: RSI przy wejściu (\d+) \((overbought|oversold|neutral|przegrzany|wyprzedany|neutralny)\) – ruch mógł być już na wyczerpaniu\./g,
  (m, a, b) => `Entry after a big move: RSI at entry ${a} (${({ przegrzany: 'overbought', wyprzedany: 'oversold', neutralny: 'neutral' })[b] || b}) – the move may have been exhausted.`);
add(/Wejście przy szczycie zakresu z 20 świec – tam najczęściej czeka opór\./g, 'Entry near the top of the 20-candle range – that is where resistance usually sits.');
add(/Wejście przy dołku zakresu z 20 świec – tam najczęściej czeka wsparcie\./g, 'Entry near the bottom of the 20-candle range – that is where support usually sits.');
add(/W świecy wyjścia wolumen był ([\d,]+)× wyższy niż zwykle – ktoś mocno (sprzedawał|kupował)\./g,
  (m, a, b) => `Volume in the exit candle was ${a}× higher than usual – someone was ${b === 'sprzedawał' ? 'selling' : 'buying'} hard.`);
add(/Czas minął: przez ([\d,]+) godz\. cena nie doszła ani do celu, ani do stopu – ruch był za słaby\./g, 'Time ran out: for $1h price reached neither the target nor the stop – the move was too weak.');
add(/BTC w tym czasie prawie stał \(([^)]+)\), więc to był ruch samego (\S+), a nie całego rynku\./g, 'BTC barely moved in that time ($1), so it was a move of $2 alone, not the whole market.');
add(/Brak jednej wyraźnej przyczyny – zwykły ruch przeciwny, który mieści się w statystyce\./g, 'No single clear cause – a normal adverse move that fits the statistics.');
add(/Co to znaczy: przy szansie ok\. (\d+)% model przegrywa średnio (\d+) z 10 wejść\. Pojedyncza strata to nie błąd, dopóki straty są małe \(−1R\), a wygrane 2× większe\./g,
  'What it means: at about a $1% chance the model loses on average $2 out of 10 entries. A single loss is not a mistake as long as losses stay small (−1R) and wins are 2× bigger.');

// ---------- podpisy wykresów (chartCaption, status, sub, checks) ----------
add(/zlecenie z limitem – czeka na lepszą cenę/g, 'limit order – waiting for a better price');
add(/WEJŚCIE – wybicie potwierdzone/g, 'ENTRY – breakout confirmed'); add(/WEJŚCIE – wybicie już nastąpiło/g, 'ENTRY – breakout already happened');
add(/WEJŚCIE od razu – czeka na potwierdzenie 3 godz\./g, 'ENTRY now – waiting 3h for confirmation');
add(/WEJŚCIE/g, 'ENTRY'); add(/czeka na wybicie/g, 'waiting for breakout');
add(/model (\d+)% · przewaga \+(\d+) pkt · konto /g, 'model $1% · edge +$2 pts · account ');
add(/\(to samo wejście\)/g, '(same entry)');
add(/OKX Europe(?! bot)/g, 'OKX Europe');
add(/ · wyjście (\d)/g, ' · exit $1'); add(/^wejście (\d)/gm, 'entry $1');

add(/ · cel (\d)/g, ' · target $1'); add(/^cel (\d)/gm, 'target $1'); add(/wybicie (\d)/g, 'breakout $1'); add(/^konto /gm, 'account ');
add(/ \(już nastąpiło\)/g, ' (already happened)');
// ---------- dziennik / powiadomienia (buildNotice) ----------
add(/TradingJam bot \(na sucho\)/g, 'TradingJam bot (paper trading)');
add(/^Salda: /gm, 'Balances: ');
add(/otwarto (\S+) (LONG|SHORT) \(/g, 'opened $1 $2 (');
add(/kopia \+ ciągnięcie zysku/g, 'copy + trailing profit'); add(/kopia aplikacji 2:1/g, 'app copy 2:1');
add(/ \(zlecenie z limitem\)/g, ' (limit order)');
add(/zamknięto (\S+) (LONG|SHORT) \(/g, 'closed $1 $2 (');
add(/\(ciągnięty stop\)/g, '(trailing stop)'); add(/\(stop\)/g, '(stop)'); add(/\(cel\)/g, '(target)');
add(/czas minął \(niepełne dane\)/g, 'time ran out (incomplete data)'); add(/czas minął/g, 'time ran out');
add(/ciągnięty stop/g, 'trailing stop');
add(/zlecenie z limitem (\S+) (LONG|SHORT) po (\S+) \(cena teraz (\S+), /g, 'limit order $1 $2 at $3 (price now $4, ');
add(/zlecenie z limitem (\S+) (LONG|SHORT) po (\S+) wygasło – cena nie wróciła/g, 'limit order $1 $2 at $3 expired – price did not come back');
add(/zlecenie (\S+) (LONG|SHORT) anulowane – cena przeskoczyła stop/g, 'order $1 $2 cancelled – price jumped past the stop');
add(/zlecenie (\S+) (LONG|SHORT) wykonane, ale pominięte: /g, 'order $1 $2 filled but skipped: ');
add(/pominięto (\S+) (LONG|SHORT) /g, 'skipped $1 $2 ');
add(/, ważne (\d+) godz\./g, ', valid $1h');
add(/dzienny limit straty \(−(\d+)% equity\) – brak nowych wejść do końca dnia/g, 'daily loss limit (−$1% equity) – no new entries until end of day');
add(/TRYB OBSERWACJI: /g, 'OBSERVATION MODE: '); add(/ – brak nowych wejść do ręcznego wznowienia/g, ' – no new entries until manually resumed');
add(/wznowiono handel \(ręcznie\)/g, 'trading resumed (manually)');
// powody pominięcia
add(/już (\d+) nowe pozycje (LONG|SHORT) w tej godzinie \(limit korelacji\)/g, 'already $1 new $2 positions this hour (correlation limit)');
add(/cel przy oporze (\S+) przetestowanym 2× \(podwójny szczyt\)/g, 'target at resistance $1 tested twice (double top)');
add(/cel przy wsparciu (\S+) przetestowanym 2× \(podwójny dołek\)/g, 'target at support $1 tested twice (double bottom)');
for (const [pl, en] of [['już ma otwartą pozycję na tym coinie', 'already has a position on this coin'], ['już otwarta pozycja na coinie', 'already has a position on this coin'],
  ['maks. liczba pozycji', 'max number of positions'], ['cena już doszła do celu', 'price already reached the target'], ['cena już za stopem', 'price already past the stop'],
  ['limit łącznego ryzyka', 'total risk limit'], ['limit dźwigni', 'leverage limit'], ['dzienny limit straty', 'daily loss limit'], ['za szeroki spread', 'spread too wide'],
  ['mały obrót', 'low volume'], ['cena uciekła od sygnału', 'price ran away from the signal'], ['cena poza celem/stopem', 'price outside target/stop'],
  ['nieaktualne wyniki skanu', 'stale scan results'], ['zła wielkość pozycji', 'bad position size'], ['zły cel/stop', 'bad target/stop'], ['zły kierunek', 'bad direction'],
  ['brak ceny', 'no price'], ['brak coina na ', 'coin not listed on '], ['czeka zlecenie z limitem', 'limit order pending'], ['przerwa po poprzedniej pozycji', 'cool-down after previous position'],
  ['tryb obserwacji', 'observation mode'], ['brak świec', 'no candles'], ['za mało świec', 'not enough candles'], ['stary sygnał trendu', 'old trend signal']]) add(new RegExp(pl.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'g'), en);
// horyzonty i drobne słowa
add(/ po (\d)/g, ' at $1'); add(/ – (?=[a-z])/g, ' – ');
add(/24 godz\./g, '24h'); add(/3 dni/g, '3 days'); add(/14 dni/g, '14 days');
add(/\bstop na wejście\b/g, 'stop to entry');
add(/(\d) godz\./g, '$1h');
// liczby: przecinek dziesiętny → kropka (tylko między cyframi bez spacji)
add(/(\d),(\d)/g, '$1.$2');

function en(text) {
  if (!text) return text;
  let s = String(text);
  for (const [re, to] of R) s = s.replace(re, to);
  return s;
}
module.exports = { en };

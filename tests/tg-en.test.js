const test = require('node:test'); const assert = require('node:assert');
const { en } = require('../bot/tg-en.js');
test('kanał EN: typowe wiadomości bez polskich znaków', () => {
  const samples = [
    'otwarto SYRUP SHORT (24 godz., kopia + ciągnięcie zysku) po 0.07290 (zlecenie z limitem) – zlecenie na oporze 0.07310 (szczyt z ostatnich 12 godz.) zamiast od razu po 0.07290 – stop bliżej, cel 2:1 od nowego wejścia',
    'zamknięto BAT SHORT (ciągnięty stop) +74.20 USDT',
    'pominięto WAL SHORT (24 godz.): już 2 nowe pozycje SHORT w tej godzinie (limit korelacji)',
    'zlecenie z limitem MANA LONG po 0.2100 wygasło – cena nie wróciła',
    'Po dojściu do celu bot nie zamyka: stop idzie 1R za ceną i ciągnie zysk. Najpóźniej zamknie 04.12, 16:00.',
  ];
  for (const s of samples) assert.doesNotMatch(en(s), /[ąćęłńóśźż]/, en(s));
  assert.match(en('Plan: wejście 1.00 · stop 0.98 (−2,0%) · cel 1.04 (+4,0%).'), /target 1\.04 \(\+4\.0%\)/);
});

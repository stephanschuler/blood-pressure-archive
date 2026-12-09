import assert from 'node:assert/strict';
import { test } from 'node:test';

import { viaButton, viaEdges } from '../src/erkennung/display';
import { displays, readCells, readClassified, readPhoto, readValues } from '../src/erkennung/messwerte';
import { BLANK, cells, fromBytes } from '../src/erkennung/ziffernleser';
import { decode, measures } from '../src/erkennung/segments';
import { szene } from './szene';

const NICHTS = { values: [null, null, null], uncertain: [false, false, false] };
const OK: ['read', 'read'] = ['read', 'read'];
const lesen = (d: ReturnType<typeof viaEdges>) => (d ? decode(measures(d)) : null);

test('Taste und Ränder lesen dasselbe: Werte ohne Unsicherheit', () => {
  const s = szene(900, 1200, [{ werte: [99, 60, 48], links: 250, oben: 350 }], 1);
  assert.deepEqual(lesen(viaButton(s)), [99, 60, 48]);
  assert.deepEqual(lesen(viaEdges(s)), [99, 60, 48]);
  assert.deepEqual(readValues(s), { values: [99, 60, 48], uncertain: [false, false, false], paths: OK });
});

test('Tastenweg hebt die Neigung auf, in beide Richtungen', () => {
  for (const winkel of [-8, -4, 4, 8]) {
    assert.deepEqual(lesen(viaButton(szene(900, 1200, [{ werte: [128, 85, 64], links: 250, oben: 350 }], winkel))), [128, 85, 64], `${winkel}°`);
  }
});

test('ohne Taste genügt der Weg über die Ränder, auch gedreht', () => {
  const s = szene(900, 1200, [{ werte: [173, 109, 68], links: 250, oben: 350, taste: false }], 4);
  assert.equal(viaButton(s), null);
  assert.deepEqual(readValues(s), { values: [173, 109, 68], uncertain: [false, false, false], paths: ['none', 'read'] });
});

test('widersprechen sich die Wege, gilt keiner', () => {
  // Taste am Gerät links; die Ränder wählen das Display mit den meisten Ziffern, rechts
  const s = szene(1500, 1000, [{ werte: [99, 60, 48], links: 150, oben: 300 }, { werte: [173, 109, 68], links: 900, oben: 300, taste: false }]);
  assert.deepEqual(lesen(viaButton(s)), [99, 60, 48]);
  assert.deepEqual(lesen(viaEdges(s)), [173, 109, 68]);
  assert.deepEqual(readValues(s), { ...NICHTS, paths: OK });
});

test('ohne Gerät: nichts gelesen', () => {
  assert.deepEqual(readValues(szene(900, 1200, [])), { ...NICHTS, paths: ['none', 'none'] });
});

test('Netz je Weg: ein Weg genügt, Widerspruch liest nichts, unsicher unter 0,8 im Feld', () => {
  const weg = (klassen: string, sicher = [1, 1, 1, 1, 1, 1, 1, 1]) =>
    ({ classes: [...klassen].map((character) => (character === ' ' ? BLANK : Number(character))), confidence: sicher });
  assert.deepEqual(readClassified([weg('128 8564'), null]), { values: [128, 85, 64], uncertain: [false, false, false] });
  assert.deepEqual(readClassified([weg('128 8564'), weg('128 8565')]), NICHTS);
  assert.deepEqual(readClassified([weg('128 85 4'), weg('128 8564')]), { values: [128, 85, 64], uncertain: [false, false, false] });
  // DIA nur auf einem Weg sicher: sicher; PUL auf keinem: unsicher
  assert.deepEqual(readClassified([weg('128 8564', [1, 1, 1, 1, 0.7, 1, 0.5, 1]), weg('128 8564', [1, 1, 1, 1, 1, 1, 1, 0.79])]),
    { values: [128, 85, 64], uncertain: [false, false, true] });
});

test('App: ohne Netz klassisch, mit Netz der Ziffernleser; Gewichte je id nur einmal geladen', () => {
  const bild = szene(900, 1200, [{ werte: [128, 85, 64], links: 250, oben: 350 }], 1);
  assert.deepEqual(readPhoto(bild, null), readValues(bild));
  const nullen = new Uint8Array(4 * (1 + 122379));
  nullen[0] = 1;
  const mitNetz = readCells(fromBytes(nullen), displays(bild).map((display) => display && cells(display)));
  assert.deepEqual(readPhoto(bild, { id: 1, gewichte: nullen }), mitNetz);
  assert.deepEqual(readPhoto(bild, { id: 1, gewichte: new Uint8Array(0) }), mitNetz);
  assert.throws(() => readPhoto(bild, { id: 2, gewichte: new Uint8Array(0) }), /expected/);
});

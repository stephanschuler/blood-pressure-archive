import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encode } from 'jpeg-js';

import type { Reading } from '../src/erkennung/messwerte';
import { PATCH, fromBytes, toBytes } from '../src/erkennung/ziffernleser';
import { createModel, lokal, random, toNetz } from '../training/training';
import type { Foto } from '../trainingsseite/fotos';
import { trainieren, vorbereiten, zaehlen, zurueckgehalten, type Helfer, type Vorbereitet } from '../trainingsseite/lernen';
import { szene } from './szene';

test('Testsatz: dieselben Fotos bei jedem Aufruf, etwa 20 %', () => {
  const zeiten = Array.from({ length: 2000 }, (_, i) => new Date(Date.UTC(2026, 0, 1) + i * 3_600_000 * 7.3).toISOString());
  const anteil = zeiten.filter(zurueckgehalten).length / zeiten.length;
  assert.ok(anteil > 0.17 && anteil < 0.23, `${anteil}`);
  assert.deepEqual(zeiten.map(zurueckgehalten), zeiten.map(zurueckgehalten));
});

test('Zählung wie auswertung_ts.py: still falsch nur ohne „unsicher“ am falschen Feld', () => {
  const lesung = (values: Reading['values'], uncertain: Reading['uncertain'] = [false, false, false]): Reading => ({ values, uncertain });
  const soll: [number, number, number] = [120, 80, 60];
  assert.deepEqual(zaehlen([
    lesung([120, 80, 60]), lesung([null, null, null]), lesung([121, 80, 60]), lesung([121, 80, 60], [true, false, false]),
    lesung([121, 80, 60], [false, true, false]),
  ], Array(5).fill(soll)), { gelesen: 4, richtig: 1, falsch: 3, stillFalsch: 2 });
});

test('vorbereiten: klassisch gelesen und acht Ziffernfelder je Weg aus dem JPEG', () => {
  const bild = szene(900, 1200, [{ werte: [128, 85, 64], links: 250, oben: 350 }], 1);
  const rgba = new Uint8Array(bild.w * bild.h * 4).fill(255);
  for (let i = 0; i < bild.w * bild.h; i++) rgba.set(bild.data.subarray(i * 3, i * 3 + 3), i * 4);
  const vorbereitet = vorbereiten(new Uint8Array(encode({ width: bild.w, height: bild.h, data: rgba }, 95).data));
  assert.deepEqual(vorbereitet.klassisch.values, [128, 85, 64]);
  assert.deepEqual(vorbereitet.zellen.map((wegZellen) => wegZellen?.length), [8 * PATCH, 8 * PATCH]);
});

test('trainieren: Fotos ohne Werte fallen heraus, Testsatz nie gelernt, Kennzahlen für klassisch, aktiv und neu', async () => {
  const index: Foto[] = Array.from({ length: 30 }, (_, i) => ({
    id: i + 1, zeit: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), sys: i === 29 ? null : 120, dia: 80, puls: 60, size: 1,
  }));
  const nextRandom = random(3), feld = () => Uint8Array.from({ length: 8 * PATCH }, () => nextRandom() * 255);
  const klassisch: Reading = { values: [120, 80, 60], uncertain: [false, false, false] };
  const vorbereitet: number[] = [], geladen: number[] = [];
  const helfer = (): Helfer => {
    let rechne: Helfer['rechne'];
    return {
      vorbereiten: async (jpeg) => (vorbereitet.push(Number(await jpeg.text())), { klassisch, zellen: [feld(), null] } as Vorbereitet),
      laden: async (patches, targets) => (geladen.push(targets.length), void (rechne = lokal(patches, targets))),
      rechne: (auftrag) => rechne(auftrag),
    };
  };
  const aktiv = { id: 7, netz: fromBytes(toBytes(toNetz(createModel(random(1))))) };
  const ergebnis = await trainieren({ index, lesen: async (id) => new Blob([String(id)]), helfer: [helfer(), helfer()], aktiv, seed: 0, epochs: 1 });

  const mitWerten = index.slice(0, 29), test = mitWerten.filter((foto) => zurueckgehalten(foto.zeit));
  assert.ok(test.length > 0 && test.length < 29);
  assert.deepEqual(vorbereitet.sort((first, second) => first - second), mitWerten.map((foto) => foto.id));
  assert.equal(ergebnis.lernfotos, 29 - test.length);
  assert.ok(Object.values(ergebnis.milliseconds).every((duration) => duration >= 0));
  assert.deepEqual(geladen, [8 * ergebnis.lernfotos, 8 * ergebnis.lernfotos]);
  const { kennzahlen, bis } = ergebnis.begleit;
  assert.equal(bis, 30);
  assert.equal(kennzahlen.fotos, test.length);
  assert.deepEqual(kennzahlen.klassisch, { gelesen: test.length, richtig: test.length, falsch: 0, stillFalsch: 0 });
  assert.equal(kennzahlen.aktiv?.id, 7);
  assert.equal(toBytes(ergebnis.netz).length, 489_520);
});

test('trainieren mit gpu: trainiert dort mit den Feldern der Lernfotos, Helfer bereiten nur vor', async () => {
  const index: Foto[] = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, zeit: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), sys: 120, dia: 80, puls: 60, size: 1 }));
  const klassisch: Reading = { values: [120, 80, 60], uncertain: [false, false, false] };
  const helfer: Helfer = {
    vorbereiten: async () => ({ klassisch, zellen: [new Uint8Array(8 * PATCH), null] }),
    laden: async () => assert.fail('laden'),
    rechne: async () => assert.fail('rechne'),
  };
  const aufrufe: { felder: number; seed: number; epochs: number }[] = [], verlauf: string[] = [];
  const ergebnis = await trainieren({
    index, lesen: async () => new Blob(), helfer: [helfer], aktiv: null, seed: 9, epochs: 2, fortschritt: (text) => verlauf.push(text),
    gpu: async (patches, targets, seed, { epochs, onEpoch }) => {
      assert.equal(patches.length, targets.length * PATCH);
      aufrufe.push({ felder: targets.length, seed, epochs });
      onEpoch(0, 1.5);
      return createModel(random(seed));
    },
  });
  assert.deepEqual(aufrufe, [{ felder: 8 * ergebnis.lernfotos, seed: 9, epochs: 2 }]);
  assert.ok(verlauf.some((text) => text.startsWith('Epoche 1 von 2, Verlust 1.500')));
  assert.equal(ergebnis.felder, 8 * ergebnis.lernfotos);
  assert.ok(ergebnis.milliseconds.training >= 0);
});

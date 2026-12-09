import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Netz } from '../src/datenbank';
import { FORMAT } from '../src/erkennung/ziffernleser';
import { KOPFZEILE, regelVerletzt, vorschlag, type Kennzahlen, type Zaehlung } from '../src/netze';
import { holen, senden, testBegleitdaten } from '../trainingsseite/netze';

/** Format 1, alle Gewichte 0: 122.379 Floats nach der Version. */
function gewichte(format = FORMAT, laenge = 489_520) {
  const bytes = new Uint8Array(laenge);
  new DataView(bytes.buffer).setUint32(0, format, true);
  return bytes;
}
const zaehlung = (gelesen: number, stillFalsch: number): Zaehlung => ({ gelesen, richtig: gelesen - stillFalsch, falsch: stillFalsch, stillFalsch });
const kennzahlen = (neu: Zaehlung, aktiv: Kennzahlen['aktiv'] = null): Kennzahlen => ({ fotos: 100, klassisch: zaehlung(90, 2), aktiv, neu });
const kopf = (gemessen: Kennzahlen) => JSON.stringify({ zeit: '2026-12-04T10:00:00.000Z', bis: 42, kennzahlen: gemessen });
const netz = (id: number, aktiv: boolean): Netz => ({ id, art: 'leser', zeit: '2026-12-01T10:00:00.000Z', bis: 7, kennzahlen: {}, app: 'x', format: 1, aktiv });

test('vorschlag: Gewichte und Begleitdaten werden Eintrag, Format aus der App', () => {
  const nullen = gewichte();
  assert.deepEqual(vorschlag('leser', nullen, kopf(kennzahlen(zaehlung(95, 1))), '0.0.1-abc'),
    { art: 'leser', zeit: '2026-12-04T10:00:00.000Z', bis: 42, kennzahlen: kennzahlen(zaehlung(95, 1)), app: '0.0.1-abc', format: FORMAT, gewichte: nullen });
});

test('vorschlag: kaputte Gewichte oder Begleitdaten werfen', () => {
  const gueltigerKopf = kopf(kennzahlen(zaehlung(95, 1)));
  assert.throws(() => vorschlag('leser', gewichte(FORMAT, 1000), gueltigerKopf, 'x'), /expected 489520 bytes/);
  assert.throws(() => vorschlag('leser', gewichte(2), gueltigerKopf, 'x'), /unsupported format 2/);
  assert.throws(() => vorschlag('leser', gewichte(), undefined, 'x'), /missing/);
  assert.throws(() => vorschlag('leser', gewichte(), '{', 'x'), SyntaxError);
  for (const kaputt of [
    { zeit: 'gestern', bis: 1, kennzahlen: kennzahlen(zaehlung(95, 1)) },
    { zeit: '2026-12-04T10:00:00Z', bis: -1, kennzahlen: kennzahlen(zaehlung(95, 1)) },
    { zeit: '2026-12-04T10:00:00Z', bis: 1, kennzahlen: { ...kennzahlen(zaehlung(95, 1)), neu: { gelesen: 1 } } },
    { zeit: '2026-12-04T10:00:00Z', bis: 1, kennzahlen: kennzahlen(zaehlung(95, 1), { ...zaehlung(90, 2) } as Kennzahlen['aktiv']) },
  ]) assert.throws(() => vorschlag('leser', gewichte(), JSON.stringify(kaputt), 'x'), /malformed/, JSON.stringify(kaputt));
});

test('Regel ohne aktives Netz: gegen klassisch, still falsch zuerst, dann gelesen', () => {
  assert.equal(regelVerletzt(kennzahlen(zaehlung(80, 1)), null), 'Liest weniger als das klassische Lesen: 80 statt 90.');
  assert.equal(regelVerletzt(kennzahlen(zaehlung(90, 2)), null), null);
  assert.equal(regelVerletzt(kennzahlen(zaehlung(89, 2)), null), 'Liest weniger als das klassische Lesen: 89 statt 90.');
  assert.equal(regelVerletzt(kennzahlen(zaehlung(99, 3)), null), 'Mehr still falsch als das klassische Lesen: 3 statt 2.');
});

test('Regel mit aktivem Netz: gegen dessen Kennzahlen, nur wenn dagegen gemessen', () => {
  const aktiv = { id: 5, ...zaehlung(95, 0) };
  assert.equal(regelVerletzt(kennzahlen(zaehlung(95, 0), aktiv), 5), null);
  assert.equal(regelVerletzt(kennzahlen(zaehlung(94, 0), aktiv), 5), 'Liest weniger als das aktive Netz: 94 statt 95.');
  assert.equal(regelVerletzt(kennzahlen(zaehlung(99, 1), aktiv), 5), 'Mehr still falsch als das aktive Netz: 1 statt 0.');
  assert.equal(regelVerletzt(kennzahlen(zaehlung(99, 0), aktiv), 6), 'Gemessen gegen ein anderes Netz als das aktive.');
  assert.equal(regelVerletzt(kennzahlen(zaehlung(99, 0)), 6), 'Gemessen gegen ein anderes Netz als das aktive.');
  // inzwischen klassisch geschaltet: Vergleich mit klassisch
  assert.equal(regelVerletzt(kennzahlen(zaehlung(99, 0), aktiv), null), null);
});

test('Testnetz der Seite: „besser“ erfüllt die Regel, „schlechter“ nicht, mit und ohne aktives Netz', () => {
  for (const aktiv of [null, netz(3, true)]) {
    assert.equal(regelVerletzt(testBegleitdaten(aktiv, true).kennzahlen, aktiv?.id ?? null), null);
    assert.match(regelVerletzt(testBegleitdaten(aktiv, false).kennzahlen, aktiv?.id ?? null)!, /still falsch/);
    assert.equal(testBegleitdaten(aktiv, true).bis, 0);
  }
});

type Aufruf = { pfad: string; init?: RequestInit };
function handy(antworten: Record<string, () => Response>) {
  const aufrufe: Aufruf[] = [];
  const abruf = (async (pfad: string, init?: RequestInit) => {
    aufrufe.push({ pfad, init });
    return antworten[`${init?.method ?? 'GET'} ${pfad}`]?.() ?? new Response(null, { status: 404 });
  }) as typeof fetch;
  return { abruf, aufrufe };
}

test('senden: Gewichte als Körper, Begleitdaten in der Kopfzeile, die das Handy parst', async () => {
  const { abruf, aufrufe } = handy({ 'PUT /netze/leser': () => Response.json({ grund: null }, { status: 202 }) });
  const nullen = gewichte();
  const begleitdaten = testBegleitdaten(null, true);
  assert.deepEqual(await senden(abruf, 'leser', nullen, begleitdaten), { grund: null });
  const { init } = aufrufe[0];
  assert.equal(init!.body, nullen);
  const eintrag = vorschlag('leser', nullen, (init!.headers as Record<string, string>)[KOPFZEILE], 'x');
  assert.deepEqual(eintrag.kennzahlen, begleitdaten.kennzahlen);
});

test('senden: Ablehnung des Handys wird Fehler mit Text', async () => {
  const { abruf } = handy({ 'PUT /netze/leser': () => Response.json({ fehler: 'weights: unsupported format 2' }, { status: 422 }) });
  await assert.rejects(senden(abruf, 'leser', gewichte(2), testBegleitdaten(null, true)), /HTTP 422 .*unsupported format 2/);
});

test('holen: ohne aktives Netz keine Gewichte, sonst geprüft', async () => {
  const ohne = handy({ 'GET /netze/leser': () => Response.json([netz(2, false)]) });
  assert.deepEqual(await holen(ohne.abruf, 'leser'), { netze: [netz(2, false)], aktiv: null });
  assert.equal(ohne.aufrufe.length, 1);

  const nullen = gewichte();
  const mit = handy({ 'GET /netze/leser': () => Response.json([netz(3, true), netz(2, false)]), 'GET /netze/leser/aktiv': () => new Response(nullen) });
  const { aktiv } = await holen(mit.abruf, 'leser');
  assert.equal(aktiv!.netz.id, 3);
  assert.deepEqual(aktiv!.gewichte, nullen);

  const kaputt = handy({ 'GET /netze/leser': () => Response.json([netz(3, true)]), 'GET /netze/leser/aktiv': () => new Response(nullen.slice(0, 8)) });
  await assert.rejects(holen(kaputt.abruf, 'leser'), /expected 489520 bytes/);
});

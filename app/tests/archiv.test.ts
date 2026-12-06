import assert from 'node:assert/strict';
import { test } from 'node:test';

import { KOPFZEILE, parseBegleitdaten, werteWaehlen, type Begleitdaten } from '../src/archiv';
import { hochladen, tabellenLesen } from '../trainingsseite/archiv';

const begleitdaten = (werte?: Begleitdaten['werte']): Begleitdaten => ({ datei: 'a.jpg', nr: 1, gesamt: 2, ...(werte !== undefined && { werte }) });

test('parseBegleitdaten: gültig mit, ohne und mit leeren Werten; sonst wirft es', () => {
  for (const kopf of [begleitdaten(), begleitdaten([128, 85, 64]), begleitdaten(null)]) assert.deepEqual(parseBegleitdaten(JSON.stringify(kopf)), kopf);
  assert.throws(() => parseBegleitdaten(undefined), /missing/);
  for (const kopf of [
    { ...begleitdaten(), datei: '../a.jpg' }, { ...begleitdaten(), nr: 3 }, { ...begleitdaten(), nr: 0 },
    begleitdaten([128, 85] as never), begleitdaten([128, 85, '64'] as never),
  ])
    assert.throws(() => parseBegleitdaten(JSON.stringify(kopf)), /malformed/);
});

test('werteWaehlen: Tabelle vor Messpunkt, unlesbar ohne Werte, sonst genau ein Messpunkt', () => {
  const messpunkt = (sys: number) => ({ sys, dia: 80, puls: 60 });
  assert.deepEqual(werteWaehlen(begleitdaten([128, 85, 64]), [messpunkt(120)]), { werte: [128, 85, 64], quelle: 'tabelle' });
  assert.deepEqual(werteWaehlen(begleitdaten(null), [messpunkt(120)]), { werte: null, quelle: 'unlesbar' });
  assert.deepEqual(werteWaehlen(begleitdaten(), [messpunkt(120)]), { werte: [120, 80, 60], quelle: 'messpunkt' });
  assert.deepEqual(werteWaehlen(begleitdaten(), [messpunkt(120), messpunkt(130)]), { werte: null, quelle: 'keine' });
  assert.deepEqual(werteWaehlen(begleitdaten(), []), { werte: null, quelle: 'keine' });
});

test('tabellenLesen: spätere Tabelle geht vor, unlesbar ist null, unvollständige Zeile fehlt', () => {
  const labels = tabellenLesen([
    'datei,sys,dia,puls\r\na.jpg,120,80,60\r\nb.jpg,121,81,61\r\n',
    'datei,geraet,sys,dia,puls,unlesbar\na.jpg,x,130,85,70,False\nb.jpg,x,,,,True\nc.jpg,x,140,,,False\n',
  ]);
  assert.deepEqual([...labels], [['a.jpg', [130, 85, 70]], ['b.jpg', null]]);
  assert.throws(() => tabellenLesen(['name,wert\nx,1']), /without columns/);
});

/** Handy mit schon hochgeladenen `vorhanden`; antwortet je Datei aus `status`, sonst 201. */
function handy(vorhanden: string[], status: Record<string, number> = {}) {
  const puts: { kopf: Begleitdaten; bytes: number; typ: string | null }[] = [];
  const holen = (async (pfad: string, init?: RequestInit) => {
    if (!init) return Response.json(vorhanden);
    const headers = new Headers(init.headers);
    const kopf = parseBegleitdaten(headers.get(KOPFZEILE)!);
    puts.push({ kopf, bytes: (init.body as Blob).size, typ: headers.get('content-type') });
    const statusCode = status[kopf.datei] ?? 201;
    return statusCode === 422 ? Response.json({ fehler: 'no EXIF time' }, { status: statusCode })
      : statusCode === 500 ? new Response('kaputt', { status: statusCode })
      : Response.json(statusCode === 201 ? { quelle: kopf.werte === undefined ? 'keine' : 'tabelle' } : { schonDa: true }, { status: statusCode });
  }) as typeof fetch;
  return { holen, puts };
}
const datei = (name: string) => new File([new Uint8Array(name.length)], name);

test('hochladen: nur fehlende JPEGs, nach Namen, höchstens max; Werte nur, wo die Tabelle sie hat', async () => {
  const { holen, puts } = handy(['b.jpg']);
  const stand: string[] = [];
  const bilanz = await hochladen(holen, ['d.JPG', 'b.jpg', 'notiz.txt', 'a.jpg', 'c.jpeg'].map(datei), new Map([['a.jpg', [120, 80, 60]], ['c.jpeg', null]]), 2,
    (hochgeladen, gesamt) => stand.push(`${hochgeladen}/${gesamt}`));
  assert.deepEqual(puts, [
    { kopf: { datei: 'a.jpg', nr: 1, gesamt: 2, werte: [120, 80, 60] }, bytes: 5, typ: 'image/jpeg' },
    { kopf: { datei: 'c.jpeg', nr: 2, gesamt: 2, werte: null }, bytes: 6, typ: 'image/jpeg' },
  ]);
  assert.deepEqual(stand, ['1/2', '2/2']);
  assert.deepEqual(bilanz, { tabelle: 2, unlesbar: 0, messpunkt: 0, keine: 0, schonDa: 1, abgelehnt: [], offen: 1 });
});

test('hochladen: 422 überspringt, 200 zählt als schon da, anderer Fehler bricht ab', async () => {
  const { holen } = handy([], { 'a.jpg': 422, 'b.jpg': 200 });
  assert.deepEqual(await hochladen(holen, ['a.jpg', 'b.jpg', 'c.jpg'].map(datei), new Map()),
    { tabelle: 0, unlesbar: 0, messpunkt: 0, keine: 1, schonDa: 1, abgelehnt: ['a.jpg: no EXIF time'], offen: 0 });
  const kaputt = handy([], { 'b.jpg': 500 });
  await assert.rejects(hochladen(kaputt.holen, ['a.jpg', 'b.jpg', 'c.jpg'].map(datei), new Map()), /b\.jpg: HTTP 500 kaputt/);
  assert.deepEqual(kaputt.puts.map((put) => put.kopf.datei), ['a.jpg', 'b.jpg']);
});

test('hochladen: Dateiname außerhalb von Latin-1 kommt als gültiges JSON an', async () => {
  const { holen, puts } = handy([]);
  await hochladen(holen, [datei('Blutdruck – März.jpg')], new Map());
  assert.equal(puts[0].kopf.datei, 'Blutdruck – März.jpg');
});

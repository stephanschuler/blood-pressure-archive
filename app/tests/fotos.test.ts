import assert from 'node:assert/strict';
import { test } from 'node:test';

import { abgleichen, type Ablage, type Foto } from '../trainingsseite/fotos';

const jpeg = (id: number) => new Uint8Array(100 + id).fill(id);
const foto = (id: number): Foto => ({ id, zeit: `2026-01-0${id}T08:00:00Z`, sys: 120, dia: 80, puls: 60, size: 100 + id });

/** Handy mit `ids`, Stapel zu höchstens `stapel` Fotos ab `ab`; `teil` darf einen Teil verfälschen. */
function handy(ids: number[], stapel = 2, teil = (id: number, form: FormData) => form.append(String(id), new Blob([jpeg(id)]))) {
  const pfade: string[] = [];
  const holen = (async (pfad: string) => {
    pfade.push(pfad);
    if (pfad === '/fotos/index') return Response.json(ids.map(foto));
    const ab = Number(/^\/fotos\/batch\?ab=(\d+)$/.exec(pfad)![1]);
    const form = new FormData();
    ids.filter((id) => id >= ab).slice(0, stapel).forEach((id) => teil(id, form));
    return new Response(form);
  }) as typeof fetch;
  return { holen, pfade };
}

function speicher(start: number[] = []) {
  const inhalt = new Map<number, Uint8Array<ArrayBuffer>>(start.map((id) => [id, jpeg(id)]));
  const ablage: Ablage = {
    ids: async () => [...inhalt.keys()],
    schreiben: async (id, blob) => void inhalt.set(id, new Uint8Array(await blob.arrayBuffer())),
    loeschen: async (id) => void inhalt.delete(id),
    lesen: async (id) => new Blob([inhalt.get(id)!]),
  };
  return { inhalt, ablage };
}

test('leere Ablage: holt alle Fotos stapelweise, Bytes unverändert', async () => {
  const { holen, pfade } = handy([1, 2, 3, 5, 8]);
  const { inhalt, ablage } = speicher();
  const stand: string[] = [];
  const abgleich = await abgleichen(holen, ablage, (geladen, gesamt) => stand.push(`${geladen}/${gesamt}`));
  assert.deepEqual(pfade, ['/fotos/index', '/fotos/batch?ab=1', '/fotos/batch?ab=3', '/fotos/batch?ab=8']);
  assert.deepEqual(stand, ['2/5', '4/5', '5/5']);
  assert.deepEqual([...inhalt.keys()].sort((first, second) => first - second), [1, 2, 3, 5, 8]);
  for (const [id, bytes] of inhalt) assert.deepEqual(bytes, jpeg(id));
  assert.deepEqual({ ...abgleich, index: abgleich.index.length }, { index: 5, geladen: 5, bytes: 5 * 100 + 19, entfernt: 0 });
});

test('alles vorhanden: nur der Index', async () => {
  const { holen, pfade } = handy([1, 2]);
  const abgleich = await abgleichen(holen, speicher([1, 2]).ablage);
  assert.deepEqual(pfade, ['/fotos/index']);
  assert.equal(abgleich.geladen, 0);
});

test('nur Neues und Lücken; was das Handy nicht mehr hat, fliegt hinaus', async () => {
  const { holen, pfade } = handy([1, 2, 3, 4, 6], 3);
  const { inhalt, ablage } = speicher([1, 3, 4, 5]);
  const abgleich = await abgleichen(holen, ablage);
  assert.deepEqual(pfade, ['/fotos/index', '/fotos/batch?ab=2', '/fotos/batch?ab=6']);
  assert.deepEqual([...inhalt.keys()].sort((first, second) => first - second), [1, 2, 3, 4, 6]);
  assert.equal(inhalt.get(6)!.length, 106);
  assert.deepEqual([abgleich.geladen, abgleich.entfernt], [2, 1]);
});

test('Teil ohne Dateinamen kommt als Text an: Abbruch statt kaputter Bytes', async () => {
  const { holen } = handy([1], 2, (id, form) => form.append(String(id), 'x'.repeat(101)));
  await assert.rejects(abgleichen(holen, speicher().ablage), /part 1 arrived as text/);
});

test('Größe weicht vom Index ab: Abbruch', async () => {
  const { holen } = handy([1], 2, (id, form) => form.append(String(id), new Blob([new Uint8Array(5)])));
  await assert.rejects(abgleichen(holen, speicher().ablage), /photo 1 has 5 bytes, index says 101/);
});

test('Stapel ohne fehlendes Foto: Abbruch statt Endlosschleife', async () => {
  const { holen } = handy([1], 2, () => {});
  await assert.rejects(abgleichen(holen, speicher().ablage), /no missing photo/);
});

test('Status außer 200: Abbruch mit Pfad', async () => {
  const holen = (async () => new Response(null, { status: 403 })) as typeof fetch;
  await assert.rejects(abgleichen(holen, speicher().ablage), /\/fotos\/index: HTTP 403/);
});

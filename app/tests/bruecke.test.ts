import assert from 'node:assert/strict';
import { test } from 'node:test';

import { beantworten, type Anfrage, type Route } from '../src/bruecke';

const anfrage = (method: string, path: string): Anfrage => ({ id: '1', method, path, query: null, headers: {}, datei: 'file:///cache/anfrage.tmp' });
const ROUTEN: Route[] = [
  { method: 'GET', path: /\/netze\/(\w+)/, handle: (_, [, art]) => ({ status: 200, json: { art } }) },
  { method: 'PUT', path: /\/echo/, handle: ({ datei }) => ({ status: 201, datei: datei! }) },
  { method: 'GET', path: /\/leer/, handle: () => ({ status: 204 }) },
  { method: 'GET', path: /\/kopie/, handle: () => ({ status: 200, datei: 'file:///cache/kopie.db', temporaer: true }) },
  { method: 'GET', path: /\/kaputt/, handle: () => { throw new Error('boom'); } },
];

test('JSON wird serialisiert, Gruppen kommen als Treffer', async () => {
  assert.deepEqual(await beantworten(ROUTEN, anfrage('GET', '/netze/leser')), { status: 200, json: '{"art":"leser"}' });
});

test('Datei geht als URI durch, temporär nur wenn verlangt, leere Antwort ohne Körper', async () => {
  assert.deepEqual(await beantworten(ROUTEN, anfrage('PUT', '/echo')), { status: 201, datei: 'file:///cache/anfrage.tmp' });
  assert.deepEqual(await beantworten(ROUTEN, anfrage('GET', '/leer')), { status: 204 });
  assert.deepEqual(await beantworten(ROUTEN, anfrage('GET', '/kopie')), { status: 200, datei: 'file:///cache/kopie.db', temporaer: true });
});

test('der Pfad muss ganz passen; falsche Methode ist 405', async () => {
  assert.equal((await beantworten(ROUTEN, anfrage('GET', '/netze/leser/alt'))).status, 404);
  assert.equal((await beantworten(ROUTEN, anfrage('GET', '/x/echo'))).status, 404);
  assert.equal((await beantworten(ROUTEN, anfrage('GET', '/echo'))).status, 405);
});

test('Fehler der Route wird 500 statt keiner Antwort', async (context) => {
  context.mock.method(console, 'error', () => {});
  assert.deepEqual(await beantworten(ROUTEN, anfrage('GET', '/kaputt')), { status: 500, json: '{"fehler":"boom"}' });
});

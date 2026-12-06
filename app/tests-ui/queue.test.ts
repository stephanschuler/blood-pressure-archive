/// <reference types="jest" />
import { act, renderHook, waitFor } from '@testing-library/react-native';

import type { Foto } from '../src/foto';
import * as fotoModule from '../src/foto';
import * as dbModule from '../src/db';
import { behalten, erkennungsfehler, useQueue } from '../src/queue';

jest.mock('../src/foto', () => ({ recognize: jest.fn(), discard: jest.fn(), jpeg: jest.fn() }));
jest.mock('../src/db', () => ({ hasMesspunkt: () => false, insertFoto: jest.fn() }));

const foto = fotoModule as jest.Mocked<typeof fotoModule>;
const db = dbModule as jest.Mocked<typeof dbModule>;
const JPEG = new Uint8Array([0xff, 0xd8]);
const FOTO: Foto = { uri: 'file:///cache/foto.jpg', zeit: new Date('2026-01-01T07:00:00Z'), zeitAngenommen: false, temporaer: true };

test('Erkennung scheitert: Foto mit leeren Feldern zur Bestätigung, nach next verworfen', async () => {
  foto.recognize.mockRejectedValue(new Error('kaputt'));
  const onDone = jest.fn();
  const { result } = await renderHook(() => useQueue(onDone));
  await act(async () => result.current.enqueue([FOTO]));
  await waitFor(() => expect(result.current.offen?.reading).toEqual({ values: [null, null, null], uncertain: [false, false, false] }));
  expect([result.current.nr, result.current.gesamt]).toEqual([1, 1]);
  expect(erkennungsfehler()).toBe('Error: kaputt');
  foto.jpeg.mockResolvedValue(JPEG);
  await act(async () => { result.current.next('verworfen'); });
  expect(result.current.offen).toBeNull();
  // nichts gelesen: verworfen, aber zum Nachlernen aufgehoben, erst dann gelöscht
  expect(db.insertFoto).toHaveBeenCalledWith({ zeit: FOTO.zeit.toISOString(), sys: null, dia: null, puls: null, jpeg: JPEG });
  expect(foto.discard).toHaveBeenCalledWith(FOTO);
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('behalten: Wert fehlt, unsicher oder beim Übernehmen geändert', () => {
  const punkt = { zeit: '2026-01-01T07:00:00.000Z', sys: 128, dia: 85, puls: 64 };
  expect(behalten({ values: [128, 85, 64], uncertain: [false, false, false] })).toBe(false);
  expect(behalten({ values: [128, 85, 64], uncertain: [false, false, false] }, punkt)).toBe(false);
  expect(behalten({ values: [128, 85, 64], uncertain: [false, false, false] }, { ...punkt, dia: 86 })).toBe(true);
  expect(behalten({ values: [128, null, 64], uncertain: [false, false, false] })).toBe(true);
  expect(behalten({ values: [128, 85, 64], uncertain: [false, true, false] }, punkt)).toBe(true);
});

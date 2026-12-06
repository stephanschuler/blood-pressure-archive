/// <reference types="jest" />
// Oberfläche mit echter SQLite-Datenbank (node:sqlite); Kamera, Bildauswahl und Erkennung sind Attrappen.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Alert, Appearance, BackHandler, Dimensions, SectionList } from 'react-native';

import type { Reading } from '../src/erkennung/messwerte';
import type { Foto } from '../src/foto';

import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { Directory, File } from 'expo-file-system';
import { printToFileAsync } from 'expo-print';
import { shareAsync } from 'expo-sharing';

import App from '../App';
import * as datenbank from '../src/datenbank';
import * as db from '../src/db';
import * as fotoModule from '../src/foto';
import { memoryDb } from '../tests/sqlite';
import Lernmodus from '../modules/lernmodus';

// db.ts öffnet die Datenbank einmal beim Laden; die Attrappe leitet an die Datenbank des laufenden Tests weiter
declare global { var testDb: ReturnType<typeof memoryDb>; var sicherung: ReturnType<typeof memoryDb> & { closeSync: jest.Mock }; }
jest.mock('expo-sqlite', () => ({
  deserializeDatabaseSync: () => globalThis.sicherung,
  openDatabaseSync: () => new Proxy({}, {
    // App.tsx migriert schon beim Laden, vor beforeEach: dann erste Datenbank hier anlegen.
    // memoryDb() hängt fotos selbst an, das ATTACH aus db.ts entfällt.
    get: (_, method: string) => (...parameters: unknown[]) => method === 'execSync' && /^ATTACH/.test(parameters[0] as string) ? undefined
      : ((globalThis.testDb ??= require('../tests/sqlite').memoryDb()) as any)[method](...parameters),
  }),
}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../src/foto', () => ({ takePhoto: jest.fn(), importPhotos: jest.fn(), pendingPhotos: jest.fn(), recognize: jest.fn(), discard: jest.fn(), jpeg: jest.fn() }));
jest.mock('expo-file-system', () => ({
  Directory: { pickDirectoryAsync: jest.fn() },
  File: Object.assign(jest.fn(() => ({ uri: 'file:///cache/datei', create: jest.fn(), write: jest.fn(), bytes: async () => new Uint8Array([37]), delete: jest.fn() })), { pickFileAsync: jest.fn() }),
  Paths: { cache: 'cache' },
}));
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn() }));
// Kotlin-Modul: Zustand und Ereignisse nachgebildet, ohne Server; `ausloesen` spielt eine Anfrage ein
jest.mock('../modules/lernmodus', () => {
  const hoererJeName = new Map<string, Set<Function>>();
  const ausloesen = (name: string, wert: unknown) => hoererJeName.get(name)?.forEach((hoerer) => hoerer(wert));
  let adresse: string | null = null;
  const melden = (neueAdresse: string | null) => { adresse = neueAdresse; ausloesen('onZustand', { adresse }); };
  return { __esModule: true, default: {
    adresse: () => adresse,
    fingerabdruck: () => '3F A0 12 9C 44 D1 7B E2',
    start: async () => { melden('192.168.1.20:8443'); return adresse; },
    stop: () => melden(null),
    antworten: jest.fn(),
    koppeln: jest.fn(),
    exif: jest.fn(),
    ausloesen,
    addListener: (name: string, hoerer: Function) => {
      hoererJeName.set(name, (hoererJeName.get(name) ?? new Set()).add(hoerer));
      return { remove: () => hoererJeName.get(name)!.delete(hoerer) };
    },
  } };
});
jest.mock('expo-print', () => ({ printToFileAsync: jest.fn(async () => ({ uri: 'file:///cache/druck.pdf' })) }));
jest.mock('@react-native-community/datetimepicker', () => ({ DateTimePickerAndroid: { open: jest.fn() } }));
// Compose rendert nativ und ist in Jest leer: Chips und Menüeinträge werden Pressables
jest.mock('@expo/ui/jetpack-compose', () => {
  const { createElement } = require('react');
  const { Pressable, Text, View } = require('react-native');
  const huelle = () => ({ children }: any) => createElement(View, null, children);
  const knopf = () => Object.assign(
    ({ children, onClick, enabled = true, selected }: any) => createElement(Pressable, { onPress: onClick, disabled: !enabled, accessibilityState: { disabled: !enabled, selected } }, children),
    { Label: huelle(), Text: huelle() },
  );
  return {
    Host: huelle(), ModalBottomSheet: ({ children }: any) => createElement(View, { testID: 'monatswahl' }, children), Column: huelle(), Row: huelle(), ExposedDropdownMenuBox: huelle(), ExposedDropdownMenu: huelle(),
    Text, TextField: () => null, FilterChip: knopf(), DropdownMenuItem: knopf(), TextButton: knopf(), useNativeState: (value: unknown) => ({ value }),
  };
});
jest.mock('@expo/ui/jetpack-compose/modifiers', () => ({ fillMaxWidth: () => ({}), menuAnchor: () => ({}), padding: () => ({}), weight: () => ({}) }));

const foto = fotoModule as jest.Mocked<typeof fotoModule>;
const FOTO: Foto = { uri: 'file:///cache/foto.jpg', zeit: new Date('2026-01-01T07:00:00Z'), zeitAngenommen: false, temporaer: true };

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  globalThis.testDb = memoryDb();
  db.migrate();
  foto.pendingPhotos.mockResolvedValue([]);
  foto.jpeg.mockResolvedValue(new Uint8Array([0xff, 0xd8]));
});

const aufgehoben = () => globalThis.testDb.getAllSync<{ zeit: string; sys: number | null; dia: number | null; puls: number | null }>('SELECT zeit, sys, dia, puls FROM fotos.foto ORDER BY id');

test('beim Start liegengebliebene Aufnahme: gleich zur Bestätigung', async () => {
  foto.pendingPhotos.mockResolvedValue([FOTO]);
  foto.recognize.mockResolvedValue({ values: [128, 85, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  expect(await screen.findByDisplayValue('128')).toBeOnTheScreen();
  expect(screen.getByText('Foto 1 von 1')).toBeOnTheScreen();
});

test('Erkennung gescheitert: Feld leer, Grund hinter dem Warnzeichen der Seitenleiste', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  foto.takePhoto.mockResolvedValue([FOTO]);
  foto.recognize.mockRejectedValue(new Error('Runtime weg'));
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Foto aufnehmen'));
  expect(await screen.findByText('Foto 1 von 1')).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('SYS'), '128');
  await fireEvent.changeText(screen.getByLabelText('DIA'), '85');
  await fireEvent.changeText(screen.getByLabelText('PUL'), '64');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  await fireEvent.press(screen.getByLabelText('Menü'));
  await fireEvent.press(screen.getByRole('button', { name: 'Erkennung gescheitert' }));
  expect(alert).toHaveBeenCalledWith('Erkennung gescheitert', 'Error: Runtime weg');
});

test('leerer Start: Hinweis und Knöpfe', async () => {
  await render(<App />);
  expect(screen.getByText('Noch keine Messungen.')).toBeOnTheScreen();
  expect(screen.getByLabelText('Foto aufnehmen')).toBeOnTheScreen();
  expect(screen.getByLabelText('Fotos importieren')).toBeOnTheScreen();
  expect(screen.getByLabelText('Menü')).toBeOnTheScreen();
});

test('Foto aufnehmen, unsicheres Feld markiert, speichern, Messung in der Liste', async () => {
  foto.takePhoto.mockResolvedValue([FOTO]);
  foto.recognize.mockResolvedValue({ values: [128, 85, 64], uncertain: [false, false, true] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Foto aufnehmen'));
  const puls = await screen.findByDisplayValue('64');
  expect(puls).toHaveStyle({ backgroundColor: '#fff3b0' });
  expect(screen.getByDisplayValue('128')).not.toHaveStyle({ backgroundColor: '#fff3b0' });
  expect(screen.queryByText(/^Zeitpunkt nicht im Foto/)).toBeNull();
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(await screen.findByLabelText('1 Messpunkt')).toBeOnTheScreen();
  expect(screen.getAllByText('128').length).toBeGreaterThan(0);
  expect(foto.discard).toHaveBeenCalledWith(FOTO);
  expect(await screen.findByText('Aufnahme fertig')).toBeOnTheScreen();
  expect(screen.getByText('1 übernommen')).toBeOnTheScreen();
});

test('Speichern erst, wenn alle Felder gefüllt sind', async () => {
  foto.takePhoto.mockResolvedValue([FOTO]);
  foto.recognize.mockResolvedValue({ values: [128, null, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Foto aufnehmen'));
  await screen.findByDisplayValue('128');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(db.listMessungen()).toEqual([]);
  await fireEvent.changeText(screen.getByDisplayValue(''), '85');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(db.listMessungen().map((m) => [m.sys, m.dia, m.puls])).toEqual([[128, 85, 64]]);
});

test('Tastatur öffnet im ersten unsicheren Feld, bei sicheren Werten gar nicht', async () => {
  foto.importPhotos.mockResolvedValue([FOTO, { ...FOTO, uri: 'file:///cache/zwei.jpg' }]);
  foto.recognize
    .mockResolvedValueOnce({ values: [128, 85, 64], uncertain: [false, true, true] } as Reading)
    .mockResolvedValueOnce({ values: [131, 85, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await screen.findByDisplayValue('128');
  expect(['SYS', 'DIA', 'PUL'].map((l) => screen.getByLabelText(l).props.autoFocus)).toEqual([false, true, false]);
  await fireEvent.press(screen.getByLabelText('Speichern'));
  await screen.findByDisplayValue('131');
  expect(['SYS', 'DIA', 'PUL'].map((l) => screen.getByLabelText(l).props.autoFocus)).toEqual([false, false, false]);
});

test('Weiter im letzten Feld speichert, solange kein Feld ungültig ist', async () => {
  foto.takePhoto.mockResolvedValue([FOTO]);
  foto.recognize.mockResolvedValue({ values: [128, null, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Foto aufnehmen'));
  await screen.findByDisplayValue('128');
  await fireEvent(screen.getByLabelText('PUL'), 'submitEditing');
  expect(db.listMessungen()).toEqual([]);
  await fireEvent.changeText(screen.getByLabelText('DIA'), '85');
  await fireEvent(screen.getByLabelText('DIA'), 'submitEditing');
  expect(db.listMessungen().map((m) => [m.sys, m.dia, m.puls])).toEqual([[128, 85, 64]]);
});

test('Messpunkt lange drücken, Rückfrage bestätigen: gelöscht', async () => {
  db.insertMesspunkt({ zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60 });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('1 Messpunkt'));
  const punkt = screen.getByLabelText(/^Messpunkt .*130\/85, Puls 60$/);
  await fireEvent(punkt, 'longPress');
  expect(alert).toHaveBeenCalledWith('Messpunkt löschen?', expect.any(String), expect.any(Array));
  const loeschen = alert.mock.calls[0][2]!.find((b) => b.text === 'Löschen')!;
  await act(async () => loeschen.onPress!());
  expect(await screen.findByText('Noch keine Messungen.')).toBeOnTheScreen();
  expect(db.listMessungen()).toEqual([]);
});

test('Kachel Tageshälfte filtert, erneutes Tippen hebt den Filter auf, die Liste und wird gespeichert; Messung klappt auf', async () => {
  db.insertMesspunkt({ zeit: new Date(2026, 0, 1, 7).toISOString(), sys: 130, dia: 85, puls: 60 });
  db.insertMesspunkt({ zeit: new Date(2026, 0, 1, 19).toISOString(), sys: 140, dia: 90, puls: 70 });
  db.insertMesspunkt({ zeit: new Date(2026, 0, 1, 19, 2).toISOString(), sys: 144, dia: 92, puls: 72 });
  await render(<App />);
  expect(screen.getByLabelText('1 Messpunkt')).toBeOnTheScreen();
  expect(screen.getByLabelText('2 Messpunkte')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: /^Vormittag/ }));
  expect(screen.queryByLabelText('2 Messpunkte')).toBeNull();
  expect(db.getSetting('tageshaelfte')).toBe('vormittag');
  expect(screen.getByRole('button', { name: /^Vormittag/, selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: /^Vormittag/ }));
  expect(screen.getByLabelText('2 Messpunkte')).toBeOnTheScreen();
  expect(db.getSetting('tageshaelfte')).toBe('beide');
  await fireEvent.press(screen.getByRole('button', { name: /^Nachmittag/ }));
  expect(screen.queryByLabelText('1 Messpunkt')).toBeNull();
  expect(screen.queryByLabelText(/^Messpunkt/)).toBeNull();
  await fireEvent.press(screen.getByLabelText('2 Messpunkte'));
  expect(screen.getAllByLabelText(/^Messpunkt/)).toHaveLength(2);
});

test('Seitenleiste: Darstellung wählen und speichern, Version, Seiten der Leiste', async () => {
  const set = jest.spyOn(Appearance, 'setColorScheme');
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Menü'));
  expect(screen.getByRole('button', { name: 'System', selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Dunkel' }));
  expect(set).toHaveBeenLastCalledWith('dark');
  expect(db.getSetting('theme')).toBe('dark');
  expect(screen.getByRole('button', { name: 'Dunkel', selected: true })).toBeOnTheScreen();
  expect(screen.getByText('Entwicklung')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('tab', { name: 'Sicherung' }));
  for (const name of ['Speichern', 'Einspielen']) expect(screen.getByRole('button', { name })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('tab', { name: 'Export' }));
  expect(screen.getByRole('button', { name: 'XLSX', selected: true })).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Ordner', selected: true })).toBeOnTheScreen();
  for (const name of ['CSV', 'PDF', 'Teilen', 'Speichern']) expect(screen.getByRole('button', { name })).toBeOnTheScreen();
  expect(screen.getByText('Noch nie exportiert')).toBeOnTheScreen();
});

test('Seitenleiste: Akzente wählen und speichern', async () => {
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Menü'));
  expect(screen.getByRole('button', { name: 'Zwei Grautöne', selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Gold und Petrol' }));
  expect(db.getSetting('akzent')).toBe('7');
  expect(screen.getByRole('button', { name: 'Gold und Petrol', selected: true })).toBeOnTheScreen();
});

test('Seitenleiste: Lern-Modus an zeigt die Adresse, aus nimmt sie weg', async () => {
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Menü'));
  await fireEvent.press(screen.getByRole('tab', { name: 'Lernen' }));
  expect(screen.getByRole('button', { name: 'Aus', selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'An' }));
  expect(await screen.findByText('https://192.168.1.20:8443')).toBeOnTheScreen();
  expect(screen.getByText('Zertifikat 3F A0 12 9C 44 D1 7B E2 …')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'An', selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Aus' }));
  expect(screen.queryByText(/^https:/)).toBeNull();
  expect(screen.queryByText(/^Zertifikat/)).toBeNull();
});

test('Lern-Modus: Anfragen beantwortet die App auch bei geschlossener Seitenleiste', async () => {
  await render(<App />);
  const modul = Lernmodus as typeof Lernmodus & { antworten: jest.Mock; ausloesen: (name: string, wert: unknown) => void };
  modul.ausloesen('onAnfrage', { id: '7', method: 'GET', path: '/info', query: null, headers: {}, datei: null });
  await waitFor(() => expect(modul.antworten).toHaveBeenCalledWith('7', { status: 200, json: '{"version":"Entwicklung"}' }));
});

test('Lern-Modus: Kopplung zeigt den Code, Ja geht an Kotlin, Ende schließt den Dialog', async () => {
  await render(<App />);
  const modul = Lernmodus as typeof Lernmodus & { koppeln: jest.Mock; ausloesen: (name: string, wert: unknown) => void };
  await act(async () => modul.ausloesen('onKopplung', { code: 'K7MPX2' }));
  expect(screen.getByText('Bist das du?')).toBeOnTheScreen();
  expect(screen.getByText('K7MPX2')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Ja' }));
  expect(modul.koppeln).toHaveBeenCalledWith('K7MPX2', true);
  await act(async () => modul.ausloesen('onKopplung', { code: null }));
  expect(screen.queryByText('Bist das du?')).toBeNull();
});

test.each([
  ['Nein', () => fireEvent.press(screen.getByRole('button', { name: 'Nein' }))],
  // Zurück-Taste: Android ruft onRequestClose des Modals
  ['Zurück-Taste', () => fireEvent(screen.getByText('Bist das du?'), 'requestClose')],
])('Lern-Modus: Kopplung mit %s lehnt ab', async (_, ablehnen) => {
  await render(<App />);
  const modul = Lernmodus as typeof Lernmodus & { koppeln: jest.Mock; ausloesen: (name: string, wert: unknown) => void };
  await act(async () => modul.ausloesen('onKopplung', { code: 'K7MPX2' }));
  await ablehnen();
  expect(modul.koppeln).toHaveBeenCalledTimes(1);
  expect(modul.koppeln).toHaveBeenCalledWith('K7MPX2', false);
});

const lernmodus = Lernmodus as typeof Lernmodus & { antworten: jest.Mock; ausloesen: (name: string, wert: unknown) => void };
// toEqual auf 0,5 MB braucht Sekunden
const gleich = (actual: Uint8Array, expected: Uint8Array) => Buffer.from(actual).equals(Buffer.from(expected));
/** Gewichte im Format 1, alle 0. */
const GEWICHTE = (() => { const bytes = new Uint8Array(489_520); bytes[0] = 1; return bytes; })();
const netzSenden = async (id: string, kopf: object, gewichte = GEWICHTE) => {
  (File as unknown as jest.Mock).mockImplementationOnce(() => ({ bytes: async () => gewichte }));
  await act(async () => lernmodus.ausloesen('onAnfrage', { id, method: 'PUT', path: '/netze/leser', query: null, headers: { 'x-netz': JSON.stringify(kopf) }, datei: 'file:///cache/anfrage.tmp' }));
  await waitFor(() => expect(lernmodus.antworten).toHaveBeenCalledWith(id, expect.anything()));
  return lernmodus.antworten.mock.calls.find(([anfrageId]) => anfrageId === id)![1];
};
const zaehlung = (gelesen: number, stillFalsch: number) => ({ gelesen, richtig: gelesen - stillFalsch, falsch: stillFalsch, stillFalsch });
const begleitdaten = (stillFalsch: number) => ({ zeit: '2026-12-04T10:00:00.000Z', bis: 0, kennzahlen: { fotos: 300, klassisch: zaehlung(280, 2), aktiv: null, neu: zaehlung(285, stillFalsch), test: true } });

test('Netz empfangen: Modal mit Kennzahlen, Übernehmen macht es aktiv, Seite „Lernen“ schaltet zurück', async () => {
  await render(<App />);
  expect(await netzSenden('n1', begleitdaten(1))).toEqual({ status: 202, json: '{"grund":null}' });
  expect(screen.getByText('Netz empfangen')).toBeOnTheScreen();
  expect(screen.getByText('gelesen 285 von 300 · still falsch 1')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Übernehmen' }));
  expect(screen.queryByText('Netz empfangen')).toBeNull();
  const [netz] = datenbank.listNetze(globalThis.testDb, 'leser');
  expect(netz).toMatchObject({ aktiv: true, bis: 0, format: 1, app: 'Entwicklung' });
  expect(gleich(datenbank.getAktivesNetz(globalThis.testDb, 'leser')!.gewichte, GEWICHTE)).toBe(true);

  await fireEvent.press(screen.getByLabelText('Menü'));
  await fireEvent.press(screen.getByRole('tab', { name: 'Lernen' }));
  expect(screen.getByRole('button', { name: /^Netz vom 4\.12\.2026.*\(Test\)$/, selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Klassisch' }));
  expect(screen.getByRole('button', { name: 'Klassisch', selected: true })).toBeOnTheScreen();
  expect(datenbank.getAktivesNetz(globalThis.testDb, 'leser')).toBeNull();
});

test('neue Fotos seit dem Training: Zahl am Menü und am Reiter „Lernen“, Menü öffnet wie gewohnt; ein Netz bis zum letzten Foto nimmt sie weg', async () => {
  for (const zeit of ['2026-12-01T07:00:00Z', '2026-12-02T07:00:00Z']) db.insertFoto({ zeit, sys: null, dia: null, puls: null, jpeg: new Uint8Array([0xff, 0xd8]) });
  await render(<App />);
  expect(screen.getByHintText('2 neue Fotos zum Lernen')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Menü'));
  expect(screen.getByRole('tab', { name: 'Lernen', selected: false })).toBeOnTheScreen();
  expect(screen.getAllByHintText('2 neue Fotos zum Lernen')).toHaveLength(2);
  expect(screen.getByLabelText('2 Fotos zum Nachlernen')).toBeOnTheScreen();
  await netzSenden('n4', { ...begleitdaten(1), bis: 2 });
  await fireEvent.press(screen.getByRole('button', { name: 'Übernehmen' }));
  expect(screen.queryByHintText(/neue Fotos/)).toBeNull();
});

test('Netz empfangen: verletzte Regel warnt, Übernehmen bleibt möglich', async () => {
  await render(<App />);
  expect(await netzSenden('n2', begleitdaten(3))).toEqual({ status: 202, json: '{"grund":"Mehr still falsch als das klassische Lesen: 3 statt 2."}' });
  expect(screen.getByText('Schlechter als bisher: Mehr still falsch als das klassische Lesen: 3 statt 2.')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Verwerfen' }));
  expect(screen.queryByText('Netz empfangen')).toBeNull();
  expect(datenbank.listNetze(globalThis.testDb, 'leser')).toEqual([]);
});

test('Netz empfangen: falsches Format ist 422 ohne Modal', async () => {
  await render(<App />);
  const antwort = await netzSenden('n3', begleitdaten(1), new Uint8Array(8));
  expect(antwort.status).toBe(422);
  expect(JSON.parse(antwort.json).fehler).toMatch(/expected 489520 bytes/);
  expect(screen.queryByText('Netz empfangen')).toBeNull();
});

test('aktives Netz holen: ohne 204, sonst Gewichte als Datei', async () => {
  await render(<App />);
  lernmodus.ausloesen('onAnfrage', { id: 'a1', method: 'GET', path: '/netze/leser/aktiv', query: null, headers: {}, datei: null });
  await waitFor(() => expect(lernmodus.antworten).toHaveBeenCalledWith('a1', { status: 204 }));
  const id = datenbank.insertNetz(globalThis.testDb, { ...begleitdaten(1), art: 'leser', app: 'x', format: 1, gewichte: GEWICHTE });
  datenbank.setAktivesNetz(globalThis.testDb, 'leser', id);
  const write = jest.fn();
  (File as unknown as jest.Mock).mockImplementationOnce((_, name) => ({ uri: `file:///cache/${name}`, create: jest.fn(), write }));
  lernmodus.ausloesen('onAnfrage', { id: 'a2', method: 'GET', path: '/netze/leser/aktiv', query: null, headers: {}, datei: null });
  await waitFor(() => expect(lernmodus.antworten).toHaveBeenCalledWith('a2', { status: 200, datei: `file:///cache/netz-${id}.bin` }));
  expect(gleich(write.mock.calls[0][0], GEWICHTE)).toBe(true);
});

test('Archivfotos: Werte aus Tabelle oder Messpunkt, verkleinert wie bei der Aufnahme, zweites Mal schon da; Fortschritt im Dialog', async () => {
  await render(<App />);
  const modul = lernmodus as typeof lernmodus & { exif: jest.Mock };
  modul.exif.mockReturnValue({ DateTimeOriginal: '2025:08:05 08:02:40', OffsetTimeOriginal: '+02:00' });
  db.insertMesspunkt({ zeit: '2025-08-05T06:02:40.000Z', sys: 128, dia: 85, puls: 64 });
  const anfrage = async (id: string, method: string, kopf?: object) => {
    const headers = kopf ? { 'x-foto': JSON.stringify(kopf) } : {};
    await act(async () => lernmodus.ausloesen('onAnfrage', { id, method, path: '/archiv', query: null, headers, datei: kopf && 'file:///cache/anfrage.tmp' }));
    await waitFor(() => expect(lernmodus.antworten).toHaveBeenCalledWith(id, expect.anything()));
    return lernmodus.antworten.mock.calls.find(([anfrageId]) => anfrageId === id)![1];
  };
  expect(await anfrage('h1', 'PUT', { datei: 'a.jpg', nr: 1, gesamt: 4 })).toEqual({ status: 201, json: '{"quelle":"messpunkt"}' });
  expect(screen.getByText('Archivfotos kommen an: 1 von 4')).toBeOnTheScreen();
  expect(foto.jpeg).toHaveBeenCalledWith({ uri: 'file:///cache/anfrage.tmp', zeit: new Date('2025-08-05T06:02:40Z'), zeitAngenommen: false, temporaer: false });
  expect(modul.exif).toHaveBeenCalledWith('file:///cache/anfrage.tmp');
  expect(await anfrage('h2', 'PUT', { datei: 'b.jpg', nr: 2, gesamt: 4, werte: [130, 90, 70] })).toEqual({ status: 201, json: '{"quelle":"tabelle"}' });
  // ohne Render von Main, Menü zu
  expect(screen.getByHintText('2 neue Fotos zum Lernen')).toBeOnTheScreen();
  modul.exif.mockReturnValue({});
  expect(await anfrage('h3', 'PUT', { datei: 'c.jpg', nr: 3, gesamt: 4 })).toEqual({ status: 422, json: '{"fehler":"no EXIF time"}' });
  expect(await anfrage('h4', 'PUT', { datei: 'a.jpg', nr: 4, gesamt: 4 })).toEqual({ status: 200, json: '{"schonDa":true}' });
  expect(await anfrage('h5', 'GET')).toEqual({ status: 200, json: '["a.jpg","b.jpg"]' });
  expect(globalThis.testDb.getAllSync('SELECT zeit, sys, dia, puls, datei FROM fotos.foto ORDER BY id')).toEqual([
    { zeit: '2025-08-05T06:02:40.000Z', sys: 128, dia: 85, puls: 64, datei: 'a.jpg' },
    { zeit: '2025-08-05T06:02:40.000Z', sys: 130, dia: 90, puls: 70, datei: 'b.jpg' },
  ]);
  expect(screen.getByText('Archivfotos übernommen: 4 von 4')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'OK' }));
  expect(screen.queryByText(/^Archivfotos/)).toBeNull();
});

test('Archiv-Fortschritt: Ausblenden hält bis zum Ende des Laufs, ein neuer Lauf zeigt ihn wieder', async () => {
  await render(<App />);
  (lernmodus as typeof lernmodus & { exif: jest.Mock }).exif.mockReturnValue({ DateTimeOriginal: '2025:08:05 08:02:40' });
  const archivfoto = (nummer: number, gesamt: number) => act(async () => lernmodus.ausloesen('onAnfrage', {
    id: `p${nummer}`, method: 'PUT', path: '/archiv', query: null, datei: 'file:///cache/anfrage.tmp',
    headers: { 'x-foto': JSON.stringify({ datei: `${gesamt}-${nummer}.jpg`, nr: nummer, gesamt }) },
  }));
  await archivfoto(1, 3);
  expect(screen.getByText('Archivfotos kommen an: 1 von 3')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Ausblenden' }));
  await archivfoto(2, 3);
  expect(screen.queryByText(/^Archivfotos/)).toBeNull();
  await archivfoto(3, 3);
  expect(screen.getByText('Archivfotos übernommen: 3 von 3')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'OK' }));
  await archivfoto(1, 2);
  expect(screen.getByText('Archivfotos kommen an: 1 von 2')).toBeOnTheScreen();
});

/** Zurück-Taste nachbilden: angemeldete Handler abfangen, den zuletzt angemeldeten auslösen. */
type BackHandlerFn = Parameters<typeof BackHandler.addEventListener>[1];

function backButton() {
  const handlers: BackHandlerFn[] = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, h) => {
    handlers.push(h);
    return { remove: () => handlers.splice(handlers.indexOf(h), 1) };
  });
  return () => act(async () => { handlers[handlers.length - 1]?.({} as Parameters<BackHandlerFn>[0]); });
}

test('von links: von Hand, Importieren, Aufnehmen', async () => {
  await render(<App />);
  // Treffer kommen in Darstellungsreihenfolge
  const labels = screen.getAllByLabelText(/^(Fotos? (importieren|aufnehmen)|Von Hand eintragen)$/).map((n) => n.props.accessibilityLabel);
  expect(labels).toEqual(['Von Hand eintragen', 'Fotos importieren', 'Foto aufnehmen']);
});

test('von Hand eintragen: leere Felder, Zeit jetzt auf die volle Minute; Abbrechen trägt nichts ein', async () => {
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Von Hand eintragen'));
  expect(screen.getByText('Messpunkt eintragen')).toBeOnTheScreen();
  expect(screen.getByLabelText('Speichern')).toBeDisabled();
  expect(screen.queryByLabelText('Löschen')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('SYS'), '128');
  await fireEvent.press(screen.getByLabelText('Abbrechen'));
  expect(screen.getByText('Noch keine Messungen.')).toBeOnTheScreen();

  await fireEvent.press(screen.getByLabelText('Von Hand eintragen'));
  expect(screen.getByLabelText('SYS').props.value).toBe('');
  const vorher = new Date().setSeconds(0, 0);
  await fireEvent.changeText(screen.getByLabelText('SYS'), '128');
  await fireEvent.changeText(screen.getByLabelText('DIA'), '85');
  await fireEvent.changeText(screen.getByLabelText('PUL'), '64');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  const [p] = db.listMessungen()[0].punkte;
  expect(p).toMatchObject({ sys: 128, dia: 85, puls: 64 });
  expect([vorher, vorher + 60_000]).toContain(Date.parse(p.zeit));
});

/** Rückfrage abfangen; liefert den Knopf mit diesem Text aus der letzten. */
function rueckfrage() {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  return Object.assign(alert, { knopf: (text: string) => alert.mock.calls.at(-1)![2]!.find((b) => b.text === text)! });
}

test('Zurück-Taste bei einer Aufnahme fragt nach; Abbrechen behält sie, Verwerfen löscht sie', async () => {
  const back = backButton();
  const alert = rueckfrage();
  foto.takePhoto.mockResolvedValue([FOTO]);
  foto.recognize.mockResolvedValue({ values: [128, 85, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Foto aufnehmen'));
  await screen.findByDisplayValue('128');
  await back();
  expect(alert).toHaveBeenCalledWith('Aufnahme verwerfen?', expect.any(String), expect.any(Array));
  expect(screen.getByDisplayValue('128')).toBeOnTheScreen();
  expect(foto.discard).not.toHaveBeenCalled();
  await act(async () => alert.knopf('Verwerfen').onPress!());
  expect(await screen.findByText('Noch keine Messungen.')).toBeOnTheScreen();
  expect(foto.discard).toHaveBeenCalledWith(FOTO);
  expect(db.listMessungen()).toEqual([]);
});

/** Wählt im Datumsdialog `tag`, im folgenden Uhrzeitdialog `uhr`; null bricht den Dialog ab. */
async function zeitWaehlen(tag: Date | null, uhr?: Date) {
  const open = DateTimePickerAndroid.open as jest.Mock;
  await fireEvent.press(screen.getByHintText('Zeit ändern'));
  expect(open.mock.calls.at(-1)[0].mode).toBe('date');
  await act(async () => open.mock.calls.at(-1)[0].onChange({ type: tag ? 'set' : 'dismissed' }, tag ?? undefined));
  if (!tag) return;
  expect(open.mock.calls.at(-1)[0].mode).toBe('time');
  await act(async () => open.mock.calls.at(-1)[0].onChange({ type: 'set' }, uhr));
}

test('Zeit ohne EXIF wählen: Datum, dann Uhrzeit auf die volle Minute; Hinweis verschwindet', async () => {
  foto.importPhotos.mockResolvedValue([{ ...FOTO, zeitAngenommen: true, temporaer: false }]);
  foto.recognize.mockResolvedValue({ values: [128, 85, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  expect(await screen.findByText(/^Zeitpunkt nicht im Foto/)).toBeOnTheScreen();
  await zeitWaehlen(null);
  expect(DateTimePickerAndroid.open).toHaveBeenCalledTimes(1);
  await zeitWaehlen(new Date(2025, 11, 24), new Date(2025, 11, 24, 8, 15, 33));
  expect(screen.queryByText(/^Zeitpunkt nicht im Foto/)).toBeNull();
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(db.listMessungen()[0].punkte[0].zeit).toBe(new Date(2025, 11, 24, 8, 15).toISOString());
});

test('Bearbeiten ändert auch die Zeit', async () => {
  db.insertMesspunkt({ zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60 });
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('1 Messpunkt'));
  await fireEvent.press(screen.getByLabelText(/^Messpunkt .*130\/85, Puls 60$/));
  await zeitWaehlen(new Date(2025, 11, 24), new Date(2025, 11, 24, 19, 30));
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(db.listMessungen()[0].punkte[0]).toMatchObject({ zeit: new Date(2025, 11, 24, 19, 30).toISOString(), sys: 130 });
});

test('Zurück-Taste bei einem Foto aus der Galerie verwirft ohne Rückfrage', async () => {
  const back = backButton();
  const alert = rueckfrage();
  const galerie = { ...FOTO, temporaer: false };
  foto.importPhotos.mockResolvedValue([galerie]);
  foto.recognize.mockResolvedValue({ values: [128, 85, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await screen.findByDisplayValue('128');
  await back();
  expect(await screen.findByText('Noch keine Messungen.')).toBeOnTheScreen();
  expect(alert).not.toHaveBeenCalled();
  expect(foto.discard).toHaveBeenCalledWith(galerie);
});

test('Messpunkt antippen: bearbeiten und speichern; Zurück und Abbrechen brechen ab; Löschen fragt nach', async () => {
  const back = backButton();
  const alert = rueckfrage();
  db.insertMesspunkt({ zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60 });
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('1 Messpunkt'));
  await fireEvent.press(screen.getByLabelText(/^Messpunkt .*130\/85, Puls 60$/));
  expect(screen.getByText('Messpunkt bearbeiten')).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('SYS'), '999');
  await back();
  expect(db.listMessungen()[0].sys).toBe(130);
  await fireEvent.press(screen.getByLabelText('1 Messpunkt'));
  await fireEvent.press(screen.getByLabelText(/^Messpunkt .*130\/85, Puls 60$/));
  await fireEvent.changeText(screen.getByLabelText('SYS'), '999');
  await fireEvent.press(screen.getByLabelText('Abbrechen'));
  expect(screen.queryByText('Messpunkt bearbeiten')).toBeNull();
  expect(db.listMessungen()[0].sys).toBe(130);

  await fireEvent.press(screen.getByLabelText('1 Messpunkt'));
  await fireEvent.press(screen.getByLabelText(/^Messpunkt .*130\/85, Puls 60$/));
  await fireEvent.changeText(screen.getByLabelText('SYS'), '132');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(db.listMessungen().map((m) => [m.sys, m.dia, m.puls])).toEqual([[132, 85, 60]]);
  expect(db.listMessungen()[0].punkte[0].zeit).toBe('2026-01-01T07:00:00.000Z');
  expect(screen.queryByText('Messpunkt bearbeiten')).toBeNull();

  await fireEvent.press(screen.getByLabelText('1 Messpunkt'));
  await fireEvent.press(screen.getByLabelText(/^Messpunkt .*132\/85, Puls 60$/));
  await fireEvent.press(screen.getByLabelText('Löschen'));
  expect(alert).toHaveBeenCalledWith('Messpunkt löschen?', expect.any(String), expect.any(Array));
  await act(async () => alert.knopf('Löschen').onPress!());
  expect(await screen.findByText('Noch keine Messungen.')).toBeOnTheScreen();
});

test('mehrere Fotos: alle werden erkannt, ohne auf die Entscheidung zu warten', async () => {
  const fotos = [128, 131, 135].map((sys) => ({ ...FOTO, uri: `file:///cache/${sys}.jpg` }));
  foto.importPhotos.mockResolvedValue(fotos);
  foto.recognize.mockImplementation(async (f) =>
    ({ values: [Number(f.uri.match(/\d+/)![0]), 85, 64], uncertain: [false, false, false] }) as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await screen.findByDisplayValue('128');
  expect(screen.getByText('Foto 1 von 3')).toBeOnTheScreen();
  await act(() => new Promise((r) => setTimeout(r, 200)));
  expect(foto.recognize.mock.calls.map(([f]) => f)).toEqual(fotos);
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(screen.getByDisplayValue('131')).toBeOnTheScreen();
  expect(screen.getByText('Foto 2 von 3')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(screen.getByDisplayValue('135')).toBeOnTheScreen();
  expect(foto.recognize).toHaveBeenCalledTimes(3);
});

test('Fortschritt: rot bestätigt, hellgrau erkannt, Rest ausstehend', async () => {
  const fotos = [128, 131, 135].map((sys) => ({ ...FOTO, uri: `file:///cache/${sys}.jpg` }));
  let finish!: (r: Reading) => void;
  foto.importPhotos.mockResolvedValue(fotos);
  foto.recognize.mockImplementation((f) => f === fotos[2]
    ? new Promise((r) => { finish = r; })
    : Promise.resolve({ values: [Number(f.uri.match(/\d+/)![0]), 85, 64], uncertain: [false, false, false] } as Reading));
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await screen.findByDisplayValue('128');
  const breite = (id: string) => screen.getByTestId(id).props.style.width;
  expect([breite('bestaetigt'), breite('erkannt')]).toEqual(['0%', `${200 / 3}%`]);
  await act(async () => finish({ values: [135, 85, 64], uncertain: [false, false, false] }));
  expect(breite('erkannt')).toBe('100%');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect([breite('bestaetigt'), breite('erkannt')]).toEqual([`${100 / 3}%`, '100%']);
});

test('Zurück-Taste während der Erkennung: verworfen, spätes Ergebnis öffnet nichts', async () => {
  const back = backButton();
  let finish!: (r: Reading) => void;
  foto.takePhoto.mockResolvedValue([FOTO]);
  foto.recognize.mockReturnValue(new Promise((r) => { finish = r; }));
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Foto aufnehmen'));
  expect(await screen.findByText('Erkenne …')).toBeOnTheScreen();
  const alert = rueckfrage();
  await back();
  await act(async () => alert.knopf('Verwerfen').onPress!());
  await act(async () => finish({ values: [128, 85, 64], uncertain: [false, false, false] }));
  expect(screen.getByText('Noch keine Messungen.')).toBeOnTheScreen();
  expect(screen.queryByDisplayValue('128')).toBeNull();
});

test('Import eines schon gespeicherten Messpunkts: ohne Bestätigung übersprungen', async () => {
  db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  const neu = { ...FOTO, uri: 'file:///cache/neu.jpg', zeit: new Date('2026-01-01T19:00:00Z') };
  foto.importPhotos.mockResolvedValue([FOTO, neu]);
  foto.recognize.mockResolvedValue({ values: [128, 85, 64], uncertain: [false, true, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await screen.findByDisplayValue('128');
  expect(foto.discard).toHaveBeenCalledWith(FOTO);
  expect(screen.getByText('Foto 2 von 2')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(db.listMessungen().map((m) => m.punkte.length)).toEqual([1, 1]);
});

test('Import fertig: Snackbar zählt übernommen, schon da und verworfen getrennt; OK schließt', async () => {
  db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  // das erste trägt Zeit und Werte des schon gespeicherten Messpunkts
  const galerie = [7, 12, 19].map((hour) => ({ ...FOTO, uri: `file:///cache/${hour}.jpg`, zeit: new Date(Date.UTC(2026, 0, 1, hour)), temporaer: false }));
  foto.importPhotos.mockResolvedValue(galerie);
  foto.recognize.mockResolvedValue({ values: [128, 85, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await screen.findByText('Foto 2 von 3');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  await fireEvent.press(screen.getByLabelText('Verwerfen'));
  expect(await screen.findByText('Import fertig')).toBeOnTheScreen();
  for (const z of ['1 übernommen', '1 schon da', '1 verworfen']) expect(screen.getByText(z)).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('OK'));
  expect(screen.queryByText('Import fertig')).toBeNull();
});

test('Import ohne Verwerfen: kein Zähler mit null', async () => {
  foto.importPhotos.mockResolvedValue([{ ...FOTO, temporaer: false }]);
  foto.recognize.mockResolvedValue({ values: [128, 85, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await fireEvent.press(await screen.findByLabelText('Speichern'));
  expect(await screen.findByText('1 übernommen')).toBeOnTheScreen();
  expect(screen.queryByText(/schon da|verworfen/)).toBeNull();
});

test('gleiche Zeit, andere erkannte Werte: Bestätigung wie gewohnt', async () => {
  db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  foto.importPhotos.mockResolvedValue([FOTO]);
  foto.recognize.mockResolvedValue({ values: [123, 85, 64], uncertain: [false, false, false] } as Reading);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await fireEvent.changeText(await screen.findByDisplayValue('123'), '128');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  expect(db.listMessungen()[0].punkte).toHaveLength(1);
});

test('Monatskopf öffnet die Monatswahl: Jahr wählen, Monat ohne Messung gesperrt, Sprung zum Monatskopf', async () => {
  db.insertMesspunkt({ zeit: new Date(2026, 0, 3, 7).toISOString(), sys: 140, dia: 90, puls: 70 });
  db.insertMesspunkt({ zeit: new Date(2025, 2, 10, 7).toISOString(), sys: 130, dia: 85, puls: 60 });
  const scroll = jest.spyOn(SectionList.prototype, 'scrollToLocation').mockImplementation(() => {});
  await render(<App />);
  await fireEvent.press(screen.getByText('Januar 2026'));
  const blatt = within(screen.getByTestId('monatswahl'));
  await fireEvent.press(blatt.getByText('2025'));
  expect(blatt.getByText('Feb')).toBeDisabled();
  await fireEvent.press(blatt.getByText('Mär'));
  // Abschnitte neueste zuerst: 1 ist März 2025; itemIndex 0 ist sein Monatskopf
  expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ sectionIndex: 1, itemIndex: 0 }));
  await waitFor(() => expect(screen.queryByTestId('monatswahl')).toBeNull());
});

test('Monatswahl: bestimmter Tag über den Datumswähler; Tag ohne Messung: Sprung zum Tag davor mit Hinweis', async () => {
  db.insertMesspunkt({ zeit: new Date(2026, 0, 1, 7).toISOString(), sys: 130, dia: 85, puls: 60 });
  db.insertMesspunkt({ zeit: new Date(2026, 0, 3, 7).toISOString(), sys: 140, dia: 90, puls: 70 });
  await render(<App />);
  expect(screen.getByLabelText('Zeitleiste')).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Januar 2026'));
  await fireEvent.press(screen.getByText('Bestimmten Tag wählen'));
  const open = DateTimePickerAndroid.open as jest.Mock;
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  await act(() => open.mock.calls[0][0].onChange({ type: 'set' }, new Date(2026, 0, 2, 12)));
  expect(screen.getByText('Keine Messung am 02.01.2026, nächste davor: Do 01.01.2026')).toBeOnTheScreen();
});

test('sichtbare Zeilen melden: SectionList übergibt keyExtractor auch den Monatsabschnitt', async () => {
  db.insertMesspunkt({ zeit: new Date(2026, 0, 1, 7).toISOString(), sys: 130, dia: 85, puls: 60 });
  const { container } = await render(<App />);
  const layout = (x: object) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 40, ...x } } });
  // Jest berechnet kein Layout: ohne diese Ereignisse meldet die Liste nie, was sichtbar ist
  await fireEvent(container.queryAll((n) => n.type === 'RCTScrollView')[0], 'layout', layout({ height: 800 }));
  const zellen = container.queryAll((n) => n.type === 'View' && !!n.props.onFocusCapture);
  for (const [i, z] of zellen.entries()) await fireEvent(z, 'layout', layout({ y: i * 40 }));
  expect(screen.getByText('Januar 2026')).toBeOnTheScreen();
});

test('Zeitleiste per Bedienungshilfe: zurück springt in den Vormonat, vor in den Folgemonat', async () => {
  const jetzt = new Date();
  db.insertMesspunkt({ zeit: new Date(jetzt.getFullYear(), jetzt.getMonth() - 1, 15, 7).toISOString(), sys: 130, dia: 85, puls: 60 });
  db.insertMesspunkt({ zeit: new Date(jetzt.getFullYear(), jetzt.getMonth(), 1, 0, 0, 1).toISOString(), sys: 140, dia: 90, puls: 70 });
  const scroll = jest.spyOn(SectionList.prototype, 'scrollToLocation').mockImplementation(() => {});
  await render(<App />);
  const leiste = screen.getByLabelText('Zeitleiste');
  // Monatsabschnitte, neueste zuerst: 0 dieser Monat, 1 Vormonat
  await fireEvent(leiste, 'accessibilityAction', { nativeEvent: { actionName: 'decrement' } });
  expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ sectionIndex: 1 }));
  await fireEvent(leiste, 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
  expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ sectionIndex: 0 }));
});

/** Berührung am Henkel; x ist der Abstand vom rechten Bildschirmrand, vorher die Höhe des letzten Move-Events. */
// PanResponder zählt nur Bewegungen, die jünger sind als die zuletzt gezählte
let zeitstempel = 0;
const beruehrung = (dy: number, x = 4, vorher = 0) => {
  const pageX = Dimensions.get('window').width - x, t = ++zeitstempel;
  return {
    nativeEvent: { locationY: 32, pageX, pageY: dy, touches: [{}], changedTouches: [{}] },
    touchHistory: {
      numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: t,
      touchBank: [{ touchActive: true, startPageX: pageX, startPageY: 0, startTimeStamp: 0, currentPageX: pageX, currentPageY: dy, currentTimeStamp: t, previousPageX: pageX, previousPageY: vorher, previousTimeStamp: t - 1 }],
    },
  };
};

test('Henkel ziehen: ein Sprung je Frame, beim Loslassen an die letzte Stelle', async () => {
  const jetzt = new Date();
  db.insertMesspunkt({ zeit: new Date(jetzt.getFullYear(), jetzt.getMonth() - 1, 15, 7).toISOString(), sys: 130, dia: 85, puls: 60 });
  db.insertMesspunkt({ zeit: new Date(jetzt.getFullYear(), jetzt.getMonth(), 1, 0, 0, 1).toISOString(), sys: 140, dia: 90, puls: 70 });
  const scroll = jest.spyOn(SectionList.prototype, 'scrollToLocation').mockImplementation(() => {});
  await render(<App />);
  await fireEvent(screen.getByTestId('henkelbahn'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 400 } } });
  const henkel = screen.getByLabelText('Zeitleiste');
  // kein Frame vergeht, solange der Test ihn nicht auslöst
  const frame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation(() => 1);
  jest.spyOn(global, 'cancelAnimationFrame').mockImplementation(() => {});
  await fireEvent(henkel, 'responderGrant', beruehrung(0));
  await fireEvent(henkel, 'responderMove', beruehrung(200));
  await fireEvent(henkel, 'responderMove', beruehrung(400, 4, 200));
  expect(frame).toHaveBeenCalledTimes(1);
  expect(scroll).not.toHaveBeenCalled();
  await fireEvent(henkel, 'responderRelease', beruehrung(400, 4, 400));
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ sectionIndex: 1 }));
});

test('Henkel grob: die Liste springt erst, wenn der Finger ruht', async () => {
  const jetzt = new Date();
  db.insertMesspunkt({ zeit: new Date(jetzt.getFullYear(), jetzt.getMonth() - 1, 15, 7).toISOString(), sys: 130, dia: 85, puls: 60 });
  db.insertMesspunkt({ zeit: new Date(jetzt.getFullYear(), jetzt.getMonth(), 1, 0, 0, 1).toISOString(), sys: 140, dia: 90, puls: 70 });
  const scroll = jest.spyOn(SectionList.prototype, 'scrollToLocation').mockImplementation(() => {});
  jest.spyOn(global, 'requestAnimationFrame').mockImplementation((f) => { f(0); return 0; });
  await render(<App />);
  await fireEvent(screen.getByTestId('henkelbahn'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 400 } } });
  const henkel = screen.getByLabelText('Zeitleiste');
  jest.useFakeTimers();
  await fireEvent(henkel, 'responderGrant', beruehrung(0));
  await fireEvent(henkel, 'responderMove', beruehrung(400));
  expect(scroll).not.toHaveBeenCalled();
  await act(() => jest.advanceTimersByTime(150));
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ sectionIndex: 1 }));
  await fireEvent(henkel, 'responderRelease', beruehrung(400, 4, 400));
  expect(scroll).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});

test('Henkel: Finger weit links vom Rand geht Tag für Tag, gezählt ab dem Wechsel', async () => {
  const jetzt = new Date();
  const tag = (vor: number) => new Date(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate() - vor, 7);
  for (const vor of [1, 2, 3, 4, 5, 6, 7, 8]) db.insertMesspunkt({ zeit: tag(vor).toISOString(), sys: 130, dia: 85, puls: 60 });
  jest.spyOn(SectionList.prototype, 'scrollToLocation').mockImplementation(() => {});
  jest.spyOn(global, 'requestAnimationFrame').mockImplementation((f) => { f(0); return 0; });
  await render(<App />);
  await fireEvent(screen.getByTestId('henkelbahn'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 400 } } });
  const henkel = screen.getByLabelText('Zeitleiste');
  const p2 = (n: number) => String(n).padStart(2, '0');
  const titel = (d: Date) => `${['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][d.getDay()]} ${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${d.getFullYear()}`;
  await fireEvent(henkel, 'responderGrant', beruehrung(0));
  expect(screen.getByText(titel(tag(1)))).toBeOnTheScreen();
  // grob wären 30 dp schon ein Tag weiter; fein zählt erst ab dem Wechsel, dann 10 dp je Tag
  await fireEvent(henkel, 'responderMove', beruehrung(30, 100));
  expect(screen.getByText(titel(tag(1)))).toBeOnTheScreen();
  await fireEvent(henkel, 'responderMove', beruehrung(50, 100, 30));
  expect(screen.getByText(titel(tag(3)))).toBeOnTheScreen();
  await fireEvent(henkel, 'responderRelease', beruehrung(50, 100, 50));
  expect(screen.queryByText(titel(tag(3)))).toBeNull();
});

/** Ordnerwahl, die den Ordner liefert; geschrieben wird in write. */
function ordner(write = jest.fn()) {
  const createFile = jest.fn(() => ({ write }));
  (Directory.pickDirectoryAsync as jest.Mock).mockResolvedValue({ createFile });
  return { createFile, write };
}

/** Das Menü schließt sich mit jedem Eintrag. */
async function menue(eintrag: string) {
  await fireEvent.press(screen.getByLabelText('Menü'));
  await fireEvent.press(screen.getByRole('tab', { name: 'Sicherung' }));
  await fireEvent.press(screen.getByRole('button', { name: eintrag }));
}

/** Format und Ziel wählen, dann Speichern; das Menü schließt sich. */
async function exportieren(format: string, ziel: string) {
  await fireEvent.press(screen.getByLabelText('Menü'));
  await fireEvent.press(screen.getByRole('tab', { name: 'Export' }));
  await fireEvent.press(screen.getByRole('button', { name: format }));
  await fireEvent.press(screen.getByRole('button', { name: ziel }));
  await fireEvent.press(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(screen.queryByRole('tab', { name: 'Export' })).toBeNull());
}

test('Sichern: Datenbank in den gewählten Ordner, Rückmeldung mit Anzahl', async () => {
  db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  jest.spyOn(db, 'sichern').mockReturnValue(new Uint8Array([1, 2, 3]));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { createFile, write } = ordner();
  await render(<App />);
  await menue('Speichern');
  await waitFor(() => expect(alert).toHaveBeenCalledWith('Gesichert', '1 Messpunkte.'));
  expect(createFile).toHaveBeenCalledWith(expect.stringMatching(/^blutdruck-\d{4}-\d\d-\d\d\.sqlite$/), 'application/octet-stream');
  expect(write).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
});

test('Sichern: Abbruch der Ordnerwahl meldet nichts, Schreibfehler wird angezeigt', async () => {
  jest.spyOn(db, 'sichern').mockReturnValue(new Uint8Array([1]));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (Directory.pickDirectoryAsync as jest.Mock).mockRejectedValue(new Error('cancelled'));
  await render(<App />);
  await menue('Speichern');
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(alert).not.toHaveBeenCalled();
  ordner(jest.fn(() => { throw new Error('kein Platz'); }));
  await menue('Speichern');
  await waitFor(() => expect(alert).toHaveBeenCalledWith('Nicht gesichert', 'Error: kein Platz'));
});

test('Sicherungshinweis: ohne Sicherung sichtbar, Antippen sichert, danach weg; Seitenleiste nennt den Tag', async () => {
  db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  jest.spyOn(db, 'sichern').mockReturnValue(new Uint8Array([1]));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { write } = ordner();
  await render(<App />);
  await fireEvent.press(screen.getByText(/^Noch keine Datensicherung/));
  await waitFor(() => expect(write).toHaveBeenCalled());
  expect(Date.parse(db.getSetting('gesichert')!)).toBeGreaterThan(Date.now() - 60_000);
  expect(screen.queryByText(/Datensicherung · /)).toBeNull();
  await fireEvent.press(screen.getByLabelText('Menü'));
  await fireEvent.press(screen.getByRole('tab', { name: 'Sicherung' }));
  expect(screen.getByText(`Zuletzt am ${new Date().toLocaleDateString('de-DE')}`)).toBeOnTheScreen();
});

test.each([
  ['30 Tage, ohne Messpunkte', 30, false, false],
  ['13 Tage', 13, true, false],
  ['15 Tage', 15, true, true],
])('Sicherungshinweis nach 14 Tagen, nie ohne Messpunkte: %s', async (_, tage, mitPunkt, sichtbar) => {
  if (mitPunkt) db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  db.setSetting('gesichert', new Date(Date.now() - tage * 864e5).toISOString());
  await render(<App />);
  expect(screen.queryByText(/^Letzte Datensicherung am /) !== null).toBe(sichtbar);
});

test('Einspielen: neue Messpunkte übernommen, doppelte übersprungen, Sicherung geschlossen', async () => {
  db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  globalThis.sicherung = Object.assign(memoryDb(), { closeSync: jest.fn() });
  datenbank.migrate(globalThis.sicherung);
  datenbank.insertMesspunkt(globalThis.sicherung, { zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  datenbank.insertMesspunkt(globalThis.sicherung, { zeit: '2026-01-02T07:00:00.000Z', sys: 131, dia: 86, puls: 61 });
  (File.pickFileAsync as jest.Mock).mockResolvedValue({ result: { bytes: () => new Uint8Array([1]) } });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<App />);
  await menue('Einspielen');
  await waitFor(() => expect(alert).toHaveBeenCalledWith('Eingespielt', '2 Messpunkte gelesen, 1 neu übernommen.'));
  expect(db.zaehlen()).toBe(2);
  expect(globalThis.sicherung.closeSync).toHaveBeenCalled();
  expect(screen.getAllByLabelText('1 Messpunkt')).toHaveLength(2);
});

test('Einspielen: Abbruch, fremde Datei und Sicherung einer neueren Version', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const pick = File.pickFileAsync as jest.Mock;
  pick.mockResolvedValue({ result: null });
  await render(<App />);
  await menue('Einspielen');
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(alert).not.toHaveBeenCalled();

  pick.mockResolvedValue({ result: { bytes: () => new Uint8Array([1]) } });
  globalThis.sicherung = Object.assign(memoryDb(), { closeSync: jest.fn() });
  await menue('Einspielen');
  await waitFor(() => expect(alert).toHaveBeenLastCalledWith('Nicht eingespielt', 'Keine Datensicherung dieser App.'));
  expect(globalThis.sicherung.closeSync).toHaveBeenCalled();

  globalThis.sicherung.execSync(`PRAGMA user_version = ${datenbank.MIGRATIONS.length + 1}`);
  await menue('Einspielen');
  await waitFor(() => expect(alert).toHaveBeenLastCalledWith('Nicht eingespielt', 'Die Sicherung stammt von einer neueren App-Version.'));
  expect(db.zaehlen()).toBe(0);
});

test('Export: CSV und XLSX in den Ordner, XLSX ins Teilen-Blatt; Wahl und letzter Export gespeichert', async () => {
  db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (Directory.pickDirectoryAsync as jest.Mock).mockRejectedValue(new Error('cancelled'));
  await render(<App />);
  await exportieren('CSV', 'Ordner');
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(alert).not.toHaveBeenCalled();
  expect(db.getSetting('exportiert')).toBeNull();

  const { createFile, write } = ordner();
  await exportieren('CSV', 'Ordner');
  await waitFor(() => expect(alert).toHaveBeenCalledWith('Gespeichert', '1 Messpunkte.'));
  expect(createFile).toHaveBeenLastCalledWith(expect.stringMatching(/\.csv$/), 'text/csv');
  expect(write.mock.calls[0][0]).toContain('128');

  await exportieren('XLSX', 'Ordner');
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
  expect(createFile).toHaveBeenLastCalledWith(expect.stringMatching(/\.xlsx$/), expect.stringContaining('spreadsheetml'));
  expect(write.mock.calls[1][0]).toBeInstanceOf(Uint8Array);

  await exportieren('XLSX', 'Teilen');
  await waitFor(() => expect(shareAsync).toHaveBeenCalledWith('file:///cache/datei', expect.objectContaining({ mimeType: expect.stringContaining('spreadsheetml') })));
  expect((File as unknown as jest.Mock).mock.calls.at(-1)).toEqual(['cache', expect.stringMatching(/^blutdruck-\d{4}-\d\d-\d\d\.xlsx$/)]);
  expect([db.getSetting('exportformat'), db.getSetting('exportziel')]).toEqual(['xlsx', 'teilen']);
  await fireEvent.press(screen.getByLabelText('Menü'));
  expect(screen.getByText(`Zuletzt am ${new Date().toLocaleDateString('de-DE')}: XLSX · geteilt`)).toBeOnTheScreen();
});

test('Export: PDF über den Druckdienst in den Ordner', async () => {
  db.insertMesspunkt({ zeit: FOTO.zeit.toISOString(), sys: 128, dia: 85, puls: 64 });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { createFile, write } = ordner();
  await render(<App />);
  await exportieren('PDF', 'Ordner');
  await waitFor(() => expect(alert).toHaveBeenCalledWith('Gespeichert', '1 Messpunkte.'));
  expect((printToFileAsync as jest.Mock).mock.calls[0][0].html).toContain('128/85');
  expect(createFile).toHaveBeenLastCalledWith(expect.stringMatching(/\.pdf$/), 'application/pdf');
  expect(write).toHaveBeenLastCalledWith(new Uint8Array([37]));
});

test('Fotos zum Nachlernen: korrigiertes mit bestätigten Werten, unlesbares verworfenes ohne, sicher gelesenes nicht', async () => {
  const galerie = [7, 12, 19].map((hour) => ({ ...FOTO, uri: `file:///cache/${hour}.jpg`, zeit: new Date(Date.UTC(2026, 0, 1, hour)), temporaer: false }));
  const gelesen: Record<string, Reading> = {
    [galerie[0].uri]: { values: [128, 85, 64], uncertain: [false, false, false] },
    [galerie[1].uri]: { values: [128, 85, 64], uncertain: [false, false, false] },
    [galerie[2].uri]: { values: [null, null, null], uncertain: [false, false, false] },
  };
  foto.importPhotos.mockResolvedValue(galerie);
  foto.recognize.mockImplementation(async (galeriefoto) => gelesen[galeriefoto.uri]);
  await render(<App />);
  await fireEvent.press(screen.getByLabelText('Fotos importieren'));
  await screen.findByText('Foto 1 von 3');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  await screen.findByText('Foto 2 von 3');
  await fireEvent.changeText(screen.getByLabelText('SYS'), '138');
  await fireEvent.press(screen.getByLabelText('Speichern'));
  await screen.findByText('Foto 3 von 3');
  await fireEvent.press(screen.getByLabelText('Verwerfen'));
  await waitFor(() => expect(aufgehoben()).toEqual([
    { zeit: galerie[1].zeit.toISOString(), sys: 138, dia: 85, puls: 64 },
    { zeit: galerie[2].zeit.toISOString(), sys: null, dia: null, puls: null },
  ]));
  expect(foto.jpeg.mock.calls.map(([galeriefoto]) => galeriefoto.uri)).toEqual([galerie[1].uri, galerie[2].uri]);
  await waitFor(() => expect(foto.discard).toHaveBeenCalledTimes(3));
  await fireEvent.press(screen.getByLabelText('Menü'));
  expect(screen.getByLabelText('2 Fotos zum Nachlernen')).toBeOnTheScreen();
});

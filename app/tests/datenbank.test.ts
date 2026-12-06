import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { FOTOS_SICHERN, FOTO_MIGRATIONS, MIGRATIONS, deleteMesspunkt, listArchivdateien, messpunkteZu, einspielen, getAktivesNetz, getAktivesNetzFormat, getSetting, hasMesspunkt, insertFoto, insertMesspunkt, insertNetz, listMessungen, listNetze, migrate, migrateFotos, setAktivesNetz, setSetting, updateMesspunkt, zaehlen, zaehlenFotos, zaehlenNeueFotos, type Netzeintrag } from '../src/datenbank';
import { memoryDb } from './sqlite';

const version = (db: ReturnType<typeof memoryDb>) => db.getFirstSync<{ user_version: number }>('PRAGMA user_version')!.user_version;

test('frische Datenbank: alle Migrationen, Messpunkte speichern, gruppieren, löschen', () => {
  const db = memoryDb();
  migrate(db);
  assert.equal(version(db), MIGRATIONS.length);
  insertMesspunkt(db, { zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60 });
  insertMesspunkt(db, { zeit: '2026-01-01T07:03:00.000Z', sys: 126, dia: 83, puls: 64 });
  insertMesspunkt(db, { zeit: '2026-01-01T19:00:00.000Z', sys: 120, dia: 80, puls: 58 });
  const [abend, morgen] = listMessungen(db);
  assert.equal(morgen.punkte.length, 2);
  assert.equal(abend.punkte.length, 1);
  deleteMesspunkt(db, morgen.punkte[0].id);
  assert.deepEqual(listMessungen(db).map((m) => m.punkte.length), [1, 1]);
});

test('derselbe Messpunkt wird nur einmal gespeichert', () => {
  const db = memoryDb();
  migrate(db);
  const p = { zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60 };
  assert.equal(hasMesspunkt(db, p), false);
  insertMesspunkt(db, p);
  insertMesspunkt(db, p);
  insertMesspunkt(db, { ...p, puls: 61 });
  assert.equal(hasMesspunkt(db, p), true);
  assert.equal(hasMesspunkt(db, { ...p, zeit: '2026-01-01T07:00:01.000Z' }), false);
  assert.deepEqual(listMessungen(db)[0].punkte.map((x) => x.puls), [60, 61]);
});

test('Messpunkt bearbeiten: Zeit und Werte ändern sich; gleicht er einem anderen, bleibt einer', () => {
  const db = memoryDb();
  migrate(db);
  const zeit = '2026-01-01T07:00:00.000Z';
  insertMesspunkt(db, { zeit, sys: 130, dia: 85, puls: 60 });
  insertMesspunkt(db, { zeit, sys: 180, dia: 85, puls: 60 });
  const [a, b] = listMessungen(db)[0].punkte;
  const spaeter = '2026-01-01T07:05:00.000Z';
  updateMesspunkt(db, b.id, { zeit: spaeter, sys: 131, dia: 86, puls: 61 });
  assert.deepEqual(listMessungen(db)[0].punkte.map((p) => [p.zeit, p.sys, p.dia, p.puls]), [[zeit, 130, 85, 60], [spaeter, 131, 86, 61]]);
  updateMesspunkt(db, b.id, { zeit, sys: a.sys, dia: a.dia, puls: a.puls });
  assert.equal(zaehlen(db), 1);
});

test('Datenbank im Stand der ersten App-Version wird ohne Verlust migriert', () => {
  const db = memoryDb();
  migrate(db, 1);
  db.runSync("INSERT INTO messpunkt (zeit, sys, dia, puls, arm) VALUES ('2026-01-01T07:00:00.000Z', 130, 85, 60, 'links')");
  migrate(db);
  assert.equal(version(db), MIGRATIONS.length);
  const columns = db.getAllSync<{ name: string }>('PRAGMA table_info(messpunkt)').map((c) => c.name);
  assert.deepEqual(columns, ['id', 'zeit', 'sys', 'dia', 'puls']);
  assert.deepEqual(listMessungen(db)[0].punkte.map(({ sys, dia, puls }) => [sys, dia, puls]), [[130, 85, 60]]);
});

test('Doppelte aus älteren Ständen: Migration behält den ersten, danach verhindert der Index neue', () => {
  const db = memoryDb();
  migrate(db, 3);
  const zeile = "('2026-01-01T07:00:00.000Z', 130, 85, 60)";
  db.runSync(`INSERT INTO messpunkt (zeit, sys, dia, puls) VALUES ${zeile}, ${zeile}, ('2026-01-01T07:03:00.000Z', 126, 83, 64)`);
  migrate(db);
  assert.equal(zaehlen(db), 2);
  assert.throws(() => db.runSync(`INSERT INTO messpunkt (zeit, sys, dia, puls) VALUES ${zeile}`));
});

test('migrate ist wiederholbar', () => {
  const db = memoryDb();
  migrate(db);
  migrate(db);
  assert.equal(version(db), MIGRATIONS.length);
});

test('Einstellungen: fehlend, setzen, überschreiben', () => {
  const db = memoryDb();
  migrate(db);
  assert.equal(getSetting(db, 'theme'), null);
  setSetting(db, 'theme', 'dark');
  setSetting(db, 'theme', 'light');
  assert.equal(getSetting(db, 'theme'), 'light');
});

test('Datensicherung einspielen: ergänzt, überspringt Doppelte und ungültige Werte', () => {
  const p = { zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60 };
  const ziel = memoryDb();
  migrate(ziel);
  insertMesspunkt(ziel, p);
  const quelle = memoryDb();
  migrate(quelle);
  insertMesspunkt(quelle, p);
  insertMesspunkt(quelle, { ...p, zeit: '2026-01-02T07:00:00.000Z' });
  quelle.runSync("INSERT INTO messpunkt (zeit, sys, dia, puls) VALUES ('kaputt', 1, 2, 3), ('2026-01-03T07:00:00.000Z', 'x', 2, 3)");
  assert.deepEqual(einspielen(ziel, quelle), { gelesen: 2, neu: 1 });
  assert.equal(zaehlen(ziel), 2);
});

test('Datensicherung im Stand der ersten App-Version wird migriert und eingespielt', () => {
  const quelle = memoryDb();
  migrate(quelle, 1);
  quelle.runSync("INSERT INTO messpunkt (zeit, sys, dia, puls, arm) VALUES ('2026-01-01T07:00:00.000Z', 130, 85, 60, 'links')");
  const ziel = memoryDb();
  migrate(ziel);
  assert.deepEqual(einspielen(ziel, quelle), { gelesen: 1, neu: 1 });
});

test('Sicherung einer neueren App-Version oder fremde Datenbank: nichts übernommen', () => {
  const ziel = memoryDb();
  migrate(ziel);
  const neuer = memoryDb();
  migrate(neuer);
  neuer.execSync(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
  assert.equal(einspielen(ziel, neuer), 'zu neu');
  const fremd = memoryDb();
  fremd.execSync('CREATE TABLE rezept (name TEXT)');
  assert.throws(() => einspielen(ziel, fremd));
  assert.equal(zaehlen(ziel), 0);
});

test('Fotos: eigenes Schema mit eigenem Migrationsstand, Bytes unverändert, nicht in der Messwert-Datenbank', () => {
  const db = memoryDb();
  migrate(db);
  migrateFotos(db);
  migrateFotos(db);
  assert.equal(db.getFirstSync<{ user_version: number }>('PRAGMA fotos.user_version')!.user_version, FOTO_MIGRATIONS.length);
  assert.equal(version(db), MIGRATIONS.length);
  const jpeg = new Uint8Array([0xff, 0xd8, 0, 1, 0xff, 0xd9]);
  insertFoto(db, { zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60, jpeg });
  insertFoto(db, { zeit: '2026-01-01T07:05:00.000Z', sys: null, dia: null, puls: null, jpeg });
  const fotos = db.getAllSync<{ sys: number | null; puls: number | null; jpeg: Uint8Array }>('SELECT sys, puls, jpeg FROM fotos.foto ORDER BY id');
  assert.deepEqual(fotos.map((foto) => [foto.sys, foto.puls]), [[130, 60], [null, null]]);
  assert.equal(zaehlenFotos(db), 2);
  assert.deepEqual(new Uint8Array(fotos[0].jpeg), jpeg);
  assert.equal(db.getFirstSync("SELECT 1 FROM main.sqlite_master WHERE name = 'foto'"), null);
});

test('Fotodatei sichern: eigene Verbindung, eigenständige Datei mit Fotos und Migrationsstand, Ziel darf nicht existieren', (context) => {
  const ordner = mkdtempSync(join(tmpdir(), 'fotos-'));
  context.after(() => rmSync(ordner, { recursive: true }));
  const db = memoryDb(join(ordner, 'fotos.db'));
  migrate(db);
  migrateFotos(db);
  const jpeg = new Uint8Array([0xff, 0xd8, 7, 0xff, 0xd9]);
  insertFoto(db, { zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60, jpeg });
  insertFoto(db, { zeit: '2026-01-01T07:05:00.000Z', sys: null, dia: null, puls: null, jpeg, datei: 'a.jpg' });
  const fotodatei = new DatabaseSync(join(ordner, 'fotos.db'));
  context.after(() => fotodatei.close());
  const pfad = join(ordner, 'kopie.db');
  fotodatei.prepare(FOTOS_SICHERN).run(pfad);
  const kopie = new DatabaseSync(pfad, { readOnly: true });
  assert.equal((kopie.prepare('SELECT COUNT(*) AS anzahl FROM foto').get() as { anzahl: number }).anzahl, 2);
  assert.equal((kopie.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, FOTO_MIGRATIONS.length);
  assert.equal(kopie.prepare("SELECT 1 FROM sqlite_master WHERE name = 'messpunkt'").get(), undefined);
  kopie.close();
  assert.throws(() => fotodatei.prepare(FOTOS_SICHERN).run(pfad), /output file already exists/);
});

test('Archivfotos: Dateiname eindeutig, Fotos ohne Dateinamen beliebig viele', () => {
  const db = memoryDb();
  migrate(db);
  migrateFotos(db);
  const foto = { zeit: '2025-08-05T06:02:40.000Z', sys: null, dia: null, puls: null, jpeg: new Uint8Array([0xff, 0xd8]) };
  insertFoto(db, foto);
  insertFoto(db, foto);
  insertFoto(db, { ...foto, datei: '20250805_080240.jpg' });
  assert.throws(() => insertFoto(db, { ...foto, datei: '20250805_080240.jpg' }), /UNIQUE/);
  assert.deepEqual(listArchivdateien(db), ['20250805_080240.jpg']);
  assert.equal(zaehlenFotos(db), 3);
});

test('messpunkteZu: alle Messpunkte genau dieser Zeit', () => {
  const db = memoryDb();
  migrate(db);
  const zeit = '2025-08-05T06:02:40.000Z';
  insertMesspunkt(db, { zeit, sys: 128, dia: 85, puls: 64 });
  insertMesspunkt(db, { zeit: '2025-08-05T06:02:41.000Z', sys: 130, dia: 85, puls: 64 });
  assert.deepEqual(messpunkteZu(db, zeit).map((punkt) => ({ ...punkt })), [{ sys: 128, dia: 85, puls: 64 }]);
  insertMesspunkt(db, { zeit, sys: 131, dia: 86, puls: 64 });
  assert.equal(messpunkteZu(db, zeit).length, 2);
});

const netz = (bis: number): Netzeintrag => ({
  art: 'leser', zeit: '2026-12-01T07:00:00.000Z', bis, kennzahlen: { gelesen: 470, still_falsch: 1 }, app: '1.0', format: 1, gewichte: new Uint8Array([bis, 2, 3]),
});

test('Netze: neu ist nicht aktiv, höchstens eins aktiv, zurück auf klassisch', () => {
  const db = memoryDb();
  migrate(db);
  const erstes = insertNetz(db, netz(10));
  const zweites = insertNetz(db, netz(20));
  assert.equal(getAktivesNetz(db, 'leser'), null);
  setAktivesNetz(db, 'leser', erstes);
  setAktivesNetz(db, 'leser', zweites);
  const aktiv = getAktivesNetz(db, 'leser')!;
  assert.equal(aktiv.id, zweites);
  assert.deepEqual({ ...getAktivesNetzFormat(db, 'leser') }, { id: zweites, format: 1 });
  assert.deepEqual(aktiv.kennzahlen, { gelesen: 470, still_falsch: 1 });
  assert.deepEqual(new Uint8Array(aktiv.gewichte), new Uint8Array([20, 2, 3]));
  assert.deepEqual(listNetze(db, 'leser').map((eintrag) => [eintrag.id, eintrag.aktiv]), [[zweites, true], [erstes, false]]);
  assert.throws(() => db.runSync('UPDATE netz SET aktiv = 1'));
  setAktivesNetz(db, 'leser', null);
  assert.equal(getAktivesNetz(db, 'leser'), null);
  assert.equal(getAktivesNetzFormat(db, 'leser'), null);
});

test('Netze: je Art bleiben das aktive und die letzten fünf', () => {
  const db = memoryDb();
  migrate(db);
  const erstes = insertNetz(db, netz(1));
  insertNetz(db, netz(2));
  setAktivesNetz(db, 'leser', erstes);
  for (let i = 3; i <= 8; i++) insertNetz(db, netz(i));
  assert.deepEqual(listNetze(db, 'leser').map((eintrag) => eintrag.bis), [8, 7, 6, 5, 4, 1]);
});

test('neue Fotos: höher als das höchste bis aller Netze, ohne Netz alle', () => {
  const db = memoryDb();
  migrate(db);
  migrateFotos(db);
  const jpeg = new Uint8Array([0xff, 0xd8]);
  for (let i = 0; i < 4; i++) insertFoto(db, { zeit: '2020-01-01T07:00:00.000Z', sys: null, dia: null, puls: null, jpeg });
  assert.equal(zaehlenNeueFotos(db), 4);
  insertNetz(db, netz(3));
  insertNetz(db, netz(1));
  assert.equal(zaehlenNeueFotos(db), 1);
});

test('neue Fotos nach Wiederherstellung: Netze mit hohem bis, leere Fotodatei, das neue Foto zählt als neu', () => {
  const db = memoryDb();
  migrate(db);
  migrateFotos(db);
  insertNetz(db, netz(1500));
  insertFoto(db, { zeit: '2026-12-01T07:00:00.000Z', sys: null, dia: null, puls: null, jpeg: new Uint8Array([0xff, 0xd8]) });
  assert.equal(zaehlenNeueFotos(db), 1);
});

test('Datensicherung einspielen übernimmt keine Netze', () => {
  const quelle = memoryDb();
  migrate(quelle);
  insertNetz(quelle, netz(1));
  insertMesspunkt(quelle, { zeit: '2026-01-01T07:00:00.000Z', sys: 130, dia: 85, puls: 60 });
  const ziel = memoryDb();
  migrate(ziel);
  assert.deepEqual(einspielen(ziel, quelle), { gelesen: 1, neu: 1 });
  assert.deepEqual(listNetze(ziel, 'leser'), []);
});

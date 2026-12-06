// Schema und Abfragen, unabhängig vom SQLite-Treiber: in der App expo-sqlite, in Tests node:sqlite.
import { gruppieren, type Messpunkt, type Messung } from './messung';

export type Param = string | number | null | Uint8Array;

/** Die Teilmenge der synchronen API von expo-sqlite (SQLiteDatabase), die hier gebraucht wird. */
export interface Sql {
  execSync(source: string): void;
  runSync(source: string, ...params: Param[]): unknown;
  getFirstSync<T>(source: string, ...params: Param[]): T | null;
  getAllSync<T>(source: string, ...params: Param[]): T[];
  withTransactionSync(task: () => void): void;
}

// Schema-Version in PRAGMA user_version; jede Migration hebt sie um eins. Nie ändern, nur anhängen:
// auf dem Handy liegt eine Datenbank mit dem Stand der zuletzt installierten App.
export const MIGRATIONS = [
  `CREATE TABLE messpunkt (
     id INTEGER PRIMARY KEY,
     zeit TEXT NOT NULL,      -- ISO 8601, UTC
     sys INTEGER NOT NULL,
     dia INTEGER NOT NULL,
     puls INTEGER NOT NULL,
     arm TEXT CHECK (arm IN ('links', 'rechts'))
   )`,
  'ALTER TABLE messpunkt DROP COLUMN arm',
  'CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  // ältere Stände konnten Doppelte enthalten; ohne Aufräumen scheitert der Index beim Start
  `DELETE FROM messpunkt WHERE id NOT IN (SELECT MIN(id) FROM messpunkt GROUP BY zeit, sys, dia, puls);
   CREATE UNIQUE INDEX messpunkt_eindeutig ON messpunkt (zeit, sys, dia, puls)`,
  // Netze in der Hauptdatei, nicht bei den Fotos: sie sollen mitgesichert werden (~0,5 MB je Netz).
  `CREATE TABLE netz (
     id INTEGER PRIMARY KEY,
     art TEXT NOT NULL,
     zeit TEXT NOT NULL,      -- Ende des Trainings, ISO 8601, UTC
     bis INTEGER NOT NULL,    -- höchste im Training verwendete fotos.foto.id
     kennzahlen TEXT NOT NULL, -- JSON, wie die Trainingsseite sie schickt
     app TEXT NOT NULL,
     format INTEGER NOT NULL,
     gewichte BLOB NOT NULL,
     aktiv INTEGER NOT NULL DEFAULT 0
   );
   CREATE UNIQUE INDEX netz_aktiv ON netz (art) WHERE aktiv`,
];

// Fotos zum Nachlernen in eigener Datei, angehängt als Schema fotos: Die Sicherung der Messwerte
// bleibt klein. Werte je Foto selbst, ohne Verweis auf messpunkt: Fremdschlüssel gelten nicht über
// Dateigrenzen, und einspielen() vergibt neue IDs.
export const FOTO_MIGRATIONS = [
  `CREATE TABLE fotos.foto (
     id INTEGER PRIMARY KEY,
     zeit TEXT NOT NULL,      -- Aufnahmezeitpunkt, ISO 8601, UTC
     sys INTEGER,             -- bestätigte Werte; leer bei verworfenem Foto
     dia INTEGER,
     puls INTEGER,
     jpeg BLOB NOT NULL       -- wie die Erkennung es sieht: lange Seite 1200 px
   )`,
  // Dateiname eines hochgeladenen Archivfotos; sonst leer. Eindeutig: Ein Upload lässt sich wiederholen.
  `ALTER TABLE fotos.foto ADD COLUMN datei TEXT;
   CREATE UNIQUE INDEX fotos.foto_datei ON foto (datei)`,
];

function migrieren(db: Sql, schema: string, migrations: string[], upTo: number) {
  const { user_version } = db.getFirstSync<{ user_version: number }>(`PRAGMA ${schema}.user_version`)!;
  for (let v = user_version; v < upTo; v++) {
    db.withTransactionSync(() => {
      db.execSync(migrations[v]);
      db.execSync(`PRAGMA ${schema}.user_version = ${v + 1}`);
    });
  }
}

export const migrate = (db: Sql, upTo = MIGRATIONS.length) => migrieren(db, 'main', MIGRATIONS, upTo);
/** Verlangt das angehängte Schema fotos. */
export const migrateFotos = (db: Sql) => migrieren(db, 'fotos', FOTO_MIGRATIONS, FOTO_MIGRATIONS.length);

export type Fotoeintrag = { zeit: string; sys: number | null; dia: number | null; puls: number | null; jpeg: Uint8Array; datei?: string };

// id über jedem netz.bis: Das Google-Backup stellt die Netze wieder her, fotos.db nicht. Fingen die
// IDs wieder bei 1 an, gälten neue Fotos bis zum alten bis als schon gelernt (zaehlenNeueFotos()).
export function insertFoto(db: Sql, foto: Fotoeintrag) {
  db.runSync(`INSERT INTO fotos.foto (id, zeit, sys, dia, puls, jpeg, datei) VALUES (
      MAX((SELECT COALESCE(MAX(id), 0) FROM fotos.foto), (SELECT COALESCE(MAX(bis), 0) FROM netz)) + 1, ?, ?, ?, ?, ?, ?)`,
    foto.zeit, foto.sys, foto.dia, foto.puls, foto.jpeg, foto.datei ?? null);
}

/** Auf einer Verbindung zu fotos.db: stimmige Kopie; Parameter ist der Zielpfad, eine vorhandene Datei lässt VACUUM scheitern. */
export const FOTOS_SICHERN = 'VACUUM INTO ?';

/** Dateinamen der hochgeladenen Archivfotos. */
export function listArchivdateien(db: Sql): string[] {
  return db.getAllSync<{ datei: string }>('SELECT datei FROM fotos.foto WHERE datei IS NOT NULL').map((zeile) => zeile.datei);
}

/** Legt nichts an, wenn derselbe Messpunkt schon existiert: ein Foto lässt sich mehrfach importieren. */
export function insertMesspunkt(db: Sql, p: Omit<Messpunkt, 'id'>) {
  db.runSync('INSERT OR IGNORE INTO messpunkt (zeit, sys, dia, puls) VALUES (?, ?, ?, ?)', p.zeit, p.sys, p.dia, p.puls);
}

export function messpunkteZu(db: Sql, zeit: string): Pick<Messpunkt, 'sys' | 'dia' | 'puls'>[] {
  return db.getAllSync('SELECT sys, dia, puls FROM messpunkt WHERE zeit = ?', zeit);
}

export function hasMesspunkt(db: Sql, p: Omit<Messpunkt, 'id'>): boolean {
  return db.getFirstSync('SELECT 1 FROM messpunkt WHERE zeit = ? AND sys = ? AND dia = ? AND puls = ?', p.zeit, p.sys, p.dia, p.puls) !== null;
}

/** Gleicht er danach einem anderen Messpunkt derselben Zeit, bleibt nur einer. */
export function updateMesspunkt(db: Sql, id: number, p: Omit<Messpunkt, 'id'>) {
  db.runSync('UPDATE OR REPLACE messpunkt SET zeit = ?, sys = ?, dia = ?, puls = ? WHERE id = ?', p.zeit, p.sys, p.dia, p.puls, id);
}

export function deleteMesspunkt(db: Sql, id: number) {
  db.runSync('DELETE FROM messpunkt WHERE id = ?', id);
}

export function zaehlen(db: Sql): number {
  return db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM messpunkt')!.n;
}

export function zaehlenFotos(db: Sql): number {
  return db.getFirstSync<{ anzahl: number }>('SELECT COUNT(*) AS anzahl FROM fotos.foto')!.anzahl;
}

const gueltig = (p: Omit<Messpunkt, 'id'>) =>
  typeof p.zeit === 'string' && !Number.isNaN(Date.parse(p.zeit)) && [p.sys, p.dia, p.puls].every(Number.isInteger);

/**
 * Ergänzt die Messpunkte einer Datensicherung; Doppelte überspringt insertMesspunkt.
 * 'zu neu': Sicherung einer neueren App-Version. Wirft bei einer fremden Datenbank.
 */
export function einspielen(ziel: Sql, quelle: Sql): { gelesen: number; neu: number } | 'zu neu' {
  const { user_version } = quelle.getFirstSync<{ user_version: number }>('PRAGMA user_version')!;
  if (user_version > MIGRATIONS.length) return 'zu neu';
  if (user_version < 1) throw new Error('not a backup of this app');
  migrate(quelle);
  const punkte = quelle.getAllSync<Omit<Messpunkt, 'id'>>('SELECT zeit, sys, dia, puls FROM messpunkt').filter(gueltig);
  const vorher = zaehlen(ziel);
  ziel.withTransactionSync(() => punkte.forEach((p) => insertMesspunkt(ziel, p)));
  return { gelesen: punkte.length, neu: zaehlen(ziel) - vorher };
}

/** Messungen, neueste zuerst. */
export function listMessungen(db: Sql): Messung[] {
  return gruppieren(db.getAllSync<Messpunkt>('SELECT * FROM messpunkt ORDER BY zeit'));
}

export type NetzArt = 'leser';
export type Netzeintrag = { art: NetzArt; zeit: string; bis: number; kennzahlen: unknown; app: string; format: number; gewichte: Uint8Array };
export type Netz = Omit<Netzeintrag, 'gewichte'> & { id: number; aktiv: boolean };

// Über 25 MB sichert das Google-Backup gar nichts mehr.
const BEHALTEN = 5;

/** Neues Netz, nicht aktiv. Je Art bleiben das aktive und die letzten BEHALTEN; ältere werden gelöscht. */
export function insertNetz(db: Sql, netz: Netzeintrag): number {
  let id = 0;
  db.withTransactionSync(() => {
    db.runSync('INSERT INTO netz (art, zeit, bis, kennzahlen, app, format, gewichte) VALUES (?, ?, ?, ?, ?, ?, ?)',
      netz.art, netz.zeit, netz.bis, JSON.stringify(netz.kennzahlen), netz.app, netz.format, netz.gewichte);
    id = db.getFirstSync<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
    db.runSync('DELETE FROM netz WHERE art = ? AND NOT aktiv AND id NOT IN (SELECT id FROM netz WHERE art = ? ORDER BY id DESC LIMIT ?)',
      netz.art, netz.art, BEHALTEN);
  });
  return id;
}

type NetzZeile = Omit<Netz, 'kennzahlen' | 'aktiv'> & { kennzahlen: string; aktiv: number };
const alsNetz = ({ kennzahlen, aktiv, ...rest }: NetzZeile): Netz => ({ ...rest, kennzahlen: JSON.parse(kennzahlen), aktiv: aktiv === 1 });

/** Ohne Gewichte, neueste zuerst. */
export function listNetze(db: Sql, art: NetzArt): Netz[] {
  return db.getAllSync<NetzZeile>(
    'SELECT id, art, zeit, bis, kennzahlen, app, format, aktiv FROM netz WHERE art = ? ORDER BY id DESC', art).map(alsNetz);
}

export function getAktivesNetz(db: Sql, art: NetzArt): (Netz & { gewichte: Uint8Array }) | null {
  const zeile = db.getFirstSync<NetzZeile & { gewichte: Uint8Array }>('SELECT * FROM netz WHERE art = ? AND aktiv', art);
  return zeile && { ...alsNetz(zeile), gewichte: zeile.gewichte };
}

/** Ohne Gewichte und Kennzahlen: die App fragt es je Foto ab. */
export function getAktivesNetzFormat(db: Sql, art: NetzArt): { id: number; format: number } | null {
  return db.getFirstSync('SELECT id, format FROM netz WHERE art = ? AND aktiv', art);
}

/** null: kein Netz, die App liest klassisch. */
export function setAktivesNetz(db: Sql, art: NetzArt, id: number | null) {
  db.withTransactionSync(() => {
    db.runSync('UPDATE netz SET aktiv = 0 WHERE art = ?', art);
    if (id !== null) db.runSync('UPDATE netz SET aktiv = 1 WHERE art = ? AND id = ?', art, id);
  });
}

/** Fotos, die noch kein Netz gesehen hat. Über foto.id statt Zeit: ein Archivfoto trägt eine alte Aufnahmezeit. */
export function zaehlenNeueFotos(db: Sql): number {
  return db.getFirstSync<{ anzahl: number }>('SELECT COUNT(*) AS anzahl FROM fotos.foto WHERE id > (SELECT COALESCE(MAX(bis), 0) FROM netz)')!.anzahl;
}

export function getSetting(db: Sql, key: string): string | null {
  return db.getFirstSync<{ value: string }>('SELECT value FROM setting WHERE key = ?', key)?.value ?? null;
}

export function setSetting(db: Sql, key: string, value: string) {
  db.runSync('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
}

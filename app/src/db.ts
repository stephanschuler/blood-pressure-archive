import { defaultDatabaseDirectory, deserializeDatabaseSync, openDatabaseAsync, openDatabaseSync } from 'expo-sqlite';
import { useSyncExternalStore } from 'react';

import * as d from './datenbank';
import type { Fotoeintrag, NetzArt, Netzeintrag } from './datenbank';
import type { Messpunkt } from './messung';

export type { Messung } from './messung';

const db = openDatabaseSync('blutdruck.db');
db.execSync(`ATTACH DATABASE '${defaultDatabaseDirectory}/fotos.db' AS fotos`);
// Schreibt db in fotos, während sichernFotos() liest: warten statt SQLITE_BUSY.
db.execSync('PRAGMA busy_timeout = 30000');

// Zähler für Fotos und Netze: Fotos kommen auch ohne Render von Main an, etwa als Archivfotos.
let stand = 0;
const hoerer = new Set<() => void>();
const geaendert = () => { stand++; hoerer.forEach((benachrichtigen) => benachrichtigen()); };
/** Rendert neu nach jedem insertFoto(), insertNetz() und setAktivesNetz(). */
export const useFotosUndNetze = () => useSyncExternalStore(
  (benachrichtigen) => { hoerer.add(benachrichtigen); return () => { hoerer.delete(benachrichtigen); }; },
  () => stand,
);

export function migrate() {
  d.migrate(db);
  d.migrateFotos(db);
}
export const insertFoto = (foto: Fotoeintrag) => { d.insertFoto(db, foto); geaendert(); };
export const listArchivdateien = () => d.listArchivdateien(db);
export const messpunkteZu = (zeit: string) => d.messpunkteZu(db, zeit);
export const insertMesspunkt = (p: Omit<Messpunkt, 'id'>) => d.insertMesspunkt(db, p);
export const hasMesspunkt = (p: Omit<Messpunkt, 'id'>) => d.hasMesspunkt(db, p);
export const updateMesspunkt = (id: number, p: Omit<Messpunkt, 'id'>) => d.updateMesspunkt(db, id, p);
export const deleteMesspunkt = (id: number) => d.deleteMesspunkt(db, id);
export const listMessungen = () => d.listMessungen(db);
export const getSetting = (key: string) => d.getSetting(db, key);
export const setSetting = (key: string, value: string) => d.setSetting(db, key, value);
export const zaehlen = () => d.zaehlen(db);
export const zaehlenFotos = () => d.zaehlenFotos(db);
export const zaehlenNeueFotos = () => d.zaehlenNeueFotos(db);
export const insertNetz = (netz: Netzeintrag) => { const id = d.insertNetz(db, netz); geaendert(); return id; };
export const listNetze = (art: NetzArt) => d.listNetze(db, art);
export const getAktivesNetz = (art: NetzArt) => d.getAktivesNetz(db, art);
export const getAktivesNetzFormat = (art: NetzArt) => d.getAktivesNetzFormat(db, art);
export const setAktivesNetz = (art: NetzArt, id: number | null) => { d.setAktivesNetz(db, art, id); geaendert(); };
export const sichern = () => db.serializeSync();

// Eigene Verbindung: Für ~340 MB bei 1.500 Fotos hielte VACUUM sonst die Verbindung db und mit ihr jeden
// synchronen Aufruf an.
export async function sichernFotos(pfad: string) {
  const fotos = await openDatabaseAsync('fotos.db');
  try {
    await fotos.execAsync('PRAGMA busy_timeout = 30000');
    await fotos.runAsync(d.FOTOS_SICHERN, pfad);
  } finally {
    await fotos.closeAsync();
  }
}

/** Siehe einspielen() in datenbank.ts; die Sicherung liegt dabei nur im Speicher. */
export function einspielen(bytes: Uint8Array) {
  const quelle = deserializeDatabaseSync(bytes);
  try {
    return d.einspielen(db, quelle);
  } finally {
    quelle.closeSync();
  }
}

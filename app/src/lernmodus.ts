import { File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';

import Lernmodus from '../modules/lernmodus';
import { KOPFZEILE as FOTO_KOPFZEILE, parseBegleitdaten, werteWaehlen, type Begleitdaten } from './archiv';
import { beantworten, type Ergebnis, type Route } from './bruecke';
import type { NetzArt } from './datenbank';
import { getAktivesNetz, insertFoto, listArchivdateien, listNetze, messpunkteZu, sichernFotos } from './db';
import { exifTime } from './exif';
import { jpeg } from './foto';
import { KOPFZEILE, regelVerletzt, vorschlag, type Vorschlag } from './netze';
import { vorschlagen } from './netzwahl';
import { VERSION } from './seitenleiste';

const ROUTEN: Route[] = [
  { method: 'GET', path: /\/info/, handle: () => ({ status: 200, json: { version: VERSION } }) },
  // Weg der Bytes in beide Richtungen, ohne Daten der App
  { method: 'PUT', path: /\/echo/, handle: ({ datei }) => ({ status: 200, datei: datei ?? undefined }) },
  { method: 'GET', path: /\/netze\/(leser)/, handle: (_, [, art]) => ({ status: 200, json: listNetze(art as NetzArt) }) },
  { method: 'GET', path: /\/netze\/(leser)\/aktiv/, handle: (_, [, art]) => aktiveGewichte(art as NetzArt) },
  { method: 'PUT', path: /\/netze\/(leser)/, handle: ({ datei, headers }, [, art]) => empfangen(art as NetzArt, datei, headers[KOPFZEILE]) },
  { method: 'GET', path: /\/archiv/, handle: () => ({ status: 200, json: listArchivdateien() }) },
  { method: 'PUT', path: /\/archiv/, handle: ({ datei, headers }) => archivfoto(datei, headers[FOTO_KOPFZEILE]) },
  { method: 'GET', path: /\/fotos\.db/, handle: fotodatei },
];

/** Einmal beim Start: Der Server fragt auch, während die Seitenleiste zu ist. */
export function verbinden() {
  Lernmodus.addListener('onAnfrage', async (anfrage) => Lernmodus.antworten(anfrage.id, await beantworten(ROUTEN, anfrage)));
}

// Die Brücke streamt nur Dateien; je Netz-ID einmal in den Cache, die Gewichte einer ID ändern sich nie.
function aktiveGewichte(art: NetzArt): Ergebnis {
  const netz = getAktivesNetz(art);
  if (!netz) return { status: 204 };
  const datei = new File(Paths.cache, `netz-${netz.id}.bin`);
  if (!datei.exists || datei.size !== netz.gewichte.length) {
    datei.create({ overwrite: true });
    datei.write(netz.gewichte);
  }
  return { status: 200, datei: datei.uri };
}

/** Sicherung der Fotodatei; die Bytes laufen nicht durch JS. Je Abruf eine eigene Kopie, Kotlin löscht sie nach dem Senden. */
async function fotodatei(): Promise<Ergebnis> {
  const datei = new File(Paths.cache, `fotos-${Date.now()}.db`);
  try {
    // VACUUM INTO will einen Pfad, keine URI.
    await sichernFotos(decodeURI(datei.uri.replace(/^file:\/\//, '')));
  } catch (error) {
    if (datei.exists) datei.delete();
    throw error;
  }
  return { status: 200, datei: datei.uri, temporaer: true };
}

/** Übernommen wird erst auf Tipp im Modal; die Antwort sagt nur, ob die Regel es dort zulässt. */
async function empfangen(art: NetzArt, datei: string | null, kopf: string | undefined): Promise<Ergebnis> {
  let neuerVorschlag: Vorschlag;
  try {
    neuerVorschlag = vorschlag(art, datei ? await new File(datei).bytes() : new Uint8Array(0), kopf, VERSION);
  } catch (error) {
    return { status: 422, json: { fehler: error instanceof Error ? error.message : String(error) } };
  }
  vorschlagen(neuerVorschlag);
  return { status: 202, json: { grund: regelVerletzt(neuerVorschlag.kennzahlen, listNetze(art).find((netz) => netz.aktiv)?.id ?? null) } };
}

/** Archivfoto als Kopie, verkleinert wie bei der Aufnahme; 200 heißt schon da, 201 neu mit der Quelle der Werte. */
async function archivfoto(datei: string | null, kopf: string | undefined): Promise<Ergebnis> {
  let begleitdaten: Begleitdaten;
  try {
    begleitdaten = parseBegleitdaten(kopf);
  } catch (error) {
    return { status: 422, json: { fehler: error instanceof Error ? error.message : String(error) } };
  }
  try {
    if (listArchivdateien().includes(begleitdaten.datei)) return { status: 200, json: { schonDa: true } };
    if (!datei) return { status: 422, json: { fehler: 'body missing' } };
    const zeit = exifTime(Lernmodus.exif(datei));
    if (!zeit) return { status: 422, json: { fehler: 'no EXIF time' } };
    const { werte, quelle } = werteWaehlen(begleitdaten, messpunkteZu(zeit.toISOString()));
    const bytes = await jpeg({ uri: datei, zeit, zeitAngenommen: false, temporaer: false });
    insertFoto({ zeit: zeit.toISOString(), sys: werte?.[0] ?? null, dia: werte?.[1] ?? null, puls: werte?.[2] ?? null, jpeg: bytes, datei: begleitdaten.datei });
    return { status: 201, json: { quelle } };
  } finally {
    archivstandSetzen(begleitdaten);
  }
}

export type Archivstand = Pick<Begleitdaten, 'nr' | 'gesamt'>;
let archivstand: Archivstand | null = null;
let ausgeblendet = false;
const archivhoerer = new Set<() => void>();

function archivstandSetzen({ nr, gesamt }: Archivstand) {
  if (nr === 1) ausgeblendet = false;
  archivstand = ausgeblendet && nr < gesamt ? null : { nr, gesamt };
  archivhoerer.forEach((benachrichtigen) => benachrichtigen());
}

/** Bis ein neuer Lauf beginnt oder dieser fertig ist. */
export function archivstandAusblenden() {
  ausgeblendet = true;
  archivstand = null;
  archivhoerer.forEach((benachrichtigen) => benachrichtigen());
}

export const useArchivstand = () => useSyncExternalStore(
  (benachrichtigen) => { archivhoerer.add(benachrichtigen); return () => { archivhoerer.delete(benachrichtigen); }; },
  () => archivstand,
);

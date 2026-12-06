import { File, Paths } from 'expo-file-system';

import Lernmodus from '../modules/lernmodus';
import { beantworten, type Ergebnis, type Route } from './bruecke';
import type { NetzArt } from './datenbank';
import { getAktivesNetz, listNetze } from './db';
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

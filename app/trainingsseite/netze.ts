// Netze mit dem Handy tauschen: holen zum Vergleich, senden zur Prüfung und Übernahme auf dem Handy.
import type { Netz, NetzArt } from '../src/datenbank';
import { fromBytes } from '../src/erkennung/ziffernleser';
import { KOPFZEILE, type Begleitdaten, type Kennzahlen, type Zaehlung } from '../src/netze';
import { abrufen } from './fotos';

export type Netzstand = { netze: Netz[]; aktiv: { netz: Netz; gewichte: Uint8Array } | null };

/** Liste je Art, dazu die Gewichte des aktiven Netzes (geprüft mit fromBytes). */
export async function holen(fetch: typeof globalThis.fetch, art: NetzArt): Promise<Netzstand> {
  const netze: Netz[] = await (await abrufen(fetch, `/netze/${art}`)).json();
  const netz = netze.find((kandidat) => kandidat.aktiv);
  if (!netz) return { netze, aktiv: null };
  const gewichte = new Uint8Array(await (await abrufen(fetch, `/netze/${art}/aktiv`)).arrayBuffer());
  fromBytes(gewichte);
  return { netze, aktiv: { netz, gewichte } };
}

/** `grund` nicht null: Das Handy warnt vor dem Übernehmen. */
export async function senden(fetch: typeof globalThis.fetch, art: NetzArt,
  gewichte: Uint8Array<ArrayBuffer>, begleit: Begleitdaten): Promise<{ grund: string | null }> {
  const response = await fetch(`/netze/${art}`, { method: 'PUT', body: gewichte, headers: { [KOPFZEILE]: JSON.stringify(begleit) } });
  if (response.status !== 202) throw new Error(`PUT /netze/${art}: HTTP ${response.status} ${await response.text()}`);
  return response.json();
}

/** Erfunden, um den Empfang ohne Training zu prüfen; `besser` erfüllt die Regel, sonst ein still falscher mehr. */
export function testBegleitdaten(aktiv: Netz | null, besser: boolean): Begleitdaten {
  const zaehlung = (gelesen: number, stillFalsch: number): Zaehlung => ({ gelesen, richtig: gelesen - 4, falsch: 4, stillFalsch });
  const kennzahlen: Kennzahlen = {
    fotos: 300, klassisch: zaehlung(280, 2), aktiv: aktiv && { id: aktiv.id, ...zaehlung(280, 2) }, neu: zaehlung(285, besser ? 1 : 3), test: true,
  };
  // bis 0: Ein Testnetz soll den Zähler neuer Fotos nicht zurücksetzen.
  return { zeit: new Date().toISOString(), bis: 0, kennzahlen };
}

// Netze für Modal und Seite „Lernen“: Der Server schlägt aus einer Route vor, React zeigt an.
import { useSyncExternalStore } from 'react';

import type { NetzArt } from './datenbank';
import { insertNetz, listNetze, setAktivesNetz, useFotosUndNetze } from './db';
import type { Vorschlag } from './netze';

let offen: Vorschlag | null = null;
const hoerer = new Set<() => void>();
const abonnieren = (benachrichtigen: () => void) => { hoerer.add(benachrichtigen); return () => { hoerer.delete(benachrichtigen); }; };

/** Ein neuer Vorschlag ersetzt den offenen; gespeichert wird erst bei uebernehmen(). */
export function vorschlagen(vorschlag: Vorschlag | null) {
  offen = vorschlag;
  hoerer.forEach((benachrichtigen) => benachrichtigen());
}

export const useVorschlag = () => useSyncExternalStore(abonnieren, () => offen);

/** Neueste zuerst, ohne Gewichte. */
export function useNetze(art: NetzArt) {
  useFotosUndNetze();
  return listNetze(art);
}

export function uebernehmen(vorschlag: Vorschlag) {
  setAktivesNetz(vorschlag.art, insertNetz(vorschlag));
  vorschlagen(null);
}

import Lernmodus from '../modules/lernmodus';
import { beantworten, type Route } from './bruecke';
import { VERSION } from './seitenleiste';

const ROUTEN: Route[] = [
  { method: 'GET', path: /\/info/, handle: () => ({ status: 200, json: { version: VERSION } }) },
  // Weg der Bytes in beide Richtungen, ohne Daten der App
  { method: 'PUT', path: /\/echo/, handle: ({ datei }) => ({ status: 200, datei: datei ?? undefined }) },
];

/** Einmal beim Start: Der Server fragt auch, während die Seitenleiste zu ist. */
export function verbinden() {
  Lernmodus.addListener('onAnfrage', async (anfrage) => Lernmodus.antworten(anfrage.id, await beantworten(ROUTEN, anfrage)));
}

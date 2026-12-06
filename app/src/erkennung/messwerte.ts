// Blutdruckwerte aus einem Foto (EXIF-gedreht, lange Seite ~1200 px) lesen.
import { viaButton, viaEdges } from './display';
import type { Rgb } from './image';
import { decode, measures, plausible, type Values } from './segments';
import { cells, classify, decodeClasses, fromBytes, type Netz } from './ziffernleser';

export type Reading = {
  values: Values; // null je Feld, wenn nichts Plausibles gelesen wurde
  uncertain: [boolean, boolean, boolean]; // Feld ist mehrdeutig: in der Bestätigung hervorheben
};

/** Ausgang eines Wegs: kein Display gefunden, unbekanntes Segmentmuster, unplausible Werte, gelesen. */
export type Path = 'none' | 'pattern' | 'implausible' | 'read';

const MARGIN = 0.2; // Mehrdeutigkeitsprüfung, Messung in TECHNOLOGIE.md
const SICHER = 0.8; // Netz: geringste Wahrscheinlichkeit der Ziffern eines Felds, darunter „unsicher“
const FELDER: [number, number][] = [[0, 3], [3, 6], [6, 8]]; // Ziffernfelder je Wert in der Reihenfolge von cells()

/** Display je Weg (Taste, Ränder); der teure Teil, daher einmal je Foto. */
export const displays = (img: Rgb): [Rgb | null, Rgb | null] => [viaButton(img), viaEdges(img)];

/** Aktives Netz aus der Netz-Tabelle; gleiche id heißt gleiche Gewichte. */
export type Netzgewichte = { id: number; gewichte: Uint8Array };

// Überdauert die Aufrufe derselben Worklet-Runtime: fromBytes() nur bei neuem Netz.
let geladen: { id: number; netz: Netz } | null = null;

/** Wie die App liest: mit Netz statt Segmentlesen, ohne Netz klassisch. */
export function readPhoto(img: Rgb, netz: Netzgewichte | null): Reading {
  if (!netz) return readValues(img);
  if (geladen?.id !== netz.id) geladen = { id: netz.id, netz: fromBytes(netz.gewichte) };
  return readCells(geladen.netz, displays(img).map((display) => display && cells(display)));
}

/** paths: Ausgang je Weg (Taste, Ränder); nur für den Archivlauf, die App wertet ihn nicht aus. */
export function readValues(img: Rgb): Reading & { paths: [Path, Path] } {
  return readDisplays(displays(img));
}

export function readDisplays(displaysPerWay: [Rgb | null, Rgb | null]): Reading & { paths: [Path, Path] } {
  const chains = displaysPerWay.map((display) => (display ? measures(display) : null));
  const read = chains.map((chain) => (chain ? decode(chain) : null));
  const paths = read.map((values): Path => (!values ? 'none' : plausible(values) ? 'read' : values.includes(null) ? 'pattern' : 'implausible')) as [Path, Path];
  // unsicher: kein Weg liefert das Feld auch mit Mehrdeutigkeitsprüfung
  const sure = () => chains.map((chain) => (chain ? decode(chain, MARGIN) : null));
  return { ...combine(read.map((values, i) => (paths[i] === 'read' ? values : null)), sure), paths };
}

/** Ziffernleser statt Segmentlesen je Weg; cellsPerWay aus cells() je Weg, null ohne Display. */
export function readCells(netz: Netz, cellsPerWay: (Uint8Array | null)[]): Reading {
  return readClassified(cellsPerWay.map((wayCells) => wayCells && classify(netz, wayCells)));
}

export function readClassified(ways: ({ classes: number[]; confidence: number[] } | null)[]): Reading {
  const read = ways.map((way) => {
    const values = way && decodeClasses(way.classes);
    return values && plausible(values) ? values : null;
  });
  const sure = () => ways.map((way, i) => {
    const values = read[i];
    return values && (values.map((value, feld) => (Math.min(...way!.confidence.slice(...FELDER[feld])) >= SICHER ? value : null)) as Values);
  });
  return combine(read, sure);
}

/** Ein Weg genügt; widersprechen sich beide, gilt keiner. sure: Werte je Weg, die als sicher gelten. */
function combine(read: (Values | null)[], sure: () => (Values | null)[]): Reading {
  const [buttonValues, edgesValues] = read;
  const values = buttonValues && edgesValues ? (buttonValues.every((value, i) => value === edgesValues[i]) ? buttonValues : null) : buttonValues ?? edgesValues;
  if (!values) return { values: [null, null, null], uncertain: [false, false, false] };
  const sureValues = sure();
  return { values, uncertain: values.map((value, i) => !sureValues.some((wayValues) => wayValues?.[i] === value)) as Reading['uncertain'] };
}

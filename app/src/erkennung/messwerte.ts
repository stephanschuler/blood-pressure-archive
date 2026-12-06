// Blutdruckwerte aus einem Foto (EXIF-gedreht, lange Seite ~1200 px) lesen.
import { viaButton, viaEdges } from './display';
import type { Rgb } from './image';
import { decode, measures, plausible, type Values } from './segments';

export type Reading = {
  values: Values; // null je Feld, wenn nichts Plausibles gelesen wurde
  uncertain: [boolean, boolean, boolean]; // Feld ist mehrdeutig: in der Bestätigung hervorheben
};

/** Ausgang eines Wegs: kein Display gefunden, unbekanntes Segmentmuster, unplausible Werte, gelesen. */
export type Path = 'none' | 'pattern' | 'implausible' | 'read';

const MARGIN = 0.2; // Mehrdeutigkeitsprüfung, Messung in TECHNOLOGIE.md

/** paths: Ausgang je Weg (Taste, Ränder); nur für den Archivlauf, die App wertet ihn nicht aus. */
export function readValues(img: Rgb): Reading & { paths: [Path, Path] } {
  const chains = [viaButton(img), viaEdges(img)].map((d) => (d ? measures(d) : null));
  const read = chains.map((chain) => (chain ? decode(chain) : null));
  const paths = read.map((values): Path => (!values ? 'none' : plausible(values) ? 'read' : values.includes(null) ? 'pattern' : 'implausible')) as [Path, Path];
  const [a, b] = read.map((v, i) => (paths[i] === 'read' ? v : null));
  // ein Weg genügt; widersprechen sich beide, gilt keiner
  const values = a && b ? (a.every((x, i) => x === b[i]) ? a : null) : a ?? b;
  if (!values) return { values: [null, null, null], uncertain: [false, false, false], paths };
  // unsicher: kein Weg liefert das Feld auch mit Mehrdeutigkeitsprüfung
  const sure = chains.map((m) => (m ? decode(m, MARGIN) : null));
  return { values, uncertain: values.map((v, i) => !sure.some((s) => s?.[i] === v)) as Reading['uncertain'], paths };
}

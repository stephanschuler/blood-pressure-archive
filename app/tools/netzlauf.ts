/// <reference types="node" />
// Lesen mit Netz an den Fotos ab 1.2.2026 messen: klassisch, Netz ersetzt das Segmentlesen, Netz liest nur,
// wo das Segmentlesen abweist. Nur Kennzahlen. Eingaben unter daten/messlauf/: klein (make klein), ts
// (make test-archiv), zeiten.csv (ocr-prototyp/zeiten.py), Netze aus tools/training.ts.
// Aufruf: npx tsx tools/netzlauf.ts <netz.bin>...
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { exifTime } from '../src/exif';
import { decodeJpeg } from '../src/erkennung/image';
import { displays, readCells, readDisplays, type Reading } from '../src/erkennung/messwerte';
import { cells, fromBytes } from '../src/erkennung/ziffernleser';
import { zaehlen } from '../trainingsseite/lernen';

const DATEN = '/work/daten', KLEIN = `${DATEN}/messlauf/klein`;
type Ergebnis = { datei: string; klassisch: Reading; netze: Reading[] };

if (!isMainThread) {
  const { namen, netzdateien } = workerData as { namen: string[]; netzdateien: string[] };
  const netze = netzdateien.map((file) => fromBytes(new Uint8Array(readFileSync(file))));
  parentPort!.postMessage(namen.map((datei): Ergebnis => {
    const gefunden = displays(decodeJpeg(readFileSync(`${KLEIN}/${datei}`)));
    const zellen = gefunden.map((display) => display && cells(display));
    const { values, uncertain } = readDisplays(gefunden);
    return { datei, klassisch: { values, uncertain }, netze: netze.map((netz) => readCells(netz, zellen)) };
  }));
} else main();

async function main() {
  const netzdateien = process.argv.slice(2);
  type Werte = [number, number, number];
  const csv = (path: string) => {
    const [header, ...rows] = readFileSync(path, 'utf8').trim().split(/\r?\n/).map((line) => line.split(','));
    return rows.map((row) => Object.fromEntries(header.map((column, i) => [column, row[i] ?? ''])));
  };
  const werte = (row: Record<string, string>): Werte | null =>
    row.sys && row.dia && row.puls ? [Number(row.sys), Number(row.dia), Number(row.puls)] : null;

  const exakt = new Map<string, Werte>();
  for (const file of ['dev-labels.csv', 'reject-labels.csv', 'handerfassung.csv'])
    for (const row of csv(`${DATEN}/labels/${file}`)) {
      const erfasst = werte(row);
      if (erfasst && row.unlesbar !== 'True') exakt.set(row.datei, erfasst);
    }
  // Label wie tools/training.ts: von Hand erfasst, sonst vom Segmentverfahren ohne unsicheres Feld gelesen
  const label = new Map(exakt);
  for (const file of readdirSync(`${DATEN}/messlauf/ts`).filter((name) => name.startsWith('teil')))
    for (const row of csv(`${DATEN}/messlauf/ts/${file}`)) {
      const gelesen = werte(row);
      if (gelesen && !label.has(row.datei) && ![row.unsicher_sys, row.unsicher_dia, row.unsicher_puls].includes('true'))
        label.set(row.datei, gelesen);
    }
  const SPLIT = new Date(2026, 1, 1);
  const test = csv(`${DATEN}/messlauf/zeiten.csv`)
    .filter((row) => (exifTime({ DateTimeOriginal: row.zeit, OffsetTimeOriginal: row.versatz }) ?? 0) >= SPLIT)
    .map((row) => row.datei).sort();

  const workerCount = availableParallelism();
  const start = Date.now();
  const ergebnisse = (await Promise.all(Array.from({ length: workerCount }, (_, i) => new Promise<Ergebnis[]>((resolve, reject) => {
    const worker = new Worker(process.argv[1], { workerData: { namen: test.filter((_, j) => j % workerCount === i), netzdateien } });
    worker.once('message', resolve);
    worker.once('error', reject);
  })))).flat();
  console.log(`Testfotos ab 1.2.2026: ${test.length}, davon Handerfassung ${test.filter((name) => exakt.has(name)).length}, `
    + `mit Label ${test.filter((name) => label.has(name)).length}; ${workerCount} Worker, ${((Date.now() - start) / 1000).toFixed(0)} s`);

  const zeile = (name: string, lesung: (ergebnis: Ergebnis) => Reading) => {
    const gelesen = ergebnisse.filter((ergebnis) => !lesung(ergebnis).values.includes(null)).length;
    const teil = (soll: Map<string, Werte>) => {
      const bewertbar = ergebnisse.filter((ergebnis) => soll.has(ergebnis.datei));
      const gezaehlt = zaehlen(bewertbar.map(lesung), bewertbar.map((ergebnis) => soll.get(ergebnis.datei)!));
      return `richtig ${gezaehlt.richtig}, falsch ${gezaehlt.falsch}, still falsch ${gezaehlt.stillFalsch}`;
    };
    console.log(`${name}: gelesen ${gelesen} | Handerfassung: ${teil(exakt)} | mit Label: ${teil(label)}`);
  };
  zeile('klassisch', (ergebnis) => ergebnis.klassisch);
  netzdateien.forEach((file, i) => {
    const netzName = file.split('/').pop();
    zeile(`${netzName} ersetzt`, (ergebnis) => ergebnis.netze[i]);
    zeile(`${netzName} ergänzt`, (ergebnis) => (ergebnis.klassisch.values.includes(null) ? ergebnis.netze[i] : ergebnis.klassisch));
  });
}

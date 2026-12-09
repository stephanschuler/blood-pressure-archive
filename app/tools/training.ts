/// <reference types="node" />
// Ziffernleser am Archiv trainieren und an den Fotos ab 1.2.2026 messen; nur Kennzahlen.
// Eingaben unter daten/: messlauf/zellen (tools/zellen.ts), messlauf/ts (make test-archiv),
// messlauf/zeiten.csv (ocr-prototyp/zeiten.py), labels/. Gewichte nach messlauf/training/.
// Aufruf: npx tsx tools/training.ts [seed] [epochen] [worker]; mit Workern wie die Trainingsseite (BatchNorm je Worker).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { exifTime } from '../src/exif';
import { plausible } from '../src/erkennung/segments';
import { PATCH, classify, decodeClasses, labels, toBytes } from '../src/erkennung/ziffernleser';
import { teilschritt, toNetz, train, type Auftrag, type Rechner } from '../training/training';

if (!isMainThread) {
  const { patches, targets } = workerData as { patches: Uint8Array; targets: Uint8Array };
  parentPort!.on('message', (auftrag: Auftrag) => parentPort!.postMessage(teilschritt(patches, targets, auftrag)));
} else main();

async function main() {
  const DATEN = '/work/daten', SPLIT = new Date(2026, 1, 1);
  const seed = Number(process.argv[2] ?? 0), epochs = Number(process.argv[3] ?? 40), worker = Number(process.argv[4] ?? 0);
  type Werte = [number, number, number];

  const csv = (path: string) => {
    const [header, ...rows] = readFileSync(path, 'utf8').trim().split(/\r?\n/).map((line) => line.split(','));
    return rows.map((row) => Object.fromEntries(header.map((column, i) => [column, row[i] ?? ''])));
  };
  const werte = (row: Record<string, string>): Werte | null =>
    row.sys && row.dia && row.puls ? [Number(row.sys), Number(row.dia), Number(row.puls)] : null;
  const gleich = (ist: readonly (number | null)[], soll: readonly number[]) => ist.every((value, i) => value === soll[i]);

  const exakt = new Map<string, Werte>();
  for (const file of ['dev-labels.csv', 'reject-labels.csv', 'handerfassung.csv'])
    for (const row of csv(`${DATEN}/labels/${file}`)) {
      const erfasst = werte(row);
      if (erfasst && row.unlesbar !== 'True') exakt.set(row.datei, erfasst);
    }
  const segment = new Map<string, { werte: Werte | null; unsicher: boolean }>();
  for (const file of readdirSync(`${DATEN}/messlauf/ts`).filter((name) => name.startsWith('teil')))
    for (const row of csv(`${DATEN}/messlauf/ts/${file}`))
      segment.set(row.datei, { werte: werte(row), unsicher: [row.unsicher_sys, row.unsicher_dia, row.unsicher_puls].includes('true') });
  const zeiten = new Map(csv(`${DATEN}/messlauf/zeiten.csv`)
    .map((row) => [row.datei, exifTime({ DateTimeOriginal: row.zeit, OffsetTimeOriginal: row.versatz })]));

  const fotos = new Map<string, Uint8Array>();
  for (const file of readdirSync(`${DATEN}/messlauf/zellen`)) {
    const bytes = readFileSync(`${DATEN}/messlauf/zellen/${file}`);
    if (bytes.length === 8 * PATCH) fotos.set(file.slice(0, -4), new Uint8Array(bytes));
  }
  // Label: von Hand erfasst, sonst vom Segmentverfahren ohne unsicheres Feld gelesen
  const label = (name: string) => {
    const segmentLesung = segment.get(name);
    return exakt.get(name) ?? (segmentLesung?.werte && !segmentLesung.unsicher ? segmentLesung.werte : null);
  };
  const lern: string[] = [], test: string[] = [];
  let ohneZeit = 0;
  for (const name of [...fotos.keys()].sort()) {
    const zeit = zeiten.get(name);
    if (!zeit) ohneZeit++;
    else if (zeit >= SPLIT) test.push(name);
    else if (label(name) && labels(label(name)!)) lern.push(name);
  }
  const patches = new Uint8Array(lern.length * 8 * PATCH), targets = new Uint8Array(lern.length * 8);
  lern.forEach((name, i) => {
    patches.set(fotos.get(name)!, i * 8 * PATCH);
    targets.set(labels(label(name)!)!, i * 8);
  });
  console.log(`Display gefunden: ${fotos.size} Fotos (ohne Zeit ${ohneZeit}). Training: ${lern.length} Fotos `
    + `(${lern.filter((name) => exakt.has(name)).length} exakt), ${targets.length} Ziffernfelder; Test ab 1.2.2026: ${test.length} Fotos`);

  const threads = Array.from({ length: worker }, () => new Worker(process.argv[1], { workerData: { patches, targets } }));
  // Endet ein Worker ohne Antwort, scheitert train(), statt ewig zu warten.
  const rechner = threads.map((thread): Rechner => (auftrag) => new Promise((resolve, reject) => {
    const fail = (reason: Error | number) => {
      thread.off('message', answer);
      reject(reason instanceof Error ? reason : new Error(`worker exited with code ${reason}`));
    };
    const answer = (ergebnis: Awaited<ReturnType<Rechner>>) => {
      thread.off('error', fail).off('exit', fail);
      resolve(ergebnis);
    };
    thread.once('message', answer).once('error', fail).once('exit', fail);
    thread.postMessage(auftrag);
  }));
  let lapStart = Date.now();
  const start = lapStart;
  const model = await train(patches, targets, seed, {
    epochs, ...(worker && { rechner }),
    onEpoch: (epoch, loss) => {
      console.log(`Epoche ${epoch + 1}: Verlust ${loss.toFixed(4)}, ${((Date.now() - lapStart) / 1000).toFixed(1)} s`);
      lapStart = Date.now();
    },
  });
  console.log(`Training ${((Date.now() - start) / 60000).toFixed(1)} min${worker ? ` mit ${worker} Workern` : ''}`);
  threads.forEach((thread) => thread.terminate());
  const netz = toNetz(model);
  mkdirSync(`${DATEN}/messlauf/training`, { recursive: true });
  writeFileSync(`${DATEN}/messlauf/training/ziffern-${seed}${worker ? `-w${worker}` : ''}.bin`, toBytes(netz));

  lapStart = Date.now();
  const lesung = new Map(test.map((name) => {
    const { classes, confidence } = classify(netz, fotos.get(name)!);
    return [name, { werte: decodeClasses(classes), sicher: Math.min(...confidence) }];
  }));
  const millisecondsPerFoto = (Date.now() - lapStart) / test.length;
  const segmentGelesen = test.filter((name) => segment.get(name)?.werte).length;
  console.log(`Segmentverfahren auf Testfotos: gelesen ${segmentGelesen}/${test.length} (${((100 * segmentGelesen) / test.length).toFixed(1)} %); `
    + `Netz ${millisecondsPerFoto.toFixed(0)} ms je Foto`);
  const teile = {
    exakt: test.filter((name) => exakt.has(name)),
    schwer: test.filter((name) => exakt.has(name) && !segment.get(name)?.werte),
    auto: test.filter((name) => !exakt.has(name) && label(name)),
  };
  for (const tau of [0.5, 0.8, 0.9]) {
    const gelesen = new Set(test.filter((name) => lesung.get(name)!.sicher >= tau && plausible(lesung.get(name)!.werte)));
    let zeile = `Netz τ=${tau.toFixed(2)}: gelesen ${gelesen.size}/${test.length} (${((100 * gelesen.size) / test.length).toFixed(1)} %)`;
    for (const [art, namen] of Object.entries(teile)) {
      const richtig = namen.filter((name) => gelesen.has(name) && gleich(lesung.get(name)!.werte, label(name)!)).length;
      const falsch = namen.filter((name) => gelesen.has(name)).length - richtig;
      zeile += ` | ${art} ${namen.length}: richtig ${richtig}, falsch ${falsch}, abgewiesen ${namen.length - richtig - falsch}`;
    }
    console.log(zeile);
  }
}

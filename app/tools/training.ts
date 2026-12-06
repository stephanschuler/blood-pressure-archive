/// <reference types="node" />
// Ziffernleser am Archiv trainieren und an den Fotos ab 1.2.2026 messen; nur Kennzahlen.
// Eingaben unter daten/: messlauf/zellen (tools/zellen.ts), messlauf/ts (make test-archiv),
// messlauf/zeiten.csv (ocr-prototyp/zeiten.py), labels/. Gewichte nach messlauf/training/.
// Aufruf: npx tsx tools/training.ts [seed] [epochen]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { exifTime } from '../src/exif';
import { plausible } from '../src/erkennung/segments';
import { PATCH, classify, decodeClasses, labels, toBytes } from '../src/erkennung/ziffernleser';
import { toNetz, train } from '../training/training';

const D = '/work/daten', SPLIT = new Date(2026, 1, 1);
const seed = Number(process.argv[2] ?? 0), epochs = Number(process.argv[3] ?? 40);
type Werte = [number, number, number];

const csv = (path: string) => {
  const [header, ...rows] = readFileSync(path, 'utf8').trim().split(/\r?\n/).map((line) => line.split(','));
  return rows.map((row) => Object.fromEntries(header.map((column, i) => [column, row[i] ?? ''])));
};
const werte = (r: Record<string, string>): Werte | null =>
  r.sys && r.dia && r.puls ? [Number(r.sys), Number(r.dia), Number(r.puls)] : null;
const gleich = (a: readonly (number | null)[], b: readonly number[]) => a.every((v, i) => v === b[i]);

const exakt = new Map<string, Werte>();
for (const f of ['dev-labels.csv', 'reject-labels.csv', 'handerfassung.csv'])
  for (const r of csv(`${D}/labels/${f}`)) {
    const w = werte(r);
    if (w && r.unlesbar !== 'True') exakt.set(r.datei, w);
  }
const segment = new Map<string, { w: Werte | null; unsicher: boolean }>();
for (const f of readdirSync(`${D}/messlauf/ts`).filter((n) => n.startsWith('teil')))
  for (const r of csv(`${D}/messlauf/ts/${f}`))
    segment.set(r.datei, { w: werte(r), unsicher: [r.unsicher_sys, r.unsicher_dia, r.unsicher_puls].includes('true') });
const zeiten = new Map(csv(`${D}/messlauf/zeiten.csv`)
  .map((r) => [r.datei, exifTime({ DateTimeOriginal: r.zeit, OffsetTimeOriginal: r.versatz })]));

const fotos = new Map<string, Uint8Array>();
for (const f of readdirSync(`${D}/messlauf/zellen`)) {
  const b = readFileSync(`${D}/messlauf/zellen/${f}`);
  if (b.length === 8 * PATCH) fotos.set(f.slice(0, -4), new Uint8Array(b));
}
// Label: von Hand erfasst, sonst vom Segmentverfahren ohne unsicheres Feld gelesen
const label = (n: string) => {
  const s = segment.get(n);
  return exakt.get(n) ?? (s?.w && !s.unsicher ? s.w : null);
};
const lern: string[] = [], test: string[] = [];
let ohneZeit = 0;
for (const n of [...fotos.keys()].sort()) {
  const z = zeiten.get(n);
  if (!z) ohneZeit++;
  else if (z >= SPLIT) test.push(n);
  else if (label(n) && labels(label(n)!)) lern.push(n);
}
const patches = new Uint8Array(lern.length * 8 * PATCH), targets = new Uint8Array(lern.length * 8);
lern.forEach((n, i) => {
  patches.set(fotos.get(n)!, i * 8 * PATCH);
  targets.set(labels(label(n)!)!, i * 8);
});
console.log(`Display gefunden: ${fotos.size} Fotos (ohne Zeit ${ohneZeit}). Training: ${lern.length} Fotos `
  + `(${lern.filter((n) => exakt.has(n)).length} exakt), ${targets.length} Ziffernfelder; Test ab 1.2.2026: ${test.length} Fotos`);

let t = Date.now();
const start = t;
const model = train(patches, targets, seed, {
  epochs,
  onEpoch: (e, loss) => {
    console.log(`Epoche ${e + 1}: Verlust ${loss.toFixed(4)}, ${((Date.now() - t) / 1000).toFixed(1)} s`);
    t = Date.now();
  },
});
console.log(`Training ${((Date.now() - start) / 60000).toFixed(1)} min`);
const netz = toNetz(model);
mkdirSync(`${D}/messlauf/training`, { recursive: true });
writeFileSync(`${D}/messlauf/training/ziffern-${seed}.bin`, toBytes(netz));

t = Date.now();
const lesung = new Map(test.map((n) => {
  const { classes, confidence } = classify(netz, fotos.get(n)!);
  return [n, { w: decodeClasses(classes), sicher: Math.min(...confidence) }];
}));
const ms = (Date.now() - t) / test.length;
const seg = test.filter((n) => segment.get(n)?.w).length;
console.log(`Segmentverfahren auf Testfotos: gelesen ${seg}/${test.length} (${((100 * seg) / test.length).toFixed(1)} %); `
  + `Netz ${ms.toFixed(0)} ms je Foto`);
const teile = {
  exakt: test.filter((n) => exakt.has(n)),
  schwer: test.filter((n) => exakt.has(n) && !segment.get(n)?.w),
  auto: test.filter((n) => !exakt.has(n) && label(n)),
};
for (const tau of [0.5, 0.8, 0.9]) {
  const gelesen = new Set(test.filter((n) => lesung.get(n)!.sicher >= tau && plausible(lesung.get(n)!.w)));
  let zeile = `Netz τ=${tau.toFixed(2)}: gelesen ${gelesen.size}/${test.length} (${((100 * gelesen.size) / test.length).toFixed(1)} %)`;
  for (const [art, namen] of Object.entries(teile)) {
    const richtig = namen.filter((n) => gelesen.has(n) && gleich(lesung.get(n)!.w, label(n)!)).length;
    const falsch = namen.filter((n) => gelesen.has(n)).length - richtig;
    zeile += ` | ${art} ${namen.length}: richtig ${richtig}, falsch ${falsch}, abgewiesen ${namen.length - richtig - falsch}`;
  }
  console.log(zeile);
}

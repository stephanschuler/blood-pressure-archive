// Ziffernleser im Browser trainieren: Fotos vorbereiten, Testsatz zurückhalten, trainieren, messen.
import { decodeJpeg } from '../src/erkennung/image';
import { displays, readCells, readDisplays, type Reading } from '../src/erkennung/messwerte';
import { PATCH, cells, labels, type Netz } from '../src/erkennung/ziffernleser';
import type { Begleitdaten, Kennzahlen, Zaehlung } from '../src/netze';
import { toNetz, train, type Auftrag, type Model, type Rechner } from '../training/training';
import type { Foto } from './fotos';

/** Je Foto: klassisch gelesen wie in der App, Ziffernfelder je Weg (Taste, Ränder), null ohne Display. */
export type Vorbereitet = { klassisch: Reading; zellen: (Uint8Array | null)[] };

export function vorbereiten(jpeg: Uint8Array): Vorbereitet {
  const displaysJeWeg = displays(decodeJpeg(jpeg));
  return { klassisch: readDisplays(displaysJeWeg), zellen: displaysJeWeg.map((display) => display && cells(display)) };
}

/** Ein Worker; rechnet einen Auftrag zugleich. */
export type Helfer = {
  vorbereiten(jpeg: Blob): Promise<Vorbereitet>;
  laden(patches: Uint8Array, targets: Uint8Array): Promise<void>;
  rechne: Rechner;
};
export type Nachricht =
  | { art: 'vorbereiten'; jpeg: Blob }
  | { art: 'laden'; patches: Uint8Array; targets: Uint8Array }
  | { art: 'schritt'; auftrag: Auftrag };

type Werte = [number, number, number];
const werte = (foto: Foto): Werte | null => (foto.sys !== null && foto.dia !== null && foto.puls !== null ? [foto.sys, foto.dia, foto.puls] : null);

/** 20 % der Fotos nach FNV-1a der Aufnahmezeit: bei jedem Training dieselben, nie zum Lernen. */
export function zurueckgehalten(zeit: string): boolean {
  let hash = 0x811c9dc5;
  for (let i = 0; i < zeit.length; i++) hash = Math.imul(hash ^ zeit.charCodeAt(i), 0x01000193);
  return (hash >>> 0) % 5 === 0;
}

/** Wie auswertung_ts.py: falsch = gelesen, aber falsch; still falsch = davon kein falsches Feld „unsicher“. */
export function zaehlen(lesungen: Reading[], soll: Werte[]): Zaehlung {
  const zaehlung: Zaehlung = { gelesen: 0, richtig: 0, falsch: 0, stillFalsch: 0 };
  lesungen.forEach(({ values, uncertain }, i) => {
    if (values.includes(null)) return;
    zaehlung.gelesen++;
    const falsch = values.map((wert, feld) => wert !== soll[i][feld]);
    if (!falsch.includes(true)) zaehlung.richtig++;
    else {
      zaehlung.falsch++;
      if (!falsch.some((feldFalsch, feld) => feldFalsch && uncertain[feld])) zaehlung.stillFalsch++;
    }
  });
  return zaehlung;
}

/** `milliseconds`: Dauer je Abschnitt, um zu sehen, wo die Zeit bleibt. */
export type Ergebnis = {
  netz: Netz; begleit: Begleitdaten; lernfotos: number; felder: number; milliseconds: { vorbereiten: number; training: number; messen: number };
};

/**
 * Bereitet die Fotos mit Werten in den Helfern vor, trainiert an allen außer dem Testsatz und misst auf ihm
 * klassisch, das aktive und das neue Netz. `bis`: höchste `id` im Index, auch Fotos ohne Werte — sonst zählte
 * das Handy sie bis zum nächsten neueren Foto als neu.
 */
export async function trainieren({ index, lesen, helfer, gpu, aktiv, seed, epochs = 40, fortschritt = () => {} }: {
  index: Foto[]; lesen: (id: number) => Promise<Blob>; helfer: Helfer[]; aktiv: { id: number; netz: Netz } | null;
  /** Trainiert statt der Helfer, Vertrag wie train(); die Helfer bereiten dann nur die Fotos vor. */
  gpu?: (patches: Uint8Array, targets: Uint8Array, seed: number, options: { epochs: number; onEpoch: (epoch: number, loss: number) => void }) => Promise<Model>;
  seed: number; epochs?: number; fortschritt?: (text: string) => void;
}): Promise<Ergebnis> {
  const startVorbereiten = Date.now();
  const fotos = index.filter((foto) => werte(foto));
  const vorbereitetJeFoto = new Map<number, Vorbereitet>(), offen = [...fotos];
  await Promise.all(helfer.map(async (worker) => {
    for (let foto = offen.shift(); foto; foto = offen.shift()) {
      vorbereitetJeFoto.set(foto.id, await worker.vorbereiten(await lesen(foto.id)));
      fortschritt(`Fotos vorbereitet: ${vorbereitetJeFoto.size} von ${fotos.length}`);
    }
  }));

  const test = fotos.filter((foto) => zurueckgehalten(foto.zeit));
  const lern = fotos.filter((foto) => !zurueckgehalten(foto.zeit) && labels(werte(foto)!));
  const wege = lern.flatMap((foto) =>
    vorbereitetJeFoto.get(foto.id)!.zellen.filter((wegZellen) => wegZellen).map((wegZellen) => [wegZellen!, labels(werte(foto)!)!] as const));
  // Geteilt statt je Worker kopiert: crossOriginIsolated (Kopfzeilen COOP/COEP) erlaubt SharedArrayBuffer.
  const patches = new Uint8Array(new SharedArrayBuffer(wege.length * 8 * PATCH));
  const targets = new Uint8Array(new SharedArrayBuffer(wege.length * 8));
  wege.forEach(([wegZellen, ziele], i) => (patches.set(wegZellen, i * 8 * PATCH), targets.set(ziele, i * 8)));
  if (!gpu) await Promise.all(helfer.map((worker) => worker.laden(patches, targets)));
  const start = Date.now(), startTraining = start;
  const onEpoch = (epoch: number, loss: number) => {
    const minuten = (Date.now() - start) / 60000;
    fortschritt(`Epoche ${epoch + 1} von ${epochs}, Verlust ${loss.toFixed(3)}, noch etwa ${Math.round((minuten / (epoch + 1)) * (epochs - epoch - 1))} min`);
  };
  const model = await (gpu
    ? gpu(patches, targets, seed, { epochs, onEpoch })
    : train(patches, targets, seed, { epochs, rechner: helfer.map((worker) => worker.rechne), onEpoch }));
  const netz = toNetz(model);
  const startMessen = Date.now();

  const messen = async (name: string, lesen: (vorbereitet: Vorbereitet) => Reading) => {
    const lesungen: Reading[] = [];
    let gezeichnet = Date.now();
    for (const foto of test) {
      lesungen.push(lesen(vorbereitetJeFoto.get(foto.id)!));
      // Selten an die Seite abgeben: Chrome drosselt verkettete Timer im Hintergrund-Tab auf 1/s, nach 5 min auf 1/min.
      if (Date.now() - gezeichnet < 100) continue;
      fortschritt(`Messen ${name}: ${lesungen.length} von ${test.length}`);
      await new Promise((ok) => setTimeout(ok));
      gezeichnet = Date.now();
    }
    return zaehlen(lesungen, test.map((foto) => werte(foto)!));
  };
  const kennzahlen: Kennzahlen = {
    fotos: test.length,
    klassisch: await messen('klassisch', (vorbereitet) => vorbereitet.klassisch),
    aktiv: aktiv && { id: aktiv.id, ...(await messen('aktives Netz', (vorbereitet) => readCells(aktiv.netz, vorbereitet.zellen))) },
    neu: await messen('neues Netz', (vorbereitet) => readCells(netz, vorbereitet.zellen)),
  };
  const bis = index.reduce((hoechste, foto) => Math.max(hoechste, foto.id), 0);
  const milliseconds = { vorbereiten: startTraining - startVorbereiten, training: startMessen - startTraining, messen: Date.now() - startMessen };
  return { netz, begleit: { zeit: new Date().toISOString(), bis, kennzahlen }, lernfotos: lern.length, felder: targets.length, milliseconds };
}

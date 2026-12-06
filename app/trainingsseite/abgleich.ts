// Abgleich des GPU-Trainings (gpu.ts) gegen den CPU-Weg, synthetische Felder in Bestandsform, keine Daten des Nutzers.
// Ein Schritt gegen teilschritt() und adam() in Float64, ein kurzes Training gegen train(), Zeit einer Epoche.
// Ergebnis in window.ergebnis, Titel „GPU-Abgleich: fertig“. Aufruf: make gpu-abgleich.
import { INPUT, PATCH } from '../src/erkennung/ziffernleser';
import {
  CONV, adam, augment, createModel, gradients, random, teilschritt, train, type Auftrag, type Model, type Rechner, type Running, type Teilergebnis,
} from '../training/training';
import { geraet, gpuTraining, trainGpu } from './gpu';
import { GRUPPEN, stapelVorbereiten } from './stapel';

const TOLERANZ = 1e-5, FELDER = 19432;
const NAMEN = [...CONV.flatMap((_, layer) => ['w', 'b', 'gamma', 'beta'].map((name) => `conv${layer + 1}.${name}`)), 'fc1.w', 'fc1.b', 'fc2.w', 'fc2.b'];
const STAPEL = [128, 104, 101]; // 101: ungleiche Gruppen (12/13)
// Bias der Faltungen vor BatchNorm: Gradient analytisch 0, nach Adam zählt nur sein Vorzeichen aus Rundungsrauschen.
const convBias = (parameterIndex: number) => parameterIndex < 12 && parameterIndex % 4 === 1;

type Referenz = { grads: ArrayLike<number>[]; running: Running; loss: number };

const kopie = (running: Running): Running => running.map(({ mean, variance }) => ({ mean: mean.slice(), variance: variance.slice() }));

/** teilschritt() mit Float64 in allen Zwischenwerten. */
function teilschritt64(patches: Uint8Array, targets: Uint8Array, { params, running, indices, seed }: Auftrag): Referenz {
  const nextRandom = random(seed), patchCount = indices.length, inputs = new Float32Array(patchCount * INPUT);
  const toFloat64 = (values: ArrayLike<number>) => Float64Array.from(values);
  indices.forEach((patchIndex, position) =>
    augment(patches.subarray(patchIndex * PATCH, (patchIndex + 1) * PATCH), nextRandom, inputs.subarray(position * INPUT, (position + 1) * INPUT)));
  const model: Model = {
    FloatArray: Float64Array, params: params.map(toFloat64), grads: params.map((parameter) => new Float64Array(parameter.length)), firstMoments: [], secondMoments: [], step: 0,
    running: running.map(({ mean, variance }) => ({ mean: toFloat64(mean), variance: toFloat64(variance) })),
  };
  const loss = gradients(model, inputs, Array.from(indices, (patchIndex) => targets[patchIndex]), nextRandom);
  return { grads: model.grads, running: model.running, loss };
}

/** Größte Abweichung, bezogen auf den größten Betrag von bezug (Standard: der Referenz). */
function abweichung(ist: ArrayLike<number>, referenz: ArrayLike<number>, bezug: ArrayLike<number> = referenz) {
  let groessteAbweichung = 0, groessterBetrag = 0;
  for (let i = 0; i < referenz.length; i++) groessteAbweichung = Math.max(groessteAbweichung, Math.abs(ist[i] - referenz[i]));
  for (let i = 0; i < bezug.length; i++) groessterBetrag = Math.max(groessterBetrag, Math.abs(bezug[i]));
  return groessteAbweichung / groessterBetrag;
}

// Bias der Faltungen bezogen auf max|dw| derselben Schicht.
const gradAbweichung = (ist: ArrayLike<number>[], referenz: ArrayLike<number>[]) => Object.fromEntries(NAMEN.map((name, parameterIndex) =>
  [name, convBias(parameterIndex)
    ? abweichung(ist[parameterIndex], referenz[parameterIndex], referenz[parameterIndex - 1])
    : abweichung(ist[parameterIndex], referenz[parameterIndex])]));
const laufAbweichung = (ist: Running, referenz: Running) => Object.fromEntries(ist.flatMap((batchNorm, layer) =>
  [[`bn${layer + 1}.mean`, abweichung(batchNorm.mean, referenz[layer].mean)],
    [`bn${layer + 1}.variance`, abweichung(batchNorm.variance, referenz[layer].variance)]]));
const maxJe = (liste: Record<string, number>[]) =>
  Object.fromEntries(Object.keys(liste[0]).map((key) => [key, Math.max(...liste.map((entry) => entry[key]))]));
const runde = (value: any): any => typeof value === 'number' ? Number(value.toPrecision(2))
  : typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, runde(child)])) : value;
const pruefen = (value: any, pfad: string): [string, number][] => Object.entries(value).flatMap(([key, child]) =>
  typeof child === 'number' ? [[`${pfad}.${key}`, child] as [string, number]] : pruefen(child, `${pfad}.${key}`));

function mittel(teile: Referenz[], grenze: (gruppe: number) => number, stapelgroesse: number): Referenz {
  const grads = teile[0].grads.map((gradient) => new Float64Array(gradient.length)), running = teile[0].running.map(({ mean, variance }) =>
    ({ mean: new Float64Array(mean.length), variance: new Float64Array(variance.length) }));
  let loss = 0;
  teile.forEach((teil, gruppe) => {
    const anteil = (grenze(gruppe + 1) - grenze(gruppe)) / stapelgroesse;
    teil.grads.forEach((gradient, parameterIndex) => { for (let i = 0; i < gradient.length; i++) grads[parameterIndex][i] += anteil * gradient[i]; });
    teil.running.forEach(({ mean, variance }, layer) => {
      for (let channel = 0; channel < mean.length; channel++)
        (running[layer].mean[channel] += anteil * mean[channel], running[layer].variance[channel] += anteil * variance[channel]);
    });
    loss += teil.loss * anteil;
  });
  return { grads, running, loss };
}

/** Ein Schritt je Stapelgröße: ganzer Stapel samt Adam, jede Gruppe allein, gegen teilschritt() in Float64 und Float32. */
async function schritt(device: GPUDevice, patches: Uint8Array, targets: Uint8Array) {
  const ergebnis: Record<string, any> = {};
  // gamma, beta, laufende Werte und Momente gestört: mit 1, 0 und leeren Momenten fiele ein vertauschter Wert nicht auf
  const nextRandom = random(4), start = createModel(random(3));
  const fillUniform = (values: Float32Array | Float64Array, low: number, high: number) =>
    values.forEach((_, i) => (values[i] = low + (high - low) * nextRandom()));
  CONV.forEach((_, layer) => (fillUniform(start.params[4 * layer + 2], 0.5, 1.5), fillUniform(start.params[4 * layer + 3], -0.2, 0.2),
    fillUniform(start.running[layer].mean, -0.5, 0.5), fillUniform(start.running[layer].variance, 0.5, 2)));
  start.firstMoments.forEach((moment) => fillUniform(moment, -1e-3, 1e-3));
  start.secondMoments.forEach((moment) => fillUniform(moment, 0, 1e-6));
  start.step = 4;

  const gpu = await gpuTraining(device, start.params.map((parameter) => parameter.length), Math.max(...STAPEL));
  const order = Int32Array.from(targets, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  let beginn = 0;
  for (const stapelgroesse of STAPEL) {
    anzeige.textContent = `läuft: Schritt mit Stapel ${stapelgroesse} …`;
    await new Promise((ok) => setTimeout(ok));
    const stapelIndices = order.slice(beginn, (beginn += stapelgroesse)), gruppenCount = Math.min(GRUPPEN, stapelgroesse);
    const grenze = (gruppe: number) => Math.floor((gruppe * stapelgroesse) / gruppenCount);
    const gruppen = Array.from({ length: gruppenCount }, (_, gruppe) => gruppe), seeds = gruppen.map(() => (nextRandom() * 2 ** 32) >>> 0);
    const auftrag = (gruppe: number): Auftrag => ({
      params: start.params.map((parameter) => Float32Array.from(parameter)), running: kopie(start.running),
      indices: stapelIndices.slice(grenze(gruppe), grenze(gruppe + 1)), seed: seeds[gruppe],
    });
    const referenz = gruppen.map((gruppe) => teilschritt64(patches, targets, auftrag(gruppe)));
    const referenz32 = gruppen.map((gruppe) => teilschritt(patches, targets, auftrag(gruppe)));
    const soll = mittel(referenz, grenze, stapelgroesse), soll32 = mittel(referenz32, grenze, stapelgroesse);

    gpu.laden(start);
    gpu.hochladen(stapelVorbereiten(patches, targets, stapelIndices, seeds));
    await gpu.rechnen(stapelgroesse, gruppenCount, { adam: true });
    const ist = await gpu.lesen(stapelgroesse);
    const verlustJeGruppe = gruppen.map((gruppe) =>
      ist.loss.slice(grenze(gruppe), grenze(gruppe + 1)).reduce((sum, value) => sum + value, 0) / (grenze(gruppe + 1) - grenze(gruppe)));
    const laufJeGruppe = gruppen.map((gruppe): Running => ist.gruppen.map((layerValues, layer) => {
      const channels = CONV[layer][1];
      return {
        mean: layerValues.runningMean.slice(gruppe * channels, (gruppe + 1) * channels),
        variance: layerValues.runningVariance.slice(gruppe * channels, (gruppe + 1) * channels),
      };
    }));
    const toFloat64 = (values: ArrayLike<number>) => Float64Array.from(values);
    const adamSoll: Model = {
      FloatArray: Float64Array, params: start.params.map(toFloat64), grads: ist.grads.map(toFloat64), firstMoments: start.firstMoments.map(toFloat64), secondMoments: start.secondMoments.map(toFloat64),
      running: [], step: start.step,
    };
    adam(adamSoll);

    const einzeln = [], einzeln32 = [];
    for (const gruppe of gruppen) {
      gpu.laden(start);
      gpu.hochladen(stapelVorbereiten(patches, targets, stapelIndices.subarray(grenze(gruppe), grenze(gruppe + 1)), [seeds[gruppe]]));
      await gpu.rechnen(grenze(gruppe + 1) - grenze(gruppe), 1);
      const istAllein = await gpu.lesen(grenze(gruppe + 1) - grenze(gruppe));
      einzeln.push({
        verlust: abweichung([istAllein.loss.reduce((sum, value) => sum + value, 0) / istAllein.loss.length], [referenz[gruppe].loss]),
        ...gradAbweichung(istAllein.grads, referenz[gruppe].grads), ...laufAbweichung(istAllein.running, referenz[gruppe].running),
      });
      einzeln32.push({ ...gradAbweichung(istAllein.grads, referenz32[gruppe].grads), ...laufAbweichung(istAllein.running, referenz32[gruppe].running) });
    }

    ergebnis[`n${stapelgroesse}`] = runde({
      stapel: {
        verlust: abweichung([ist.loss.reduce((sum, value) => sum + value, 0) / stapelgroesse], [soll.loss]),
        ...gradAbweichung(ist.grads, soll.grads), ...laufAbweichung(ist.running, soll.running),
      },
      jeGruppeImStapel: {
        verlust: abweichung(verlustJeGruppe, referenz.map((teil) => teil.loss)),
        ...maxJe(gruppen.map((gruppe) => laufAbweichung(laufJeGruppe[gruppe], referenz[gruppe].running))),
      },
      gruppeAllein: maxJe(einzeln),
      // gegen teilschritt() in Float32: entscheidet, wo schon die CPU in Float32 anders rundet als in Float64
      stapelFloat32: { ...gradAbweichung(ist.grads, soll32.grads), ...laufAbweichung(ist.running, soll32.running) },
      gruppeAlleinFloat32: maxJe(einzeln32),
      adam: Object.fromEntries((['params', 'firstMoments', 'secondMoments'] as const).map((key) =>
        [key, Math.max(...ist[key].map((values, parameterIndex) => abweichung(values, (adamSoll[key] as Float64Array[])[parameterIndex])))])),
    });
  }
  // Ein Wert besteht, wenn die GPU der CPU in Float64 oder in Float32 folgt: kippt ein Pool-Fenster an der ReLU-Grenze
  // schon zwischen Float32 und Float64, ist die Referenz dort nicht genauer als die Rundung.
  const werte = STAPEL.flatMap((stapelgroesse) => {
    const { stapelFloat32, gruppeAlleinFloat32, ...rest } = ergebnis[`n${stapelgroesse}`];
    const float32Abweichung = Object.fromEntries(pruefen({ stapel: stapelFloat32, gruppeAllein: gruppeAlleinFloat32 }, `n${stapelgroesse}`));
    return pruefen(rest, `n${stapelgroesse}`).map(([pfad, value]): [string, number] =>
      [pfad, pfad in float32Abweichung ? Math.min(value, float32Abweichung[pfad]) : value]);
  });
  return { ...ergebnis, schlimmste: werte.reduce((schlimmster, kandidat) => (kandidat[1] > schlimmster[1] ? kandidat : schlimmster)) };
}

/**
 * trainGpu() und train() mit 8 Rechnern in Float64 und Float64 mit Rauschen, je gegen train() in Float64: 360 Felder
 * (Stapel 128, 128, 104), 2 Epochen. Laufende Werte nur zur Ansicht: das Mittel trägt den Bias der Faltung.
 */
async function training(device: GPUDevice, alle: Uint8Array, alleZiele: Uint8Array) {
  anzeige.textContent = 'läuft: kurzes Training …';
  await new Promise((ok) => setTimeout(ok));
  const patches = alle.subarray(0, 360 * PATCH), targets = alleZiele.subarray(0, 360);
  const cpu = async (rechne: Rechner) => {
    const verlust: number[] = [];
    const model = await train(patches, targets, 5, { epochs: 2, rechner: Array(GRUPPEN).fill(rechne), onEpoch: (_, loss) => verlust.push(loss) });
    return { model, verlust };
  };
  const cpu64 = await cpu(async (auftrag) => teilschritt64(patches, targets, auftrag) as Teilergebnis);
  // Gegenprobe: Float64 mit Rauschen in Höhe der GPU-Abweichung eines Schritts. Adam verstärkt jede Abweichung
  // (erster Schritt ≈ lr·sign(g)), die Netze laufen also auch ohne Fehler auseinander.
  const rauschen = random(11);
  const cpuRauschen = await cpu(async (auftrag) => {
    const referenz = teilschritt64(patches, targets, auftrag);
    referenz.grads.forEach((gradient) => {
      const groessterBetrag = Math.max(...Array.from(gradient, Math.abs));
      (gradient as Float64Array).forEach((value, i, values) => (values[i] = value + (rauschen() * 2 - 1) * 2e-6 * groessterBetrag));
    });
    return referenz as Teilergebnis;
  });
  const verlust: number[] = [];
  const gpu = { model: await trainGpu(device, patches, targets, 5, { epochs: 2, onEpoch: (_, loss) => verlust.push(loss) }), verlust };
  const vergleich = (ist: typeof gpu, referenz: typeof gpu) => {
    const params = Object.fromEntries(NAMEN.flatMap((name, parameterIndex) =>
      (convBias(parameterIndex) ? [] : [[name, abweichung(ist.model.params[parameterIndex], referenz.model.params[parameterIndex])]])));
    return { verlust: abweichung(ist.verlust, referenz.verlust), params, laufend: laufAbweichung(ist.model.running, referenz.model.running) };
  };
  return { schritte: gpu.model.step - cpu64.model.step, gpu: vergleich(gpu, cpu64), rauschen: vergleich(cpuRauschen, cpu64) };
}

/** Eine Epoche in Bestandsgröße samt Pipeline-Erzeugung, hochgerechnet auf 40 Epochen. */
async function zeit(device: GPUDevice, patches: Uint8Array, targets: Uint8Array) {
  anzeige.textContent = 'läuft: Zeit einer Epoche …';
  await new Promise((ok) => setTimeout(ok));
  const beginn = performance.now(), model = await trainGpu(device, patches, targets, 7, { epochs: 1 });
  const millisecondsPerStep = (performance.now() - beginn) / model.step;
  return { msJeSchritt: Math.round(millisecondsPerStep * 100) / 100, trainingMin: Math.round((millisecondsPerStep * model.step * 40) / 6000) / 10 };
}

const anzeige = document.getElementById('ergebnis')!;
let verborgen = document.visibilityState === 'hidden';
document.addEventListener('visibilitychange', () => (verborgen ||= document.visibilityState === 'hidden'));

(async () => {
  const ergebnis: Record<string, any> = { zeit: new Date().toISOString(), userAgent: navigator.userAgent };
  const fehler: string[] = [];
  try {
    const device = await geraet();
    if (!device) throw new Error('no WebGPU adapter');
    device.addEventListener('uncapturederror', (event) => fehler.push(event.error.message));
    const nextRandom = random(1), patches = new Uint8Array(FELDER * PATCH), targets = Uint8Array.from({ length: FELDER }, (_, i) => i % 11);
    for (let i = 0; i < patches.length; i++) patches[i] = (nextRandom() * 256) | 0;

    const schrittErgebnis = await schritt(device, patches, targets);
    ergebnis.schritt = schrittErgebnis;
    ergebnis.schlimmste = `${schrittErgebnis.schlimmste[0]} = ${schrittErgebnis.schlimmste[1]}`;
    ergebnis.training = runde(await training(device, patches, targets));
    ergebnis.zeitEpoche = await zeit(device, patches, targets);
    const trainingErgebnis = ergebnis.training;
    ergebnis.bestanden = fehler.length === 0 && schrittErgebnis.schlimmste[1] <= TOLERANZ
      && trainingErgebnis.schritte === 0 && trainingErgebnis.gpu.verlust <= trainingErgebnis.rauschen.verlust
      && Math.max(...Object.values<number>(trainingErgebnis.gpu.params)) <= Math.max(...Object.values<number>(trainingErgebnis.rauschen.params));
    device.destroy();
  } catch (error) {
    ergebnis.error = String(error);
  }
  ergebnis.fehler = fehler;
  ergebnis.verborgen = verborgen;
  (window as any).ergebnis = ergebnis;
  anzeige.textContent = JSON.stringify(ergebnis, null, 2);
  document.title = 'GPU-Abgleich: fertig';
})();

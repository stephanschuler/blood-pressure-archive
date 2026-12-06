// Ziffernleser auf der GPU trainieren wie train(): Faltungen, BatchNorm je Gruppe, ReLU/Pool, Dropout, fc,
// Kreuzentropie und Adam als WGSL-Kernel. Gruppen wie die Worker-Teile von train(); Zufall bleibt auf der CPU (stapel.ts).
import { INPUT, type Floats } from '../src/erkennung/ziffernleser';
import { ADAM, CLASSES, CONV, EPSILON, FLAT, HIDDEN, MOMENTUM, createModel, random, type Model, type Running } from '../training/training';
import { GRUPPEN, stapelFolge, stapelVorbereiten, type Stapel } from './stapel';
import faltung from './faltung.wgsl';
import batchnorm from './batchnorm.wgsl';
import dicht from './dicht.wgsl';
import adamCode from './adam.wgsl';

// Fehlen in lib.dom von TypeScript 6.0.
declare const GPUBufferUsage: { STORAGE: number; COPY_SRC: number; COPY_DST: number; MAP_READ: number; UNIFORM: number };
declare const GPUMapMode: { READ: number };

export type Zustand = Pick<Model, 'params' | 'firstMoments' | 'secondMoments' | 'running' | 'step'>;
type Kernel = { pipeline: GPUComputePipeline; bindGroup: GPUBindGroup; workgroups: number };

/** null ohne WebGPU. */
export async function geraet(): Promise<GPUDevice | null> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  return adapter ? adapter.requestDevice() : null;
}

/** Puffer und Kernel für Stapel bis `stapel` Felder. laengen: Länge je Gewicht in der Reihenfolge von createModel(). */
export async function gpuTraining(device: GPUDevice, laengen: number[], stapel: number) {
  const module = async (name: string, code: string) => {
    const shaderModule = device.createShaderModule({ code });
    const fehler = (await shaderModule.getCompilationInfo()).messages.filter((message) => message.type === 'error');
    if (fehler.length) throw new Error(`${name}: ${fehler.map((message) => `${message.lineNum}:${message.linePos} ${message.message}`).join('; ')}`);
    return shaderModule;
  };
  const code = { faltung: await module('faltung', faltung), batchnorm: await module('batchnorm', batchnorm), dicht: await module('dicht', dicht), adam: await module('adam', adamCode) };

  const { STORAGE, COPY_DST, COPY_SRC, MAP_READ, UNIFORM } = GPUBufferUsage;
  const buffer = (floats: number) => device.createBuffer({ size: Math.max(16, floats * 4), usage: STORAGE | COPY_DST | COPY_SRC });
  // Alle Gewichte in einem Puffer, damit Adam ein Dispatch bleibt; Bindungs-Offsets müssen auf 256 Byte liegen.
  const anordnung = (teilLaengen: number[]) => {
    const offsets: number[] = [];
    let summe = 0;
    for (const laenge of teilLaengen) (offsets.push(summe), (summe += Math.ceil(laenge / 64) * 64));
    return { offsets, summe };
  };
  const gewichte = anordnung(laengen), laufLaengen = CONV.flatMap(([, outChannels]) => [outChannels, outChannels]), lauf = anordnung(laufLaengen);
  const params = buffer(gewichte.summe), grads = buffer(gewichte.summe), firstMoments = buffer(gewichte.summe), secondMoments = buffer(gewichte.summe);
  const laufend = buffer(lauf.summe);
  const paramsBinding = (index: number) => ({ buffer: params, offset: gewichte.offsets[index] * 4, size: laengen[index] * 4 });
  const gradsBinding = (index: number) => ({ buffer: grads, offset: gewichte.offsets[index] * 4, size: laengen[index] * 4 });
  const laufendBinding = (index: number) => ({ buffer: laufend, offset: lauf.offsets[index] * 4, size: laufLaengen[index] * 4 });

  const inputs = buffer(stapel * INPUT), mask = buffer(stapel * FLAT), targets = buffer(stapel), hidden = buffer(stapel * HIDDEN);
  const hiddenGradient = buffer(stapel * HIDDEN), logitsGradient = buffer(stapel * CLASSES), loss = buffer(stapel), flatGradient = buffer(stapel * FLAT);
  const schichten = CONV.map(([inChannels, outChannels, height, width], schicht) => ({
    convolution: buffer(stapel * outChannels * height * width), convolutionGradient: buffer(stapel * outChannels * height * width),
    pooled: buffer((stapel * outChannels * height * width) / 4), maxIndex: buffer((stapel * outChannels * height * width) / 4),
    gruppenWerte: buffer(6 * GRUPPEN * outChannels), sourceGradient: schicht > 0 ? buffer(stapel * inChannels * height * width) : null,
  }));
  const adamSchritt = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
  let step = 0;

  const ganz = (gpuBuffer: GPUBuffer) => ({ buffer: gpuBuffer });
  const kernel = async (module: GPUShaderModule, entryPoint: string, constants: Record<string, number>,
    bindungen: Record<number, GPUBufferBinding>, workgroups: number): Promise<Kernel> => {
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint, constants } });
    const entries = Object.entries(bindungen).map(([binding, resource]) => ({ binding: Number(binding), resource }));
    return { pipeline, bindGroup: device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }), workgroups };
  };
  const je256 = (count: number) => Math.ceil(count / 256);

  const adamKernel = await kernel(code.adam, 'adam', {
    BETA1: ADAM.beta1, BETA2: ADAM.beta2, ONE_MINUS_BETA1: 1 - ADAM.beta1, ONE_MINUS_BETA2: 1 - ADAM.beta2, EPSILON: ADAM.epsilon,
  },
    { 0: ganz(params), 1: ganz(grads), 2: ganz(firstMoments), 3: ganz(secondMoments), 4: ganz(adamSchritt) }, je256(gewichte.summe));

  /** Alle Kernel eines Schritts ohne Adam; Pipelines je (felder, gruppen) einmal erzeugt. */
  const cache = new Map<string, Promise<Kernel[]>>();
  function kernelFuer(felder: number, gruppen: number) {
    const key = `${felder}/${gruppen}`;
    if (!cache.has(key)) cache.set(key, (async () => {
      const vor: Promise<Kernel>[] = [], zurueck: Promise<Kernel>[] = [];
      CONV.forEach(([inChannels, outChannels, height, width], schicht) => {
        const buffers = schichten[schicht], source = schicht ? schichten[schicht - 1].pooled : inputs, planeSize = height * width;
        const faltungKonstanten = { FELDER: felder, IN_CHANNELS: inChannels, OUT_CHANNELS: outChannels, HEIGHT: height, WIDTH: width };
        const batchnormKonstanten = {
          FELDER: felder, GRUPPEN: gruppen, CHANNELS: outChannels, HEIGHT: height, WIDTH: width, MAX_GRUPPEN: GRUPPEN, EPSILON, MOMENTUM,
        };
        vor.push(
          kernel(code.faltung, 'forward', faltungKonstanten,
            { 0: ganz(source), 1: paramsBinding(4 * schicht), 2: paramsBinding(4 * schicht + 1), 4: ganz(buffers.convolution) },
            je256(felder * outChannels * planeSize)),
          kernel(code.batchnorm, 'stats', batchnormKonstanten,
            { 0: ganz(buffers.convolution), 1: ganz(buffers.gruppenWerte), 2: laufendBinding(2 * schicht), 3: laufendBinding(2 * schicht + 1) },
            gruppen * outChannels),
          kernel(code.batchnorm, 'mitteln', batchnormKonstanten,
            { 1: ganz(buffers.gruppenWerte), 2: laufendBinding(2 * schicht), 3: laufendBinding(2 * schicht + 1) }, Math.ceil(outChannels / 64)),
          kernel(code.batchnorm, 'anwenden', batchnormKonstanten, {
            0: ganz(buffers.convolution), 1: ganz(buffers.gruppenWerte), 4: paramsBinding(4 * schicht + 2), 5: paramsBinding(4 * schicht + 3),
            6: ganz(buffers.pooled), 7: ganz(buffers.maxIndex),
          }, je256((felder * outChannels * planeSize) / 4)),
        );
        const pooledGradient = schicht === CONV.length - 1 ? flatGradient : schichten[schicht + 1].sourceGradient!;
        zurueck.unshift(...[
          kernel(code.batchnorm, 'rueckStats', batchnormKonstanten,
            { 0: ganz(buffers.convolution), 1: ganz(buffers.gruppenWerte), 7: ganz(buffers.maxIndex), 8: ganz(pooledGradient) },
            gruppen * outChannels),
          kernel(code.batchnorm, 'rueckParam', batchnormKonstanten,
            { 1: ganz(buffers.gruppenWerte), 10: gradsBinding(4 * schicht + 2), 11: gradsBinding(4 * schicht + 3) }, Math.ceil(outChannels / 64)),
          kernel(code.batchnorm, 'rueckAnwenden', batchnormKonstanten, {
            0: ganz(buffers.convolution), 1: ganz(buffers.gruppenWerte), 4: paramsBinding(4 * schicht + 2), 7: ganz(buffers.maxIndex),
            8: ganz(pooledGradient), 9: ganz(buffers.convolutionGradient),
          }, je256(felder * outChannels * planeSize)),
          kernel(code.faltung, 'backWeights', faltungKonstanten,
            { 0: ganz(source), 3: ganz(buffers.convolutionGradient), 5: gradsBinding(4 * schicht), 6: gradsBinding(4 * schicht + 1) },
            outChannels * inChannels),
          ...(buffers.sourceGradient ? [kernel(code.faltung, 'backSource', faltungKonstanten,
            { 1: paramsBinding(4 * schicht), 3: ganz(buffers.convolutionGradient), 7: ganz(buffers.sourceGradient) },
            je256(felder * inChannels * planeSize))] : []),
        ]);
      });
      const flat = ganz(schichten[CONV.length - 1].pooled), dichtKonstanten = { FELDER: felder, FLAT, HIDDEN };
      return Promise.all([
        ...vor,
        kernel(code.dicht, 'fc1', dichtKonstanten,
          { 0: flat, 1: ganz(mask), 2: paramsBinding(12), 3: paramsBinding(13), 4: ganz(hidden) }, je256(felder * HIDDEN)),
        kernel(code.dicht, 'fc2', dichtKonstanten, {
          4: ganz(hidden), 5: paramsBinding(14), 6: paramsBinding(15), 7: ganz(targets), 8: ganz(loss), 9: ganz(logitsGradient),
        }, Math.ceil(felder / 64)),
        kernel(code.dicht, 'fc2Rueck', dichtKonstanten,
          { 4: ganz(hidden), 9: ganz(logitsGradient), 10: gradsBinding(14), 11: gradsBinding(15) }, Math.ceil((CLASSES * (HIDDEN + 1)) / 64)),
        kernel(code.dicht, 'fc2RueckSource', dichtKonstanten,
          { 4: ganz(hidden), 5: paramsBinding(14), 9: ganz(logitsGradient), 12: ganz(hiddenGradient) }, je256(felder * HIDDEN)),
        kernel(code.dicht, 'fc1Rueck', dichtKonstanten,
          { 0: flat, 1: ganz(mask), 10: gradsBinding(12), 11: gradsBinding(13), 12: ganz(hiddenGradient) }, je256(HIDDEN * (FLAT + 1))),
        kernel(code.dicht, 'fc1RueckSource', dichtKonstanten,
          { 1: ganz(mask), 2: paramsBinding(12), 12: ganz(hiddenGradient), 13: ganz(flatGradient) }, je256(felder * FLAT)),
        ...zurueck,
      ]);
    })());
    return cache.get(key)!;
  }

  const packen = (arrays: Floats[], layout: { offsets: number[]; summe: number }) => {
    const packed = new Float32Array(layout.summe);
    arrays.forEach((array, index) => packed.set(array, layout.offsets[index]));
    return packed;
  };

  return {
    kernelFuer,

    /** Gewichte, Momente, laufende Werte und Schrittzahl hochladen. */
    laden(zustand: Zustand) {
      const queue = device.queue;
      queue.writeBuffer(params, 0, packen(zustand.params, gewichte));
      queue.writeBuffer(firstMoments, 0, packen(zustand.firstMoments, gewichte));
      queue.writeBuffer(secondMoments, 0, packen(zustand.secondMoments, gewichte));
      queue.writeBuffer(laufend, 0, packen(zustand.running.flatMap(({ mean, variance }) => [mean, variance]), lauf));
      step = zustand.step;
    },

    hochladen(daten: Stapel) {
      device.queue.writeBuffer(inputs, 0, daten.inputs);
      device.queue.writeBuffer(mask, 0, daten.mask);
      device.queue.writeBuffer(targets, 0, daten.targets);
    },

    /** Vorwärts und rückwärts, mit adam danach Adam; ein Submit, keine Synchronisation.
     *  verlust: Verlust je Feld danach in diesen Puffer ab offset (Byte) kopieren, etwa in einen MAP_READ-Puffer. */
    async rechnen(felder: number, gruppen: number,
      { adam = false, verlust }: { adam?: boolean; verlust?: { buffer: GPUBuffer; offset: number } } = {}) {
      const liste = await kernelFuer(felder, gruppen);
      const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
      for (const dispatch of adam ? [...liste, adamKernel] : liste) {
        pass.setPipeline(dispatch.pipeline);
        pass.setBindGroup(0, dispatch.bindGroup);
        pass.dispatchWorkgroups(dispatch.workgroups);
      }
      pass.end();
      if (verlust) encoder.copyBufferToBuffer(loss, 0, verlust.buffer, verlust.offset, felder * 4);
      if (adam) {
        step++;
        const firstCorrection = 1 - ADAM.beta1 ** step, secondCorrection = Math.sqrt(1 - ADAM.beta2 ** step);
        device.queue.writeBuffer(adamSchritt, 0, new Float32Array([ADAM.learningRate / firstCorrection, secondCorrection]));
      }
      device.queue.submit([encoder.finish()]);
    },

    /** Zustand, Gradienten und Zwischenwerte je Gruppe zurücklesen: am Ende und für den Abgleich, nicht je Schritt. */
    async lesen(felder: number) {
      const quellen: [string, GPUBuffer][] = [['params', params], ['grads', grads], ['firstMoments', firstMoments], ['secondMoments', secondMoments],
        ['laufend', laufend], ['loss', loss], ...schichten.map((buffers, schicht): [string, GPUBuffer] => [`gruppe${schicht}`, buffers.gruppenWerte])];
      const encoder = device.createCommandEncoder();
      const ziele = quellen.map(([name, quelle]): [string, GPUBuffer] => {
        const ziel = device.createBuffer({ size: quelle.size, usage: MAP_READ | COPY_DST });
        encoder.copyBufferToBuffer(quelle, 0, ziel, 0, quelle.size);
        return [name, ziel];
      });
      device.queue.submit([encoder.finish()]);
      const daten: Record<string, Float32Array> = Object.fromEntries(await Promise.all(ziele.map(async ([name, ziel]) => {
        await ziel.mapAsync(GPUMapMode.READ);
        const werte = new Float32Array(ziel.getMappedRange()).slice();
        ziel.destroy();
        return [name, werte];
      })));
      const tensoren = (werte: Float32Array) => laengen.map((laenge, index) => werte.slice(gewichte.offsets[index], gewichte.offsets[index] + laenge));
      const laufWert = (index: number) => daten.laufend.slice(lauf.offsets[index], lauf.offsets[index] + laufLaengen[index]);
      return {
        params: tensoren(daten.params), grads: tensoren(daten.grads), firstMoments: tensoren(daten.firstMoments), secondMoments: tensoren(daten.secondMoments), step,
        running: CONV.map((_, schicht) => ({ mean: laufWert(2 * schicht), variance: laufWert(2 * schicht + 1) })) as Running,
        loss: daten.loss.slice(0, felder),
        gruppen: CONV.map(([, outChannels], schicht) => {
          const alle = daten[`gruppe${schicht}`], wert = (slot: number) => alle.slice(slot * GRUPPEN * outChannels, (slot + 1) * GRUPPEN * outChannels);
          return {
            mean: wert(0), inverseDeviation: wert(1), runningMean: wert(2), runningVariance: wert(3), gradientSum: wert(4), gradientNormalizedSum: wert(5),
          };
        }),
      };
    },
  };
}

/**
 * Wie train() mit GRUPPEN Rechnern, gleicher Zufall: dasselbe Netz bis auf Float32-Rundung. Wirft bei
 * WebGPU-Fehlern und verlorenem Device.
 */
export async function trainGpu(device: GPUDevice, patches: Uint8Array, targets: Uint8Array, seed: number,
  { epochs = 40, batch = 128, onEpoch = (_epoch: number, _loss: number) => {} }:
  { epochs?: number; batch?: number; onEpoch?: (epoch: number, loss: number) => void } = {}): Promise<Model> {
  const nextRandom = random(seed), model = createModel(nextRandom);
  const gpu = await gpuTraining(device, model.params.map((param) => param.length), batch);
  gpu.laden(model);
  const fehler: string[] = [], melden = (event: GPUUncapturedErrorEvent) => fehler.push(event.error.message);
  device.addEventListener('uncapturederror', melden);
  // Verlust je Feld bleibt bis zum Epochenende auf der GPU: ein Warten je Epoche statt je Schritt.
  const verlust = device.createBuffer({ size: targets.length * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  try {
    // Die CPU bereitet den nächsten Stapel vor, während die GPU rechnet, aber höchstens zwei Stapel voraus:
    // sonst wächst der Staging-Speicher von writeBuffer mit jedem Schritt.
    const unterwegs: Promise<void>[] = [];
    let position = 0;
    for (const { epoche, indices, seeds, ende } of stapelFolge(nextRandom, targets.length, epochs, batch)) {
      const stapel = stapelVorbereiten(patches, targets, indices, seeds);
      if (unterwegs.length >= 2) await unterwegs.shift();
      gpu.hochladen(stapel);
      await gpu.rechnen(indices.length, seeds.length, { adam: true, verlust: { buffer: verlust, offset: position * 4 } });
      unterwegs.push(device.queue.onSubmittedWorkDone());
      position += indices.length;
      if (!ende) continue;
      await verlust.mapAsync(GPUMapMode.READ);
      const summe = new Float32Array(verlust.getMappedRange()).reduce((total, value) => total + value, 0);
      verlust.unmap();
      if (fehler.length) throw new Error(`WebGPU: ${fehler.join('; ')}`);
      onEpoch(epoche, summe / targets.length);
      position = 0;
    }
    const zustand = await gpu.lesen(0);
    return { FloatArray: Float32Array, params: zustand.params, grads: zustand.grads, firstMoments: zustand.firstMoments, secondMoments: zustand.secondMoments, running: zustand.running, step: zustand.step };
  } finally {
    device.removeEventListener('uncapturederror', melden);
    verlust.destroy();
  }
}

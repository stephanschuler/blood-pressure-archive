// Ziffernleser trainieren: Störungen, BatchNorm, Dropout, Adam.
// Ohne Abhängigkeit zu Node oder Browser: läuft im Werkzeug und im Worker der Trainingsseite.
import { gaussianBlur } from '../src/erkennung/image';
import {
  BLANK, INPUT, INPUT_H, INPUT_W, PATCH, PATCH_H, PATCH_W, conv3x3, crop, foldBatchNorm, type Floats, type Netz,
} from '../src/erkennung/ziffernleser';

export type Random = () => number;

/** mulberry32: gleicher Seed, gleicher Lauf. */
export function random(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

const uniform = (nextRandom: Random, min: number, max: number) => min + nextRandom() * (max - min);
const integer = (nextRandom: Random, min: number, max: number) => min + Math.floor(nextRandom() * (max - min)); // [min, max)

/** Störungen: Schattenkante, Kabel, Kontrast, Unschärfe, Lage. */
export function augment(patch: Uint8Array, nextRandom: Random, input: Floats) {
  const width = PATCH_W, height = PATCH_H;
  let pixels: Float32Array = Float32Array.from(patch);
  if (nextRandom() < 0.5) {
    const angle = uniform(nextRandom, 0, 2 * Math.PI), edgeX = uniform(nextRandom, 0, width), edgeY = uniform(nextRandom, 0, height);
    const darkening = uniform(nextRandom, 0.3, 0.85);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    for (let y = 0; y < height; y++) for (let i = 0; i < width; i++) if ((i - edgeX) * cos + (y - edgeY) * sin > 0) pixels[y * width + i] *= darkening;
  }
  if (nextRandom() < 0.3) {
    // cv2.line von (topX, 0) nach (bottomX, height): Pixel im Abstand bis zur halben Strichstärke
    const topX = Math.trunc(uniform(nextRandom, -10, width + 10)), bottomX = Math.trunc(uniform(nextRandom, -10, width + 10));
    let mean = 0;
    for (let i = 0; i < PATCH; i++) mean += pixels[i];
    const color = (mean / PATCH) * uniform(nextRandom, 0.1, 0.5), halfWidth = integer(nextRandom, 3, 9) / 2;
    const deltaX = bottomX - topX, lengthSquared = deltaX * deltaX + height * height;
    for (let y = 0; y < height; y++)
      for (let i = 0; i < width; i++) {
        const projection = Math.min(1, Math.max(0, ((i - topX) * deltaX + y * height) / lengthSquared));
        if ((i - topX - projection * deltaX) ** 2 + (y - projection * height) ** 2 <= halfWidth * halfWidth) pixels[y * width + i] = color;
      }
  }
  const gain = uniform(nextRandom, 0.6, 1.4), offset = uniform(nextRandom, -30, 30);
  for (let i = 0; i < PATCH; i++) pixels[i] = pixels[i] * gain + offset;
  if (nextRandom() < 0.3) {
    const sigma = uniform(nextRandom, 0.5, 1.5);
    pixels = gaussianBlur({ w: width, h: height, data: pixels }, Math.round(sigma * 8 + 1) | 1, sigma).data; // ksize wie cv2 bei float
  }
  crop(pixels, integer(nextRandom, 0, PATCH_W - INPUT_W + 1), integer(nextRandom, 0, PATCH_H - INPUT_H + 1), input);
}

type ArrayType = Float32ArrayConstructor | Float64ArrayConstructor;
export const CONV = [[1, 16, INPUT_H, INPUT_W], [16, 32, INPUT_H / 2, INPUT_W / 2], [32, 64, INPUT_H / 4, INPUT_W / 4]];
export const FLAT = 64 * (INPUT_H / 8) * (INPUT_W / 8), HIDDEN = 64, CLASSES = BLANK + 1;
export const DROPOUT = 0.3, MOMENTUM = 0.1, EPSILON = 1e-5;
export const ADAM = { learningRate: 1e-3, beta1: 0.9, beta2: 0.999, epsilon: 1e-8 };

/**
 * params/grads: je Faltung w, b, gamma, beta, dann je dichter Schicht w, b. running: Mittel und
 * Varianz je BatchNorm wie PyTorch (Varianz als Stichprobe, Impuls 0,1).
 */
export type Model = {
  FloatArray: ArrayType;
  params: Floats[];
  grads: Floats[];
  firstMoments: Floats[];
  secondMoments: Floats[];
  running: { mean: Floats; variance: Floats }[];
  step: number;
};

/** Startwerte wie PyTorch: w und b gleichverteilt in ±1/√fan_in, gamma 1, beta 0. */
export function createModel(nextRandom: Random, FloatArray: ArrayType = Float32Array): Model {
  const fill = (length: number, bound: number) => {
    const values = new FloatArray(length);
    for (let i = 0; i < length; i++) values[i] = uniform(nextRandom, -bound, bound);
    return values;
  };
  const params: Floats[] = [];
  for (const [inChannels, outChannels] of CONV) {
    const bound = 1 / Math.sqrt(inChannels * 9);
    params.push(fill(outChannels * inChannels * 9, bound), fill(outChannels, bound), new FloatArray(outChannels).fill(1), new FloatArray(outChannels));
  }
  for (const [inputs, outputs] of [[FLAT, HIDDEN], [HIDDEN, CLASSES]])
    params.push(fill(outputs * inputs, 1 / Math.sqrt(inputs)), fill(outputs, 1 / Math.sqrt(inputs)));
  const zeros = () => params.map((param) => new FloatArray(param.length));
  return {
    FloatArray, params, grads: zeros(), firstMoments: zeros(), secondMoments: zeros(), step: 0,
    running: CONV.map(([, outChannels]) => ({ mean: new FloatArray(outChannels), variance: new FloatArray(outChannels).fill(1) })),
  };
}

/**
 * BatchNorm im Trainingsmodus, in place: normalized kommt als Faltungsausgabe und wird x̂,
 * output = gamma·x̂ + beta. Gibt 1/σ je Kanal zurück.
 */
function batchNorm(normalized: Floats, output: Floats, felder: number, channels: number, planeSize: number, gamma: Floats,
  beta: Floats, running: Model['running'][number], FloatArray: ArrayType): Floats {
  const inverseDeviation = new FloatArray(channels), count = felder * planeSize;
  for (let channel = 0; channel < channels; channel++) {
    let sum = 0, squares = 0;
    for (let feld = 0; feld < felder; feld++)
      for (let i = (feld * channels + channel) * planeSize, end = i + planeSize; i < end; i++) sum += normalized[i];
    const mean = sum / count;
    for (let feld = 0; feld < felder; feld++)
      for (let i = (feld * channels + channel) * planeSize, end = i + planeSize; i < end; i++) squares += (normalized[i] - mean) ** 2;
    const variance = squares / count, channelInverseDeviation = 1 / Math.sqrt(variance + EPSILON);
    running.mean[channel] += MOMENTUM * (mean - running.mean[channel]);
    running.variance[channel] += MOMENTUM * ((variance * count) / (count - 1) - running.variance[channel]);
    inverseDeviation[channel] = channelInverseDeviation;
    for (let feld = 0; feld < felder; feld++)
      for (let i = (feld * channels + channel) * planeSize, end = i + planeSize; i < end; i++)
        output[i] = gamma[channel] * (normalized[i] = (normalized[i] - mean) * channelInverseDeviation) + beta[channel];
  }
  return inverseDeviation;
}

/** outputGradient wird zum Gradienten der Faltungsausgabe; gammaGradient und betaGradient aufsummiert. */
function batchNormBack(outputGradient: Floats, normalized: Floats, felder: number, channels: number, planeSize: number,
  gamma: Floats, inverseDeviation: Floats, gammaGradient: Floats, betaGradient: Floats) {
  const count = felder * planeSize;
  for (let channel = 0; channel < channels; channel++) {
    let gradientSum = 0, gradientDotNormalized = 0;
    for (let feld = 0; feld < felder; feld++)
      for (let i = (feld * channels + channel) * planeSize, end = i + planeSize; i < end; i++) {
        gradientSum += outputGradient[i];
        gradientDotNormalized += outputGradient[i] * normalized[i];
      }
    gammaGradient[channel] += gradientDotNormalized;
    betaGradient[channel] += gradientSum;
    const scale = (gamma[channel] * inverseDeviation[channel]) / count;
    for (let feld = 0; feld < felder; feld++)
      for (let i = (feld * channels + channel) * planeSize, end = i + planeSize; i < end; i++)
        outputGradient[i] = scale * (count * outputGradient[i] - gradientSum - normalized[i] * gradientDotNormalized);
  }
}

/** ReLU und MaxPool 2×2; maxIndex: Index des Maximums in input, -1 wenn die ReLU abschneidet. */
function poolRelu(input: Floats, planes: number, height: number, width: number, output: Floats, maxIndex: Int32Array) {
  for (let plane = 0, outputIndex = 0; plane < planes; plane++)
    for (let y = 0; y < height; y += 2)
      for (let x = 0; x < width; x += 2, outputIndex++) {
        const topLeft = plane * height * width + y * width + x;
        let best = topLeft;
        if (input[topLeft + 1] > input[best]) best = topLeft + 1;
        if (input[topLeft + width] > input[best]) best = topLeft + width;
        if (input[topLeft + width + 1] > input[best]) best = topLeft + width + 1;
        const maximum = input[best];
        output[outputIndex] = maximum > 0 ? maximum : 0;
        maxIndex[outputIndex] = maximum > 0 ? best : -1;
      }
}

/** Faltung rückwärts: weightGradient, biasGradient aufsummiert, inputGradient (falls gegeben) aufsummiert. */
function conv3x3Back(input: Floats, inChannels: number, height: number, width: number, weights: Floats, outChannels: number,
  outputGradient: Floats, weightGradient: Floats, biasGradient: Floats, inputGradient: Floats | null) {
  const planeSize = height * width;
  for (let outChannel = 0; outChannel < outChannels; outChannel++) {
    const outOffset = outChannel * planeSize;
    let biasSum = 0;
    for (let i = outOffset; i < outOffset + planeSize; i++) biasSum += outputGradient[i];
    biasGradient[outChannel] += biasSum;
    for (let inChannel = 0; inChannel < inChannels; inChannel++) {
      for (let kernelY = 0; kernelY < 3; kernelY++) {
        const yStart = kernelY === 0 ? 1 : 0, yEnd = kernelY === 2 ? height - 1 : height;
        for (let kernelX = 0; kernelX < 3; kernelX++) {
          const kernelIndex = ((outChannel * inChannels + inChannel) * 3 + kernelY) * 3 + kernelX, weight = weights[kernelIndex];
          const xStart = kernelX === 0 ? 1 : 0, xEnd = kernelX === 2 ? width - 1 : width;
          const inputShift = inChannel * planeSize + (kernelY - 1) * width + kernelX - 1;
          let weightSum = 0;
          for (let y = yStart; y < yEnd; y++) {
            const outRow = outOffset + y * width, inRow = inputShift + y * width;
            if (inputGradient) for (let x = xStart; x < xEnd; x++) {
              const gradient = outputGradient[outRow + x];
              weightSum += gradient * input[inRow + x];
              inputGradient[inRow + x] += weight * gradient;
            }
            else for (let x = xStart; x < xEnd; x++) weightSum += outputGradient[outRow + x] * input[inRow + x];
          }
          weightGradient[kernelIndex] += weightSum;
        }
      }
    }
  }
}

/**
 * Vorwärts im Trainingsmodus und rückwärts; Gradienten landen in model.grads (vorher genullt).
 * inputs: je Feld eine normierte Eingabe INPUT_H×INPUT_W. Gibt den mittleren Kreuzentropie-Verlust zurück.
 */
export function gradients(model: Model, inputs: Floats, targets: ArrayLike<number>, nextRandom: Random): number {
  const { FloatArray, params, grads } = model;
  const felder = targets.length;
  for (const gradient of grads) gradient.fill(0);
  let layerInput: Floats = inputs;
  const keep: { input: Floats; normalized: Floats; output: Floats; inverseDeviation: Floats; maxIndex: Int32Array }[] = [];
  CONV.forEach(([inChannels, outChannels, height, width], layerIndex) => {
    const planeSize = height * width;
    const normalized = new FloatArray(felder * outChannels * planeSize), output = new FloatArray(felder * outChannels * planeSize);
    const layer = { weights: params[4 * layerIndex], bias: params[4 * layerIndex + 1] };
    for (let feld = 0; feld < felder; feld++)
      conv3x3(layerInput.subarray(feld * inChannels * planeSize, (feld + 1) * inChannels * planeSize), inChannels, height, width, layer,
        normalized.subarray(feld * outChannels * planeSize, (feld + 1) * outChannels * planeSize));
    const inverseDeviation = batchNorm(normalized, output, felder, outChannels, planeSize, params[4 * layerIndex + 2],
      params[4 * layerIndex + 3], model.running[layerIndex], FloatArray);
    const pooled = new FloatArray((felder * outChannels * planeSize) / 4), maxIndex = new Int32Array(pooled.length);
    poolRelu(output, felder * outChannels, height, width, pooled, maxIndex);
    keep.push({ input: layerInput, normalized, output, inverseDeviation, maxIndex });
    layerInput = pooled;
  });
  const flat = layerInput, mask = new FloatArray(flat.length);
  for (let i = 0; i < flat.length; i++) flat[i] *= mask[i] = nextRandom() < DROPOUT ? 0 : 1 / (1 - DROPOUT);
  const [hiddenWeights, hiddenBias, outputWeights, outputBias] = params.slice(12);
  const hidden = new FloatArray(felder * HIDDEN), logits = new FloatArray(felder * CLASSES);
  for (let feld = 0; feld < felder; feld++) {
    for (let neuron = 0; neuron < HIDDEN; neuron++) {
      let sum = hiddenBias[neuron];
      for (let i = 0, weightRow = neuron * FLAT, flatRow = feld * FLAT; i < FLAT; i++) sum += hiddenWeights[weightRow + i] * flat[flatRow + i];
      hidden[feld * HIDDEN + neuron] = sum > 0 ? sum : 0;
    }
    for (let neuron = 0; neuron < CLASSES; neuron++) {
      let sum = outputBias[neuron];
      for (let i = 0; i < HIDDEN; i++) sum += outputWeights[neuron * HIDDEN + i] * hidden[feld * HIDDEN + i];
      logits[feld * CLASSES + neuron] = sum;
    }
  }

  // Softmax und Kreuzentropie; logits wird zu dlogits
  let loss = 0;
  for (let feld = 0; feld < felder; feld++) {
    const feldLogits = logits.subarray(feld * CLASSES, (feld + 1) * CLASSES);
    let max = -Infinity, expSum = 0;
    for (const logit of feldLogits) max = Math.max(max, logit);
    for (const logit of feldLogits) expSum += Math.exp(logit - max);
    loss += Math.log(expSum) + max - feldLogits[targets[feld]];
    for (let classIndex = 0; classIndex < CLASSES; classIndex++)
      feldLogits[classIndex] = (Math.exp(feldLogits[classIndex] - max) / expSum - (classIndex === targets[feld] ? 1 : 0)) / felder;
  }

  const [hiddenWeightGradient, hiddenBiasGradient, outputWeightGradient, outputBiasGradient] = grads.slice(12);
  const flatGradient = new FloatArray(flat.length);
  for (let feld = 0; feld < felder; feld++) {
    const hiddenGradient = new FloatArray(HIDDEN);
    for (let neuron = 0; neuron < CLASSES; neuron++) {
      const gradient = logits[feld * CLASSES + neuron];
      outputBiasGradient[neuron] += gradient;
      for (let i = 0; i < HIDDEN; i++) {
        outputWeightGradient[neuron * HIDDEN + i] += gradient * hidden[feld * HIDDEN + i];
        hiddenGradient[i] += gradient * outputWeights[neuron * HIDDEN + i];
      }
    }
    for (let neuron = 0; neuron < HIDDEN; neuron++) {
      if (hidden[feld * HIDDEN + neuron] <= 0) continue;
      const gradient = hiddenGradient[neuron];
      hiddenBiasGradient[neuron] += gradient;
      for (let i = 0, weightRow = neuron * FLAT, flatRow = feld * FLAT; i < FLAT; i++) {
        hiddenWeightGradient[weightRow + i] += gradient * flat[flatRow + i];
        flatGradient[flatRow + i] += gradient * hiddenWeights[weightRow + i];
      }
    }
  }
  for (let i = 0; i < flatGradient.length; i++) flatGradient[i] *= mask[i];

  let pooledGradient: Floats = flatGradient;
  for (let layerIndex = CONV.length - 1; layerIndex >= 0; layerIndex--) {
    const [inChannels, outChannels, height, width] = CONV[layerIndex], planeSize = height * width;
    const { input, normalized, inverseDeviation, maxIndex } = keep[layerIndex];
    const outputGradient = new FloatArray(felder * outChannels * planeSize);
    for (let i = 0; i < maxIndex.length; i++) if (maxIndex[i] >= 0) outputGradient[maxIndex[i]] += pooledGradient[i];
    batchNormBack(outputGradient, normalized, felder, outChannels, planeSize, params[4 * layerIndex + 2], inverseDeviation,
      grads[4 * layerIndex + 2], grads[4 * layerIndex + 3]);
    const inputGradient = layerIndex > 0 ? new FloatArray(felder * inChannels * planeSize) : null;
    for (let feld = 0; feld < felder; feld++)
      conv3x3Back(input.subarray(feld * inChannels * planeSize, (feld + 1) * inChannels * planeSize), inChannels, height, width,
        params[4 * layerIndex], outChannels, outputGradient.subarray(feld * outChannels * planeSize, (feld + 1) * outChannels * planeSize),
        grads[4 * layerIndex], grads[4 * layerIndex + 1],
        inputGradient && inputGradient.subarray(feld * inChannels * planeSize, (feld + 1) * inChannels * planeSize));
    if (inputGradient) pooledGradient = inputGradient;
  }
  return loss / felder;
}

/** Ein Adam-Schritt wie torch.optim.Adam. */
export function adam(model: Model) {
  const step = ++model.step, { learningRate, beta1, beta2, epsilon } = ADAM;
  const firstCorrection = 1 - beta1 ** step, secondCorrection = Math.sqrt(1 - beta2 ** step);
  model.params.forEach((param, paramIndex) => {
    const gradient = model.grads[paramIndex], firstMoment = model.firstMoments[paramIndex], secondMoment = model.secondMoments[paramIndex];
    for (let i = 0; i < param.length; i++) {
      firstMoment[i] = beta1 * firstMoment[i] + (1 - beta1) * gradient[i];
      secondMoment[i] = beta2 * secondMoment[i] + (1 - beta2) * gradient[i] * gradient[i];
      param[i] -= (learningRate / firstCorrection) * (firstMoment[i] / (Math.sqrt(secondMoment[i]) / secondCorrection + epsilon));
    }
  });
}

/** Gewichte zum Lesen: BatchNorm mit den laufenden Werten gefaltet, Float32 wie toBytes(). */
export function toNetz(model: Model): Netz {
  const toFloat32 = (values: Floats) => Float32Array.from(values), params = model.params;
  return [
    ...CONV.map((_, layerIndex) => foldBatchNorm(
      { weights: toFloat32(params[4 * layerIndex]), bias: toFloat32(params[4 * layerIndex + 1]) },
      toFloat32(params[4 * layerIndex + 2]), toFloat32(params[4 * layerIndex + 3]),
      toFloat32(model.running[layerIndex].mean), toFloat32(model.running[layerIndex].variance), EPSILON)),
    { weights: toFloat32(params[12]), bias: toFloat32(params[13]) }, { weights: toFloat32(params[14]), bias: toFloat32(params[15]) },
  ];
}

export type Running = Model['running'];
/** Teil eines Stapels für einen Worker: Indizes in die Felder, Seed für Störungen und Dropout. */
export type Auftrag = { params: Float32Array[]; running: Running; indices: Int32Array; seed: number };
export type Teilergebnis = { grads: Float32Array[]; running: Running; loss: number };
/** Rechnet einen Auftrag: im Worker der Trainingsseite oder im selben Thread. */
export type Rechner = (auftrag: Auftrag) => Promise<Teilergebnis>;

/** Gradienten über einen Teil des Stapels; BatchNorm mit der Statistik nur dieses Teils. */
export function teilschritt(patches: Uint8Array, targets: Uint8Array, { params, running, indices, seed }: Auftrag): Teilergebnis {
  const nextRandom = random(seed), felder = indices.length, inputs = new Float32Array(felder * INPUT);
  indices.forEach((patchIndex, feld) => augment(patches.subarray(patchIndex * PATCH, (patchIndex + 1) * PATCH), nextRandom,
    inputs.subarray(feld * INPUT, (feld + 1) * INPUT)));
  const model: Model = {
    FloatArray: Float32Array, params, grads: params.map((param) => new Float32Array(param.length)), firstMoments: [], secondMoments: [], running, step: 0,
  };
  const loss = gradients(model, inputs, Array.from(indices, (patchIndex) => targets[patchIndex]), nextRandom);
  return { grads: model.grads as Float32Array[], running, loss };
}

export const lokal = (patches: Uint8Array, targets: Uint8Array): Rechner => async (auftrag) => teilschritt(patches, targets, auftrag);

const kopie = (running: Running): Running => running.map(({ mean, variance }) => ({ mean: mean.slice(), variance: variance.slice() }));

/**
 * 40 Epochen, Stapel 128, je Stapel frisch gestörte Felder. Jeder Stapel wird auf die
 * Rechner geteilt; Gradienten und BatchNorm-Statistik nach Anteil gemittelt, Adam im Aufrufer.
 * patches: Felder aus cells() hintereinander, targets: Klasse je Feld.
 */
export async function train(patches: Uint8Array, targets: Uint8Array, seed: number,
  { epochs = 40, batch = 128, rechner = [lokal(patches, targets)], onEpoch = (_epoch: number, _loss: number) => {} }:
  { epochs?: number; batch?: number; rechner?: Rechner[]; onEpoch?: (epoch: number, loss: number) => void } = {}): Promise<Model> {
  const nextRandom = random(seed), model = createModel(nextRandom);
  const order = Int32Array.from(targets, (_, i) => i);
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(nextRandom() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    let loss = 0;
    for (let i = 0; i < order.length; i += batch) {
      const batchIndices = order.subarray(i, i + batch), teilAnzahl = Math.min(rechner.length, batchIndices.length);
      const grenze = (nummer: number) => Math.floor((nummer * batchIndices.length) / teilAnzahl);
      const teile = await Promise.all(rechner.slice(0, teilAnzahl).map((rechne, nummer) => rechne({
        params: model.params as Float32Array[], running: kopie(model.running),
        indices: batchIndices.slice(grenze(nummer), grenze(nummer + 1)), seed: (nextRandom() * 2 ** 32) >>> 0,
      })));
      model.grads.forEach((gradient) => gradient.fill(0));
      model.running.forEach(({ mean, variance }) => (mean.fill(0), variance.fill(0)));
      teile.forEach((teil, nummer) => {
        const anteil = (grenze(nummer + 1) - grenze(nummer)) / batchIndices.length;
        teil.grads.forEach((gradient, paramIndex) => {
          for (let index = 0; index < gradient.length; index++) model.grads[paramIndex][index] += anteil * gradient[index];
        });
        teil.running.forEach(({ mean, variance }, layerIndex) => {
          for (let channel = 0; channel < mean.length; channel++) {
            model.running[layerIndex].mean[channel] += anteil * mean[channel];
            model.running[layerIndex].variance[channel] += anteil * variance[channel];
          }
        });
        loss += teil.loss * anteil * batchIndices.length;
      });
      adam(model);
    }
    onEpoch(epoch, loss / order.length);
  }
  return model;
}

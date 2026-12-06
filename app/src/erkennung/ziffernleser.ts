// Ziffern im entzerrten Display mit einem Faltungsnetz lesen. Dieselbe Datei rechnet in der App und auf der
// Trainingsseite.
import { channelMax, resizeArea, type Rgb } from './image';
import { DIA, PUL, SYS, type Values } from './segments';

const CELLS = [...SYS, ...DIA, ...PUL];
export const BLANK = 10; // Klasse „leer“, 0–9 sind die Ziffern
const MARGIN = 12;
export const PATCH_W = 40, PATCH_H = 56; // mit Rand: das Training verschiebt den Ausschnitt darin
export const INPUT_W = 32, INPUT_H = 48;
export const PATCH = PATCH_W * PATCH_H, INPUT = INPUT_W * INPUT_H;

/** Ziffernfelder SYS H/Z/E, DIA H/Z/E, PUL Z/E im hellsten Farbkanal, je PATCH_H×PATCH_W Byte. */
export function cells(display: Rgb): Uint8Array {
  const gray = channelMax(display);
  const patches = new Uint8Array(CELLS.length * PATCH);
  CELLS.forEach(([leftEdge, rightEdge, top, , bottom, slant], i) => {
    // Hunderter haben keine linke Kante: Breite der Zehnerstelle
    const left = leftEdge ?? rightEdge - (CELLS[i + 1][1] - (CELLS[i + 1][0] as number));
    const patch = resizeArea(gray,
      Math.max(0, left + Math.min(slant, 0) - MARGIN), Math.max(0, top - MARGIN),
      Math.min(gray.w, rightEdge + Math.max(slant, 0) + MARGIN), Math.min(gray.h, bottom + MARGIN), PATCH_W, PATCH_H).data;
    for (let pixel = 0; pixel < PATCH; pixel++) patches[i * PATCH + pixel] = Math.round(patch[pixel]);
  });
  return patches;
}

/** Klasse je Feld in der Reihenfolge von cells(); null, wenn ein Wert nicht ins Layout passt. */
export function labels([sys, dia, puls]: [number, number, number]): number[] | null {
  if (puls >= 100 || sys >= 200 || dia >= 200) return null;
  const digits = (value: number, width: number) => [...String(value).padStart(width)].map((character) => (character === ' ' ? BLANK : Number(character)));
  return [...digits(sys, 3), ...digits(dia, 3), ...digits(puls, 2)];
}

/** Werte aus den Klassen der acht Felder; null je Wert, wenn „leer“ hinter einer Ziffer steht. */
export function decodeClasses(classes: number[]): Values {
  const value = (fieldClasses: number[]) =>
    (fieldClasses.slice(1).includes(BLANK) ? null : Number(fieldClasses.map((fieldClass) => fieldClass % BLANK).join('')) || null);
  return [value(classes.slice(0, 3)), value(classes.slice(3, 6)), value(classes.slice(6, 8))];
}

/** Gewichte wie PyTorch: Faltung [aus][ein][3][3], voll verbunden [aus][ein]. */
export type Layer = { weights: Float32Array; bias: Float32Array };
/** Das Training rechnet in Float32, die Gradientenprüfung in Float64. */
export type Floats = Float32Array | Float64Array;
/** Drei Faltungen 3×3 mit eingefalteter BatchNorm (1→16→32→64), dann 64·6·4→64→11. */
export type Netz = Layer[];

const SHAPES: [number, number][] = [[16, 9], [32, 16 * 9], [64, 32 * 9], [64, 64 * 6 * 4], [BLANK + 1, 64]];
const FLOATS = SHAPES.reduce((sum, [outputs, inputs]) => sum + outputs * inputs + outputs, 0);

// Float32Array schreibt in Plattform-Byteordnung; Handy, Mac und Browser sind little-endian.
// Mit jeder Änderung an SHAPES anheben: Netze im alten Format liest die App dann klassisch.
export const FORMAT = 1;

/** Formatversion (Uint32), dann je Schicht w und b als Float32 in der Reihenfolge von Netz. */
export function toBytes(netz: Netz): Uint8Array<ArrayBuffer> {
  const floats = new Float32Array(1 + FLOATS);
  new DataView(floats.buffer).setUint32(0, FORMAT, true);
  let offset = 1;
  for (const { weights, bias } of netz) {
    floats.set(weights, offset);
    floats.set(bias, (offset += weights.length));
    offset += bias.length;
  }
  return new Uint8Array(floats.buffer);
}

export function fromBytes(bytes: Uint8Array): Netz {
  if (bytes.byteLength !== 4 * (1 + FLOATS)) throw new Error(`weights: expected ${4 * (1 + FLOATS)} bytes, got ${bytes.byteLength}`);
  const version = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  if (version !== FORMAT) throw new Error(`weights: unsupported format ${version}`);
  const floats = new Float32Array(bytes.slice(4).buffer); // slice: Float32Array braucht 4-Byte-Ausrichtung
  let offset = 0;
  return SHAPES.map(([outputs, inputs]) => ({ weights: floats.subarray(offset, (offset += outputs * inputs)), bias: floats.subarray(offset, (offset += outputs)) }));
}

/** BatchNorm im Auswertemodus in die Faltung davor falten; das Training gibt so gefaltete Gewichte heraus. */
export function foldBatchNorm({ weights, bias }: Layer, gamma: Float32Array, beta: Float32Array, mean: Float32Array,
  variance: Float32Array, epsilon = 1e-5): Layer {
  const outChannels = bias.length, kernelSize = weights.length / outChannels;
  const foldedWeights = new Float32Array(weights.length), foldedBias = new Float32Array(outChannels);
  for (let channel = 0; channel < outChannels; channel++) {
    const scale = gamma[channel] / Math.sqrt(variance[channel] + epsilon);
    for (let j = 0; j < kernelSize; j++) foldedWeights[channel * kernelSize + j] = weights[channel * kernelSize + j] * scale;
    foldedBias[channel] = (bias[channel] - mean[channel]) * scale + beta[channel];
  }
  return { weights: foldedWeights, bias: foldedBias };
}

export function conv3x3(input: Floats, inChannels: number, height: number, width: number,
  { weights, bias }: { weights: Floats; bias: Floats }, output: Floats) {
  const planeSize = height * width, outChannels = bias.length;
  for (let outChannel = 0; outChannel < outChannels; outChannel++) {
    const outOffset = outChannel * planeSize;
    output.fill(bias[outChannel], outOffset, outOffset + planeSize);
    for (let inChannel = 0; inChannel < inChannels; inChannel++) {
      for (let kernelY = 0; kernelY < 3; kernelY++) {
        const yStart = kernelY === 0 ? 1 : 0, yEnd = kernelY === 2 ? height - 1 : height;
        for (let kernelX = 0; kernelX < 3; kernelX++) {
          const weight = weights[((outChannel * inChannels + inChannel) * 3 + kernelY) * 3 + kernelX];
          const xStart = kernelX === 0 ? 1 : 0, xEnd = kernelX === 2 ? width - 1 : width;
          const inputShift = inChannel * planeSize + (kernelY - 1) * width + kernelX - 1;
          for (let y = yStart; y < yEnd; y++) {
            const outRow = outOffset + y * width, inRow = inputShift + y * width;
            for (let x = xStart; x < xEnd; x++) output[outRow + x] += weight * input[inRow + x];
          }
        }
      }
    }
  }
}

/** MaxPool 2×2 und ReLU; vertauschbar, weil beide monoton sind. */
function poolRelu(input: Float32Array, channels: number, height: number, width: number, output: Float32Array) {
  for (let channel = 0, i = 0; channel < channels; channel++)
    for (let y = 0; y < height; y += 2)
      for (let x = 0; x < width; x += 2) {
        const topLeft = channel * height * width + y * width + x;
        output[i++] = Math.max(0, input[topLeft], input[topLeft + 1], input[topLeft + width], input[topLeft + width + 1]);
      }
}

function dense(input: Float32Array, { weights, bias }: Layer, output: Float32Array, relu: boolean) {
  const inputCount = input.length;
  for (let neuron = 0; neuron < bias.length; neuron++) {
    let sum = bias[neuron];
    for (let i = 0, weightRow = neuron * inputCount; i < inputCount; i++) sum += weights[weightRow + i] * input[i];
    output[neuron] = relu && sum < 0 ? 0 : sum;
  }
}

/** Ausschnitt INPUT_H×INPUT_W ab (offsetX, offsetY) aus einem Feld, auf Mittel 0 und Standardabweichung 1 normiert. */
export function crop(patch: Uint8Array | Float32Array, offsetX: number, offsetY: number, input: Floats) {
  let sum = 0;
  for (let y = 0; y < INPUT_H; y++) {
    const rowStart = (y + offsetY) * PATCH_W + offsetX;
    for (let i = 0; i < INPUT_W; i++) sum += input[y * INPUT_W + i] = patch[rowStart + i];
  }
  const mean = sum / INPUT;
  let squares = 0;
  for (let i = 0; i < INPUT; i++) squares += (input[i] - mean) ** 2;
  const standardDeviation = Math.sqrt(squares / (INPUT - 1)) + 1e-3; // wie torch.std: Stichprobe
  for (let i = 0; i < INPUT; i++) input[i] = (input[i] - mean) / standardDeviation;
}

/** Klasse (0–9 oder BLANK) und ihre Softmax-Wahrscheinlichkeit je Ziffernfeld aus cells(). */
export function classify(netz: Netz, patches: Uint8Array): { classes: number[]; confidence: number[] } {
  const input = new Float32Array(INPUT);
  const convolved1 = new Float32Array(16 * INPUT), pooled1 = new Float32Array(16 * 24 * 16);
  const convolved2 = new Float32Array(32 * 24 * 16), pooled2 = new Float32Array(32 * 12 * 8);
  const convolved3 = new Float32Array(64 * 12 * 8), pooled3 = new Float32Array(64 * 6 * 4);
  const hidden = new Float32Array(64), logits = new Float32Array(BLANK + 1);
  const offsetX = (PATCH_W - INPUT_W) >> 1, offsetY = (PATCH_H - INPUT_H) >> 1;
  const classes: number[] = [], confidence: number[] = [];
  for (let cell = 0; cell < patches.length / PATCH; cell++) {
    crop(patches.subarray(cell * PATCH, (cell + 1) * PATCH), offsetX, offsetY, input);
    conv3x3(input, 1, INPUT_H, INPUT_W, netz[0], convolved1);
    poolRelu(convolved1, 16, INPUT_H, INPUT_W, pooled1);
    conv3x3(pooled1, 16, 24, 16, netz[1], convolved2);
    poolRelu(convolved2, 32, 24, 16, pooled2);
    conv3x3(pooled2, 32, 12, 8, netz[2], convolved3);
    poolRelu(convolved3, 64, 12, 8, pooled3);
    dense(pooled3, netz[3], hidden, true);
    dense(hidden, netz[4], logits, false);

    let best = 0;
    for (let classIndex = 1; classIndex < logits.length; classIndex++) if (logits[classIndex] > logits[best]) best = classIndex;
    let expSum = 0;
    for (let classIndex = 0; classIndex < logits.length; classIndex++) expSum += Math.exp(logits[classIndex] - logits[best]);
    classes.push(best);
    confidence.push(1 / expSum);
  }
  return { classes, confidence };
}

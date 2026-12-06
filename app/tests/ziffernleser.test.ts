import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BLANK, PATCH_H, PATCH_W, cells, classify, decodeClasses, foldBatchNorm, fromBytes, labels, toBytes, type Netz,
} from '../src/erkennung/ziffernleser';
import { display } from './szene';

/** Gleiche Folge wie im Python-Skript, das die Erwartungswerte mit PyTorch gerechnet hat. */
function lcg(seed: number) {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

function testNetz(): { netz: Netz; patches: Uint8Array } {
  const nextRandom = lcg(12345);
  const fill = (length: number, generate: () => number) => Float32Array.from({ length }, generate);
  const netz: Netz = [];
  for (const [outChannels, inChannels] of [[16, 1], [32, 16], [64, 32]]) {
    const fanIn = inChannels * 9;
    const weights = fill(outChannels * fanIn, () => ((nextRandom() - 0.5) * 4) / Math.sqrt(fanIn));
    const bias = fill(outChannels, () => (nextRandom() - 0.5) * 0.2);
    const gamma = fill(outChannels, () => 0.5 + nextRandom()), beta = fill(outChannels, () => (nextRandom() - 0.5) * 0.2);
    const mean = fill(outChannels, () => (nextRandom() - 0.5) * 0.4), variance = fill(outChannels, () => 0.5 + nextRandom());
    netz.push(foldBatchNorm({ weights, bias }, gamma, beta, mean, variance));
  }
  for (const [outputs, inputs] of [[64, 1536], [11, 64]]) {
    netz.push({ weights: fill(outputs * inputs, () => ((nextRandom() - 0.5) * 4) / Math.sqrt(inputs)), bias: fill(outputs, () => (nextRandom() - 0.5) * 0.2) });
  }
  return { netz, patches: Uint8Array.from({ length: 8 * PATCH_H * PATCH_W }, () => Math.floor(nextRandom() * 256)) };
}

test('rechnet wie PyTorch mit denselben Gewichten (BatchNorm gefaltet, Auswertemodus)', () => {
  const { netz, patches } = testNetz();
  const { classes, confidence } = classify(netz, patches);
  assert.deepEqual(classes, [9, 9, 9, 9, 9, 9, 9, 9]);
  const expected = [0.522584, 0.644745, 0.68762, 0.407639, 0.526837, 0.584344, 0.434399, 0.473107];
  confidence.forEach((probability, i) => assert.ok(Math.abs(probability - expected[i]) < 1e-5, `Feld ${i}: ${probability} statt ${expected[i]}`));
});

test('Gewichte überstehen das Format unverändert, fremde Formate werden abgewiesen', () => {
  const { netz } = testNetz();
  const bytes = toBytes(netz);
  assert.equal(bytes.byteLength, 4 + 4 * 122379);
  const odd = new Uint8Array(bytes.byteLength + 1);
  odd.set(bytes, 1); // ungerader Offset: Float32Array darf nicht direkt darauf zeigen
  assert.deepEqual(fromBytes(odd.subarray(1)), netz);
  const wrong = bytes.slice();
  wrong[0] = 2;
  assert.throws(() => fromBytes(wrong), /format 2/);
  assert.throws(() => fromBytes(bytes.subarray(0, 100)), /expected/);
});

test('schneidet die acht Ziffernfelder aus dem Display', () => {
  const patches = cells(display([188, 88, 88]));
  assert.equal(patches.length, 8 * PATCH_H * PATCH_W);
  const dark = (cell: number) =>
    patches.subarray(cell * PATCH_H * PATCH_W, (cell + 1) * PATCH_H * PATCH_W).reduce((count, value) => count + (value < 100 ? 1 : 0), 0);
  // 8 hat sieben dunkle Segmente, 1 zwei, die leere Hunderterstelle bei DIA keins
  assert.ok(dark(1) > 2.5 * dark(0) && dark(0) > 0);
  assert.equal(dark(3), 0);
  assert.ok(dark(6) > 0 && dark(7) > 0);
});

test('Werte und Klassen je Feld', () => {
  assert.deepEqual(labels([128, 85, 7]), [1, 2, 8, BLANK, 8, 5, BLANK, 7]);
  assert.equal(labels([120, 80, 100]), null);
  assert.deepEqual(decodeClasses([1, 2, 8, BLANK, 8, 5, BLANK, 7]), [128, 85, 7]);
  assert.deepEqual(decodeClasses([1, BLANK, 8, 0, 8, 5, BLANK, BLANK]), [null, 85, null]);
});

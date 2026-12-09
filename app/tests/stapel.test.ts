import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { PATCH } from '../src/erkennung/ziffernleser';
import { CLASSES, createModel, gradients, random, teilschritt, train, type Model, type Rechner, type Running } from '../training/training';
import { GRUPPEN, stapelFolge, stapelVorbereiten } from '../trainingsseite/stapel';

const FELDER = 300;
const patchRandom = random(9);
const patches = Uint8Array.from({ length: FELDER * PATCH }, () => (patchRandom() * 256) | 0);
const targets = Uint8Array.from({ length: FELDER }, (_, index) => index % 11);
const kopie = (running: Running): Running => running.map(({ mean, variance }) => ({ mean: mean.slice(), variance: variance.slice() }));

test('stapelFolge: dieselben Stapel und Seeds wie train() mit 8 Rechnern', async () => {
  const auftraege: { indices: number[]; seed: number }[][] = [];
  const rechner: Rechner[] = Array.from({ length: GRUPPEN }, (_, index) => async (auftrag) => {
    if (index === 0) auftraege.push([]);
    auftraege.at(-1)!.push({ indices: [...auftrag.indices], seed: auftrag.seed });
    return { grads: auftrag.params.map((param) => new Float32Array(param.length)), running: auftrag.running, loss: 0 };
  });
  await train(patches, targets, 5, { epochs: 2, batch: 128, rechner });

  const nextRandom = random(5);
  createModel(nextRandom);
  const folge = [...stapelFolge(nextRandom, FELDER, 2, 128)];
  assert.deepEqual(folge.map(({ indices, seeds }) => ({ indices: [...indices], seeds })),
    auftraege.map((stapel) => ({ indices: stapel.flatMap((auftrag) => auftrag.indices), seeds: stapel.map((auftrag) => auftrag.seed) })));
  assert.deepEqual(folge.map(({ epoche, ende }) => [epoche, ende]), [[0, false], [0, false], [0, true], [1, false], [1, false], [1, true]]);
});

test('stapelVorbereiten: Störungen und Dropout-Maske einer Gruppe wie teilschritt(), ungleiche Gruppen', () => {
  const indices = Int32Array.from({ length: 101 }, (_, index) => (index * 37) % FELDER);
  const seeds = Array.from({ length: GRUPPEN }, (_, gruppe) => 1000 + gruppe);
  const stapel = stapelVorbereiten(patches, targets, indices, seeds);
  const model = createModel(random(3)), gruppe = 3, von = Math.floor((gruppe * 101) / GRUPPEN), bis = Math.floor(((gruppe + 1) * 101) / GRUPPEN);
  const params = model.params as Float32Array[];

  const soll = teilschritt(patches, targets, { params, running: kopie(model.running), indices: indices.slice(von, bis), seed: seeds[gruppe] });
  // Zufall, der genau die Maske des Stapels zieht: 0 fällt unter DROPOUT, 0,5 nicht.
  const maske = stapel.mask.subarray(von * (stapel.mask.length / 101), bis * (stapel.mask.length / 101));
  let draws = 0;
  const ist: Model = { FloatArray: Float32Array, params, grads: params.map((param) => new Float32Array(param.length)), firstMoments: [], secondMoments: [], running: kopie(model.running), step: 0 };
  const loss = gradients(ist, stapel.inputs.subarray(von * (stapel.inputs.length / 101), bis * (stapel.inputs.length / 101)),
    stapel.targets.subarray(von, bis), () => (maske[draws++] === 0 ? 0 : 0.5));

  assert.equal(draws, maske.length);
  assert.ok(Object.is(loss, soll.loss));
  assert.deepEqual(ist.grads, soll.grads);
});

test('dicht.wgsl: CLASSES wie training.ts; als Arraygröße kann gpu.ts sie nicht setzen', () => {
  const wgsl = readFileSync(new URL('../trainingsseite/dicht.wgsl', import.meta.url), 'utf8');
  assert.match(wgsl, new RegExp(`^const CLASSES = ${CLASSES}u;$`, 'm'));
});

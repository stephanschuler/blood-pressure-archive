// Stapel des GPU-Trainings (gpu.ts) in der Reihenfolge von train(): ohne WebGPU, damit in Node prüfbar.
import { INPUT, PATCH } from '../src/erkennung/ziffernleser';
import { DROPOUT, FLAT, augment, random, type Random } from '../training/training';

/** Gruppen je Stapel wie die Worker-Teile von train(). */
export const GRUPPEN = 8;

export type Stapel = { inputs: Float32Array; mask: Float32Array; targets: Uint32Array };

/**
 * Stapel wie train() mit GRUPPEN Rechnern: je Epoche mischen, je Stapel ein Seed je Gruppe. nextRandom: der Zufall
 * von train() nach createModel(). ende: letzter Stapel der Epoche.
 */
export function* stapelFolge(nextRandom: Random, felder: number, epochs: number, batch: number) {
  const order = Int32Array.from({ length: felder }, (_, index) => index);
  for (let epoche = 0; epoche < epochs; epoche++) {
    for (let i = order.length - 1; i > 0; i--) {
      const swapIndex = Math.floor(nextRandom() * (i + 1));
      [order[i], order[swapIndex]] = [order[swapIndex], order[i]];
    }
    for (let i = 0; i < order.length; i += batch) {
      const indices = order.slice(i, i + batch);
      const seeds = Array.from({ length: Math.min(GRUPPEN, indices.length) }, () => (nextRandom() * 2 ** 32) >>> 0);
      yield { epoche, indices, seeds, ende: i + batch >= order.length };
    }
  }
}

/** Störungen und Dropout-Masken je Gruppe aus ihrem Seed, in der Reihenfolge von teilschritt(). */
export function stapelVorbereiten(patches: Uint8Array, targets: Uint8Array, indices: ArrayLike<number>, seeds: number[]): Stapel {
  const felder = indices.length, gruppen = seeds.length, inputs = new Float32Array(felder * INPUT), mask = new Float32Array(felder * FLAT);
  for (let gruppe = 0; gruppe < gruppen; gruppe++) {
    const von = Math.floor((gruppe * felder) / gruppen), bis = Math.floor(((gruppe + 1) * felder) / gruppen), nextRandom = random(seeds[gruppe]);
    for (let feld = von; feld < bis; feld++) {
      augment(patches.subarray(indices[feld] * PATCH, (indices[feld] + 1) * PATCH), nextRandom, inputs.subarray(feld * INPUT, (feld + 1) * INPUT));
    }
    for (let i = von * FLAT; i < bis * FLAT; i++) mask[i] = nextRandom() < DROPOUT ? 0 : 1 / (1 - DROPOUT);
  }
  return { inputs, mask, targets: Uint32Array.from(indices, (index) => targets[index]) };
}

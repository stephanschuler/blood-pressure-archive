import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createModel, gradients, random } from '../training/training';
import { INPUT } from '../src/erkennung/ziffernleser';

test('Gradienten stimmen mit dem Differenzenquotienten überein', () => {
  const nextRandom = random(1), model = createModel(nextRandom, Float64Array), sampleCount = 3;
  const inputs = Float64Array.from({ length: sampleCount * INPUT }, () => nextRandom() * 4 - 2), targets = [3, 10, 7];
  const loss = () => gradients(model, inputs, targets, random(7)); // gleicher Seed: gleiche Dropout-Maske
  loss();
  const analytic = model.grads.map((gradient) => gradient.slice());
  const delta = 1e-5;
  model.params.forEach((param, paramIndex) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const i = Math.floor(nextRandom() * param.length), original = param[i];
      param[i] = original + delta;
      const up = loss();
      param[i] = original - delta;
      const down = loss();
      param[i] = original;
      const numeric = (up - down) / (2 * delta), analyticValue = analytic[paramIndex][i];
      assert.ok(Math.abs(analyticValue - numeric) <= 1e-6 + 1e-4 * Math.max(Math.abs(analyticValue), Math.abs(numeric)),
        `Parameter ${paramIndex}[${i}]: ${analyticValue} statt ${numeric}`);
    }
  });
});

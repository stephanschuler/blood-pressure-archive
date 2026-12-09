// Ein Adam-Schritt wie adam() in training.ts über alle Gewichte in einem Puffer; stepSize und secondCorrection rechnet die CPU je Schritt.
struct Schritt { stepSize: f32, secondCorrection: f32 }

@group(0) @binding(0) var<storage, read_write> params: array<f32>;
@group(0) @binding(1) var<storage, read> gradients: array<f32>;
@group(0) @binding(2) var<storage, read_write> firstMoments: array<f32>;
@group(0) @binding(3) var<storage, read_write> secondMoments: array<f32>;
@group(0) @binding(4) var<uniform> schritt: Schritt;

// ADAM aus training.ts, gesetzt von gpu.ts. 1 − BETA kommt fertig aus JS: In f32 gerechnet wiche 1 − 0,999 um 1,3e-5 ab.
override BETA1: f32;
override BETA2: f32;
override ONE_MINUS_BETA1: f32;
override ONE_MINUS_BETA2: f32;
override EPSILON: f32;

@compute @workgroup_size(256)
fn adam(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= arrayLength(&params)) { return; }
  let gradient = gradients[index];
  let firstMoment = BETA1 * firstMoments[index] + ONE_MINUS_BETA1 * gradient;
  let secondMoment = BETA2 * secondMoments[index] + ONE_MINUS_BETA2 * gradient * gradient;
  firstMoments[index] = firstMoment;
  secondMoments[index] = secondMoment;
  params[index] -= schritt.stepSize * (firstMoment / (sqrt(secondMoment) / schritt.secondCorrection + EPSILON));
}

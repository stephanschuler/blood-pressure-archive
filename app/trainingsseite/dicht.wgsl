// fc1 mit Dropout und ReLU, fc2, Softmax-Kreuzentropie, vorwärts und rückwärts wie gradients() in training.ts.
// logitsGradient teilt durch FELDER statt durch die Gruppengröße: alles danach ist linear in logitsGradient, die Summe über den Stapel
// ist damit schon das Mittel der Gruppen nach Anteil wie in train().
// Aus training.ts (gpu.ts setzt sie); CLASSES gibt eine Arraygröße vor und muss daher const sein,
// tests/stapel.test.ts gleicht sie ab.
override FELDER: u32;
override FLAT: u32;
override HIDDEN: u32;
const CLASSES = 11u;

@group(0) @binding(0) var<storage, read> flat: array<f32>;
@group(0) @binding(1) var<storage, read> mask: array<f32>;
@group(0) @binding(2) var<storage, read> fc1Weights: array<f32>;
@group(0) @binding(3) var<storage, read> fc1Bias: array<f32>;
@group(0) @binding(4) var<storage, read_write> hidden: array<f32>;
@group(0) @binding(5) var<storage, read> fc2Weights: array<f32>;
@group(0) @binding(6) var<storage, read> fc2Bias: array<f32>;
@group(0) @binding(7) var<storage, read> targets: array<u32>;
@group(0) @binding(8) var<storage, read_write> loss: array<f32>; // je Feld
@group(0) @binding(9) var<storage, read_write> logitsGradient: array<f32>;
@group(0) @binding(10) var<storage, read_write> weightsGradient: array<f32>;
@group(0) @binding(11) var<storage, read_write> biasGradient: array<f32>;
@group(0) @binding(12) var<storage, read_write> hiddenGradient: array<f32>;
@group(0) @binding(13) var<storage, read_write> flatGradient: array<f32>;

@compute @workgroup_size(256)
fn fc1(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= FELDER * HIDDEN) { return; }
  let feld = index / HIDDEN;
  let neuron = index % HIDDEN;
  var sum = fc1Bias[neuron];
  for (var feature = 0u; feature < FLAT; feature++) {
    sum += fc1Weights[neuron * FLAT + feature] * (flat[feld * FLAT + feature] * mask[feld * FLAT + feature]);
  }
  hidden[index] = max(sum, 0.0);
}

@compute @workgroup_size(64)
fn fc2(@builtin(global_invocation_id) id: vec3u) {
  let feld = id.x;
  if (feld >= FELDER) { return; }
  var logits: array<f32, CLASSES>;
  var maximum = -3.0e38;
  for (var classIndex = 0u; classIndex < CLASSES; classIndex++) {
    var sum = fc2Bias[classIndex];
    for (var neuron = 0u; neuron < HIDDEN; neuron++) { sum += fc2Weights[classIndex * HIDDEN + neuron] * hidden[feld * HIDDEN + neuron]; }
    logits[classIndex] = sum;
    maximum = max(maximum, sum);
  }
  var normalizer = 0.0;
  for (var classIndex = 0u; classIndex < CLASSES; classIndex++) { normalizer += exp(logits[classIndex] - maximum); }
  let ziel = targets[feld];
  loss[feld] = log(normalizer) + maximum - logits[ziel];
  for (var classIndex = 0u; classIndex < CLASSES; classIndex++) {
    logitsGradient[feld * CLASSES + classIndex] =
      (exp(logits[classIndex] - maximum) / normalizer - select(0.0, 1.0, classIndex == ziel)) / f32(FELDER);
  }
}

// Je Thread ein Gewicht von fc2, der letzte je Zeile ist der Bias.
@compute @workgroup_size(64)
fn fc2Rueck(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= CLASSES * (HIDDEN + 1u)) { return; }
  let classIndex = index / (HIDDEN + 1u);
  let neuron = index % (HIDDEN + 1u);
  var sum = 0.0;
  if (neuron == HIDDEN) {
    for (var feld = 0u; feld < FELDER; feld++) { sum += logitsGradient[feld * CLASSES + classIndex]; }
    biasGradient[classIndex] = sum;
  } else {
    for (var feld = 0u; feld < FELDER; feld++) { sum += logitsGradient[feld * CLASSES + classIndex] * hidden[feld * HIDDEN + neuron]; }
    weightsGradient[classIndex * HIDDEN + neuron] = sum;
  }
}

@compute @workgroup_size(256)
fn fc2RueckSource(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= FELDER * HIDDEN) { return; }
  let feld = index / HIDDEN;
  let neuron = index % HIDDEN;
  var sum = 0.0;
  for (var classIndex = 0u; classIndex < CLASSES; classIndex++) {
    sum += logitsGradient[feld * CLASSES + classIndex] * fc2Weights[classIndex * HIDDEN + neuron];
  }
  hiddenGradient[index] = select(0.0, sum, hidden[index] > 0.0);
}

// Je Thread ein Gewicht von fc1, der letzte je Zeile ist der Bias.
@compute @workgroup_size(256)
fn fc1Rueck(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= HIDDEN * (FLAT + 1u)) { return; }
  let neuron = index / (FLAT + 1u);
  let feature = index % (FLAT + 1u);
  var sum = 0.0;
  if (feature == FLAT) {
    for (var feld = 0u; feld < FELDER; feld++) { sum += hiddenGradient[feld * HIDDEN + neuron]; }
    biasGradient[neuron] = sum;
  } else {
    for (var feld = 0u; feld < FELDER; feld++) {
      sum += hiddenGradient[feld * HIDDEN + neuron] * (flat[feld * FLAT + feature] * mask[feld * FLAT + feature]);
    }
    weightsGradient[neuron * FLAT + feature] = sum;
  }
}

@compute @workgroup_size(256)
fn fc1RueckSource(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= FELDER * FLAT) { return; }
  let feld = index / FLAT;
  let feature = index % FLAT;
  var sum = 0.0;
  for (var neuron = 0u; neuron < HIDDEN; neuron++) { sum += hiddenGradient[feld * HIDDEN + neuron] * fc1Weights[neuron * FLAT + feature]; }
  flatGradient[index] = sum * mask[index];
}

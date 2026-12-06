// BatchNorm im Trainingsmodus je Gruppe, ReLU und MaxPool 2×2, vorwärts und rückwärts wie batchNorm, poolRelu und
// batchNormBack in training.ts. Gruppe umfasst die Felder [gruppe·FELDER/GRUPPEN, (gruppe+1)·FELDER/GRUPPEN) wie grenze() in train().
// Layout [Feld][Kanal][y][x].
override FELDER: u32;
override GRUPPEN: u32;
override CHANNELS: u32;
override HEIGHT: u32;
override WIDTH: u32;
// Aus training.ts und stapel.ts (GRUPPEN), gesetzt von gpu.ts.
override EPSILON: f32;
override MOMENTUM: f32;
override MAX_GRUPPEN: u32;

const THREADS = 256u;

// gruppenWerte: je Wert ein Block aus MAX_GRUPPEN·CHANNELS, darin [Gruppe][Kanal]
const MEAN = 0u;
const INVERSE_DEVIATION = 1u;
const RUNNING_MEAN = 2u;
const RUNNING_VARIANCE = 3u;
const GRADIENT_SUM = 4u;
const GRADIENT_NORMALIZED_SUM = 5u;

@group(0) @binding(0) var<storage, read_write> convolution: array<f32>; // Faltung vorwärts, nach anwenden x̂
@group(0) @binding(1) var<storage, read_write> gruppenWerte: array<f32>;
@group(0) @binding(2) var<storage, read_write> runningMean: array<f32>;
@group(0) @binding(3) var<storage, read_write> runningVariance: array<f32>;
@group(0) @binding(4) var<storage, read> gamma: array<f32>;
@group(0) @binding(5) var<storage, read> beta: array<f32>;
@group(0) @binding(6) var<storage, read_write> pooled: array<f32>;
@group(0) @binding(7) var<storage, read_write> maxIndex: array<i32>; // Index des Maximums in convolution, -1 wenn die ReLU abschneidet
@group(0) @binding(8) var<storage, read> pooledGradient: array<f32>;
@group(0) @binding(9) var<storage, read_write> convolutionGradient: array<f32>;
@group(0) @binding(10) var<storage, read_write> gammaGradient: array<f32>;
@group(0) @binding(11) var<storage, read_write> betaGradient: array<f32>;

var<workgroup> teil: array<f32, THREADS>;

fn wertIndex(wert: u32, gruppe: u32, channel: u32) -> u32 { return (wert * MAX_GRUPPEN + gruppe) * CHANNELS + channel; }
fn von(gruppe: u32) -> u32 { return gruppe * FELDER / GRUPPEN; }
fn gruppeVon(feld: u32) -> u32 { return ((feld + 1u) * GRUPPEN - 1u) / FELDER; }
fn anzahl(gruppe: u32) -> u32 { return (von(gruppe + 1u) - von(gruppe)) * HEIGHT * WIDTH; }
fn element(gruppe: u32, channel: u32, elementIndex: u32) -> u32 {
  return ((von(gruppe) + elementIndex / (HEIGHT * WIDTH)) * CHANNELS + channel) * HEIGHT * WIDTH + elementIndex % (HEIGHT * WIDTH);
}

fn summe(thread: u32, wert: f32) -> f32 {
  teil[thread] = wert;
  for (var weite = THREADS / 2u; weite > 0u; weite /= 2u) {
    workgroupBarrier();
    if (thread < weite) { teil[thread] += teil[thread + weite]; }
  }
  workgroupBarrier();
  let total = teil[0];
  workgroupBarrier();
  return total;
}

// Gradient am Element index vor dem Pool: nur das Maximum seines Fensters bekommt pooledGradient.
fn gradientVon(index: u32) -> f32 {
  let x = index % WIDTH;
  let y = (index / WIDTH) % HEIGHT;
  let poolWindow = ((index / (HEIGHT * WIDTH)) * (HEIGHT / 2u) + y / 2u) * (WIDTH / 2u) + x / 2u;
  return select(0.0, pooledGradient[poolWindow], maxIndex[poolWindow] == i32(index));
}

// Je Workgroup ein Paar (Gruppe, Kanal), zweistufig wie batchNorm(): erst Mittel, dann Varianz.
@compute @workgroup_size(THREADS)
fn stats(@builtin(workgroup_id) workgroupId: vec3u, @builtin(local_invocation_index) thread: u32) {
  let gruppe = workgroupId.x / CHANNELS;
  let channel = workgroupId.x % CHANNELS;
  let count = anzahl(gruppe);
  var sum = 0.0;
  for (var elementIndex = thread; elementIndex < count; elementIndex += THREADS) { sum += convolution[element(gruppe, channel, elementIndex)]; }
  let mean = summe(thread, sum) / f32(count);
  sum = 0.0;
  for (var elementIndex = thread; elementIndex < count; elementIndex += THREADS) {
    let deviation = convolution[element(gruppe, channel, elementIndex)] - mean;
    sum += deviation * deviation;
  }
  let variance = summe(thread, sum) / f32(count);
  if (thread == 0u) {
    gruppenWerte[wertIndex(MEAN, gruppe, channel)] = mean;
    gruppenWerte[wertIndex(INVERSE_DEVIATION, gruppe, channel)] = 1.0 / sqrt(variance + EPSILON);
    gruppenWerte[wertIndex(RUNNING_MEAN, gruppe, channel)] = runningMean[channel] + MOMENTUM * (mean - runningMean[channel]);
    gruppenWerte[wertIndex(RUNNING_VARIANCE, gruppe, channel)] =
      runningVariance[channel] + MOMENTUM * (variance * f32(count) / f32(count - 1u) - runningVariance[channel]);
  }
}

// Laufende Werte nach Anteil gemittelt wie train().
@compute @workgroup_size(64)
fn mitteln(@builtin(global_invocation_id) id: vec3u) {
  let channel = id.x;
  if (channel >= CHANNELS) { return; }
  var mean = 0.0;
  var variance = 0.0;
  for (var gruppe = 0u; gruppe < GRUPPEN; gruppe++) {
    let anteil = f32(von(gruppe + 1u) - von(gruppe)) / f32(FELDER);
    mean += anteil * gruppenWerte[wertIndex(RUNNING_MEAN, gruppe, channel)];
    variance += anteil * gruppenWerte[wertIndex(RUNNING_VARIANCE, gruppe, channel)];
  }
  runningMean[channel] = mean;
  runningVariance[channel] = variance;
}

// Je Thread ein Pool-Fenster: convolution wird x̂, Maximum von gamma·x̂ + beta mit ReLU.
@compute @workgroup_size(THREADS)
fn anwenden(@builtin(global_invocation_id) id: vec3u) {
  let poolWindow = id.x;
  let pooledHeight = HEIGHT / 2u;
  let pooledWidth = WIDTH / 2u;
  if (poolWindow >= FELDER * CHANNELS * pooledHeight * pooledWidth) { return; }
  let ebene = poolWindow / (pooledHeight * pooledWidth);
  let channel = ebene % CHANNELS;
  let gruppe = gruppeVon(ebene / CHANNELS);
  let mean = gruppenWerte[wertIndex(MEAN, gruppe, channel)];
  let inverseDeviation = gruppenWerte[wertIndex(INVERSE_DEVIATION, gruppe, channel)];
  let windowStart = ebene * HEIGHT * WIDTH + (poolWindow / pooledWidth % pooledHeight) * 2u * WIDTH + (poolWindow % pooledWidth) * 2u;
  var best = windowStart;
  var groesste = 0.0;
  // Reihenfolge wie poolRelu(): bei Gleichstand gewinnt das erste
  for (var j = 0u; j < 4u; j++) {
    let index = windowStart + (j & 1u) + (j >> 1u) * WIDTH;
    let normalized = (convolution[index] - mean) * inverseDeviation;
    convolution[index] = normalized;
    let scaled = gamma[channel] * normalized + beta[channel];
    if (j == 0u || scaled > groesste) {
      best = index;
      groesste = scaled;
    }
  }
  pooled[poolWindow] = max(groesste, 0.0);
  maxIndex[poolWindow] = select(-1, i32(best), groesste > 0.0);
}

@compute @workgroup_size(THREADS)
fn rueckStats(@builtin(workgroup_id) workgroupId: vec3u, @builtin(local_invocation_index) thread: u32) {
  let gruppe = workgroupId.x / CHANNELS;
  let channel = workgroupId.x % CHANNELS;
  let count = anzahl(gruppe);
  var gradientSum = 0.0;
  var gradientNormalizedSum = 0.0;
  for (var elementIndex = thread; elementIndex < count; elementIndex += THREADS) {
    let index = element(gruppe, channel, elementIndex);
    let gradient = gradientVon(index);
    gradientSum += gradient;
    gradientNormalizedSum += gradient * convolution[index];
  }
  gradientSum = summe(thread, gradientSum);
  gradientNormalizedSum = summe(thread, gradientNormalizedSum);
  if (thread == 0u) {
    gruppenWerte[wertIndex(GRADIENT_SUM, gruppe, channel)] = gradientSum;
    gruppenWerte[wertIndex(GRADIENT_NORMALIZED_SUM, gruppe, channel)] = gradientNormalizedSum;
  }
}

@compute @workgroup_size(64)
fn rueckParam(@builtin(global_invocation_id) id: vec3u) {
  let channel = id.x;
  if (channel >= CHANNELS) { return; }
  var gammaSum = 0.0;
  var betaSum = 0.0;
  for (var gruppe = 0u; gruppe < GRUPPEN; gruppe++) {
    gammaSum += gruppenWerte[wertIndex(GRADIENT_NORMALIZED_SUM, gruppe, channel)];
    betaSum += gruppenWerte[wertIndex(GRADIENT_SUM, gruppe, channel)];
  }
  gammaGradient[channel] = gammaSum;
  betaGradient[channel] = betaSum;
}

@compute @workgroup_size(THREADS)
fn rueckAnwenden(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= FELDER * CHANNELS * HEIGHT * WIDTH) { return; }
  let ebene = index / (HEIGHT * WIDTH);
  let channel = ebene % CHANNELS;
  let gruppe = gruppeVon(ebene / CHANNELS);
  let count = f32(anzahl(gruppe));
  let factor = gamma[channel] * gruppenWerte[wertIndex(INVERSE_DEVIATION, gruppe, channel)] / count;
  convolutionGradient[index] = factor * (count * gradientVon(index) - gruppenWerte[wertIndex(GRADIENT_SUM, gruppe, channel)]
    - convolution[index] * gruppenWerte[wertIndex(GRADIENT_NORMALIZED_SUM, gruppe, channel)]);
}

// Faltung 3×3 mit Nullrand wie conv3x3/conv3x3Back: Layout [Feld][Kanal][y][x], Gewichte [aus][ein][3][3].
override FELDER: u32;
override IN_CHANNELS: u32;
override OUT_CHANNELS: u32;
override HEIGHT: u32;
override WIDTH: u32;

@group(0) @binding(0) var<storage, read> source: array<f32>;
@group(0) @binding(1) var<storage, read> weights: array<f32>;
@group(0) @binding(2) var<storage, read> bias: array<f32>;
@group(0) @binding(3) var<storage, read> outputGradient: array<f32>;
@group(0) @binding(4) var<storage, read_write> destination: array<f32>;
@group(0) @binding(5) var<storage, read_write> weightsGradient: array<f32>;
@group(0) @binding(6) var<storage, read_write> biasGradient: array<f32>;
@group(0) @binding(7) var<storage, read_write> sourceGradient: array<f32>;

// Je Thread ein Ausgabewert.
@compute @workgroup_size(256)
fn forward(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= FELDER * OUT_CHANNELS * HEIGHT * WIDTH) { return; }
  let x = i32(index % WIDTH);
  let y = i32((index / WIDTH) % HEIGHT);
  let outChannel = (index / (WIDTH * HEIGHT)) % OUT_CHANNELS;
  let feld = index / (WIDTH * HEIGHT * OUT_CHANNELS);
  var sum = bias[outChannel];
  for (var inChannel = 0u; inChannel < IN_CHANNELS; inChannel++) {
    let sourceOffset = (feld * IN_CHANNELS + inChannel) * HEIGHT * WIDTH;
    let weightsOffset = (outChannel * IN_CHANNELS + inChannel) * 9u;
    for (var kernelY = 0; kernelY < 3; kernelY++) {
      let sourceY = y + kernelY - 1;
      if (sourceY < 0 || sourceY >= i32(HEIGHT)) { continue; }
      for (var kernelX = 0; kernelX < 3; kernelX++) {
        let sourceX = x + kernelX - 1;
        if (sourceX < 0 || sourceX >= i32(WIDTH)) { continue; }
        sum += weights[weightsOffset + u32(kernelY * 3 + kernelX)] * source[sourceOffset + u32(sourceY) * WIDTH + u32(sourceX)];
      }
    }
  }
  destination[index] = sum;
}

// Je Thread ein Wert von sourceGradient: alle Ausgaben, in die er eingeht.
@compute @workgroup_size(256)
fn backSource(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x;
  if (index >= FELDER * IN_CHANNELS * HEIGHT * WIDTH) { return; }
  let x = i32(index % WIDTH);
  let y = i32((index / WIDTH) % HEIGHT);
  let inChannel = (index / (WIDTH * HEIGHT)) % IN_CHANNELS;
  let feld = index / (WIDTH * HEIGHT * IN_CHANNELS);
  var sum = 0.0;
  for (var outChannel = 0u; outChannel < OUT_CHANNELS; outChannel++) {
    let outputOffset = (feld * OUT_CHANNELS + outChannel) * HEIGHT * WIDTH;
    let weightsOffset = (outChannel * IN_CHANNELS + inChannel) * 9u;
    for (var kernelY = 0; kernelY < 3; kernelY++) {
      let outputY = y - kernelY + 1;
      if (outputY < 0 || outputY >= i32(HEIGHT)) { continue; }
      for (var kernelX = 0; kernelX < 3; kernelX++) {
        let outputX = x - kernelX + 1;
        if (outputX < 0 || outputX >= i32(WIDTH)) { continue; }
        sum += weights[weightsOffset + u32(kernelY * 3 + kernelX)] * outputGradient[outputOffset + u32(outputY) * WIDTH + u32(outputX)];
      }
    }
  }
  sourceGradient[index] = sum;
}

const THREADS = 256u;
var<workgroup> teil: array<f32, 2560>; // THREADS × (9 Gewichte + Bias)

// Je Workgroup ein Paar (outChannel, inChannel): 9 Gewichte über alle Felder und Pixel aufsummiert, bei inChannel = 0 auch der Bias.
@compute @workgroup_size(256)
fn backWeights(@builtin(workgroup_id) workgroupId: vec3u, @builtin(local_invocation_index) thread: u32) {
  let outChannel = workgroupId.x / IN_CHANNELS;
  let inChannel = workgroupId.x % IN_CHANNELS;
  var sums: array<f32, 10>;
  for (var pixel = thread; pixel < FELDER * HEIGHT * WIDTH; pixel += THREADS) {
    let feld = pixel / (HEIGHT * WIDTH);
    let planePixel = pixel % (HEIGHT * WIDTH);
    let x = i32(planePixel % WIDTH);
    let y = i32(planePixel / WIDTH);
    let gradient = outputGradient[(feld * OUT_CHANNELS + outChannel) * HEIGHT * WIDTH + planePixel];
    let sourceOffset = (feld * IN_CHANNELS + inChannel) * HEIGHT * WIDTH;
    sums[9] += gradient;
    for (var kernelY = 0; kernelY < 3; kernelY++) {
      let sourceY = y + kernelY - 1;
      if (sourceY < 0 || sourceY >= i32(HEIGHT)) { continue; }
      for (var kernelX = 0; kernelX < 3; kernelX++) {
        let sourceX = x + kernelX - 1;
        if (sourceX < 0 || sourceX >= i32(WIDTH)) { continue; }
        sums[kernelY * 3 + kernelX] += gradient * source[sourceOffset + u32(sourceY) * WIDTH + u32(sourceX)];
      }
    }
  }
  for (var i = 0u; i < 10u; i++) { teil[i * THREADS + thread] = sums[i]; }
  for (var weite = THREADS / 2u; weite > 0u; weite /= 2u) {
    workgroupBarrier();
    if (thread < weite) {
      for (var i = 0u; i < 10u; i++) { teil[i * THREADS + thread] += teil[i * THREADS + thread + weite]; }
    }
  }
  workgroupBarrier();
  if (thread < 9u) { weightsGradient[(outChannel * IN_CHANNELS + inChannel) * 9u + thread] = teil[thread * THREADS]; }
  if (thread == 9u && inChannel == 0u) { biasGradient[outChannel] = teil[9u * THREADS]; }
}

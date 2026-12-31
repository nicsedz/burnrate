/**
 * recognizer-worker.js — runs MobileCLIP to tell officers from other people.
 *
 * One look can take a second or more on a phone, so this has its own thread: the boxes
 * keep following people while it works.
 *
 * Receives: { input: Float32Array, id, session }
 * Sends:    { type: 'loading', fraction } | { type: 'ready' } | { type: 'failed' }
 *           { type: 'recognized', personType, id, session }
 */

const RUNTIME_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
const MODEL_URL   = 'model/mobileclip/vision_model_fp16.onnx';
const HEAD_URL    = 'model/officer-head.json';
const MODEL_BYTES = 22_876_479;
const CACHE_NAME  = 'mobileclip-s0-fp16-v1';

importScripts(`${RUNTIME_URL}ort.wasm.min.js`, 'recognize.js?v=1');
ort.env.wasm.wasmPaths  = RUNTIME_URL;
ort.env.wasm.numThreads = 1; // more threads need special server headers

let recognizer = null;
let head       = null;

async function fetchOk(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response;
}

async function downloadModel() {
  const { body } = await fetchOk(MODEL_URL);
  const reader = body.getReader();
  const model = new Uint8Array(MODEL_BYTES);
  let loaded = 0, reported = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    model.set(value, loaded);
    loaded += value.length;
    const percent = Math.floor(loaded / MODEL_BYTES * 100);
    if (percent > reported) self.postMessage({ type: 'loading', fraction: percent / 100 });
    reported = percent;
  }
  if (loaded !== MODEL_BYTES) throw new Error(`Model download stopped at ${loaded} bytes`);
  return model;
}

/** Browsers may not keep a file this big by themselves, so store it for the next visit. */
async function openModelCache() {
  try {
    return await caches.open(CACHE_NAME);
  } catch (err) {
    console.warn('Model storage unavailable:', err);
    return null;
  }
}

async function getModel() {
  const cache = await openModelCache();
  const saved = await cache?.match(MODEL_URL);
  if (saved) return new Uint8Array(await saved.arrayBuffer());

  const model = await downloadModel().catch(err => {
    console.warn('Recognizer download failed, retrying:', err);
    return downloadModel();
  });
  await cache?.put(MODEL_URL, new Response(model))
    .catch(err => console.warn('Could not store the model:', err));
  return model;
}

async function recognize(input) {
  const tensor = new ort.Tensor('float32', input, [1, 3, RECOGNIZER_SIZE, RECOGNIZER_SIZE]);
  const { image_embeds: embedding } = await recognizer.run({ pixel_values: tensor });
  return toPersonType(officerScore(Array.from(embedding.data), head));
}

async function loadRecognizer() {
  try {
    const [model, headResponse] = await Promise.all([getModel(), fetchOk(HEAD_URL)]);
    head = await headResponse.json();
    recognizer = await ort.InferenceSession.create(model);
    await recognize(new Float32Array(3 * RECOGNIZER_SIZE ** 2)); // the first run is slower
    self.postMessage({ type: 'ready' });
  } catch (err) {
    console.error('Recognizer load failed:', err);
    self.postMessage({ type: 'failed' });
  }
}

self.onmessage = async ({ data: { input, id, session } }) => {
  let personType = 'unknown';
  try {
    personType = await recognize(input);
  } catch (err) {
    console.error('Recognition failed:', err);
  }
  self.postMessage({ type: 'recognized', personType, id, session });
};

loadRecognizer();

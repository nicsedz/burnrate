/**
 * detector-worker.js — runs the AI model, color checks and tracker off the main thread.
 *
 * The model's first run sets up its GPU programs synchronously, which can take many
 * seconds on a busy GPU. On the main thread that freezes the tab until Chrome kills it.
 *
 * Receives: { type: 'frame', bitmap, now, session } | { type: 'reset', session }
 * Sends:    { type: 'progress', fraction } | { type: 'ready' } | { type: 'load-failed', message }
 *           { type: 'tracked', tracker, session } | { type: 'frame-failed', message }
 */

importScripts(
  'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.17.0/dist/tf.min.js',
  'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js',
  'classify.js?v=2',
  'tracker.js?v=2'
);

const MODEL_URL       = 'model/model.json'; // half-size copy, see model/README.md
const MAX_DETECTIONS  = 20;
const WEAK_SCORE      = 0.3; // enough to keep following someone already tracked
const STRONG_SCORE    = { person: 0.5, vehicle: 0.65 }; // needed to start tracking
const WARMUP_SIZE     = 300;

const GROUP_BY_CLASS = {
  person: 'person',
  car: 'vehicle', truck: 'vehicle', bus: 'vehicle', motorcycle: 'vehicle',
};

let model   = null;
let tracker = createTrackerState();
let session = 0;

const frameCanvas  = new OffscreenCanvas(WARMUP_SIZE, WARMUP_SIZE);
const frameCtx     = frameCanvas.getContext('2d', { willReadFrequently: true });
const sampleCanvas = new OffscreenCanvas(SAMPLE_SIZE, SAMPLE_SIZE);
const sampleCtx    = sampleCanvas.getContext('2d', { willReadFrequently: true });

function captureFrame(bitmap) {
  if (frameCanvas.width !== bitmap.width || frameCanvas.height !== bitmap.height) {
    frameCanvas.width  = bitmap.width;
    frameCanvas.height = bitmap.height;
  }
  frameCtx.drawImage(bitmap, 0, 0);
  bitmap.close();
}

function sampleFrame(x, y, w, h) {
  // Clear first: a region partly outside the frame would otherwise keep old pixels.
  sampleCtx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  sampleCtx.drawImage(frameCanvas, x, y, w, h, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  return sampleCtx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
}

function classifyDetection({ group, bbox }) {
  try {
    return group === 'person' ? classifyPerson(bbox, sampleFrame) : classifyVehicle(bbox, sampleFrame);
  } catch (err) {
    console.error('Color sampling failed:', err);
    return 'unknown';
  }
}

function toDetection(prediction) {
  const group = GROUP_BY_CLASS[prediction.class];
  return { group, bbox: prediction.bbox, isStrong: prediction.score >= STRONG_SCORE[group] };
}

async function trackFrame({ bitmap, now }) {
  captureFrame(bitmap);
  const predictions = await model.detect(frameCanvas, MAX_DETECTIONS, WEAK_SCORE);
  const detections = predictions
    .filter(prediction => prediction.class in GROUP_BY_CLASS)
    .map(toDetection);
  tracker = updateTracks(tracker, detections, now, classifyDetection);
  self.postMessage({ type: 'tracked', tracker, session });
}

function downloadModel() {
  // TensorFlow reports the download as the first half of its progress.
  const onProgress = loaded =>
    self.postMessage({ type: 'progress', fraction: Math.min(1, loaded * 2) });
  return cocoSsd.load({ modelUrl: tf.io.http(MODEL_URL, { onProgress }) });
}

async function loadModel() {
  try {
    model = await downloadModel().catch(err => {
      console.warn('Model load failed, retrying:', err);
      return downloadModel();
    });
    await model.detect(frameCanvas); // warm up now, while the user is on the splash screen
    self.postMessage({ type: 'ready' });
  } catch (err) {
    console.error('Model load failed:', err);
    self.postMessage({ type: 'load-failed', message: err.message });
  }
}

self.onmessage = async ({ data }) => {
  if (data.type === 'reset') {
    tracker = createTrackerState();
    session = data.session;
    return;
  }
  try {
    await trackFrame(data);
  } catch (err) {
    console.error('Detection failed:', err);
    self.postMessage({ type: 'frame-failed', message: err.message });
  }
};

loadModel();

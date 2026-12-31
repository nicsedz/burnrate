/**
 * detector-worker.js — finds people and vehicles and tracks them, off the main thread.
 * Vehicles are checked by color here; people are handed to recognizer-worker.js.
 *
 * The model's first run sets up its GPU programs synchronously, which can take many
 * seconds on a busy GPU. On the main thread that freezes the tab until Chrome kills it.
 *
 * Receives: { type: 'frame', bitmap, now, session } | { type: 'reset', session }
 * Sends:    { type: 'progress', fraction } | { type: 'ready' } | { type: 'load-failed', message }
 *           { type: 'tracked', tracker, session } | { type: 'frame-failed', message }
 *           { type: 'recognizer', state: 'loading'|'ready'|'failed', fraction }
 */

importScripts(
  'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.17.0/dist/tf.min.js',
  'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js',
  'classify.js?v=3',
  'recognize.js?v=1',
  'tracker.js?v=3'
);

const MODEL_URL       = 'model/model.json'; // half-size copy, see model/README.md
const MAX_DETECTIONS  = 20;
const WEAK_SCORE      = 0.3; // enough to keep following someone already tracked
const STRONG_SCORE    = { person: 0.5, vehicle: 0.65 }; // needed to start tracking
const WARMUP_SIZE     = 300;
const MIN_BOX_PX      = 12;

const GROUP_BY_CLASS = {
  person: 'person',
  car: 'vehicle', truck: 'vehicle', bus: 'vehicle', motorcycle: 'vehicle',
};

let model   = null;
let tracker = createTrackerState();
let session = 0;

let recognizer       = null;
let isRecognizerFree = false;

const frameCanvas  = new OffscreenCanvas(WARMUP_SIZE, WARMUP_SIZE);
const frameCtx     = frameCanvas.getContext('2d', { willReadFrequently: true });
const sampleCanvas = new OffscreenCanvas(SAMPLE_SIZE, SAMPLE_SIZE);
const sampleCtx    = sampleCanvas.getContext('2d', { willReadFrequently: true });
const personCanvas = new OffscreenCanvas(RECOGNIZER_SIZE, RECOGNIZER_SIZE);
const personCtx    = personCanvas.getContext('2d', { willReadFrequently: true });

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

function cropPerson(bbox) {
  personCtx.fillStyle = RECOGNIZER_MARGIN;
  personCtx.fillRect(0, 0, RECOGNIZER_SIZE, RECOGNIZER_SIZE);
  personCtx.drawImage(frameCanvas, ...bbox, ...fitInSquare(bbox, RECOGNIZER_SIZE));
  return toModelInput(personCtx.getImageData(0, 0, RECOGNIZER_SIZE, RECOGNIZER_SIZE).data);
}

function classifyDetection({ group, bbox }) {
  if (group === 'person') return 'unknown'; // decided by the recognizer instead
  try {
    return classifyVehicle(bbox, sampleFrame);
  } catch (err) {
    console.error('Color sampling failed:', err);
    return 'unknown';
  }
}

/** Sends the recognizer one person from the current frame, if it isn't busy. */
function requestRecognition(now) {
  if (!isRecognizerFree) return;
  const track = nextToRecognize(tracker, now);
  if (!track) return;

  const input = cropPerson(track.bbox);
  isRecognizerFree = false;
  tracker = markChecked(tracker, track.id, now);
  recognizer.postMessage({ input, id: track.id, session }, [input.buffer]);
}

function startRecognizer() {
  const report = (state, fraction = 0) =>
    self.postMessage({ type: 'recognizer', state, fraction });
  const handlers = {
    'loading': ({ fraction }) => report('loading', fraction),
    'ready': () => { isRecognizerFree = true; report('ready'); },
    'failed': () => report('failed'),
    'recognized': data => {
      isRecognizerFree = true;
      if (data.session === session) tracker = addRecognition(tracker, data.id, data.personType);
    },
  };
  recognizer = new Worker('recognizer-worker.js?v=1');
  recognizer.onmessage = ({ data }) => handlers[data.type](data);
  recognizer.onerror = event => {
    console.error('Recognizer worker failed:', event.message);
    isRecognizerFree = false;
    report('failed');
  };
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
    .filter(({ bbox: [, , w, h] }) => Math.min(w, h) >= MIN_BOX_PX)
    .map(toDetection);
  tracker = updateTracks(tracker, detections, now, classifyDetection);
  requestRecognition(now);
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
    return;
  }
  startRecognizer(); // after the detector, so its download doesn't slow the first boxes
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

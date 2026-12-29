/**
 * app.js — NYPD Cost Counter
 * Camera, box drawing and cost ticker.
 *
 * The AI model runs in detector-worker.js. This file sends it a video frame a few times a
 * second, and draws the latest results every display frame over a video that plays by itself.
 */

// ── DOM refs ──────────────────────────────────────────────────────────────────
const splash        = document.getElementById('splash');
const app           = document.getElementById('app');
const video         = document.getElementById('video');
const canvas        = document.getElementById('overlay');
const ctx           = canvas.getContext('2d');
const totalAmountEl = document.getElementById('totalAmount');
const seenCountEl   = document.getElementById('seenCount');
const inViewCountEl = document.getElementById('inViewCount');
const elapsedTimeEl = document.getElementById('elapsedTime');
const statusMsg     = document.getElementById('statusMsg');
const startBtn      = document.getElementById('startBtn');
const resetBtn      = document.getElementById('resetBtn');
const infoBtn       = document.getElementById('infoBtn');
const infoDrawer    = document.getElementById('infoDrawer');
const closeDrawer   = document.getElementById('closeDrawer');

// ── Settings ──────────────────────────────────────────────────────────────────
const DETECTION_INTERVAL_MS = 125; // at most 8 passes a second
const TICK_MS               = 1000;

// ── State ─────────────────────────────────────────────────────────────────────
let detectorState = 'loading'; // 'loading' | 'ready' | 'failed'
let isRunning     = false;
let tracker       = createTrackerState();
let drawnBoxes    = new Map(); // track id → box as currently drawn
let lastDrawTime  = 0;
let totalCost     = 0;
let startTime     = null;
let lastTickTime  = null;
let costTickerId  = null;
let session       = 0;         // goes up on reset, so late results from before it are ignored

// ── Utility ───────────────────────────────────────────────────────────────────
function formatDollars(n) {
  return '$' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatElapsed(ms) {
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function setStatus(msg) {
  statusMsg.textContent = msg;
}

// ── Canvas resize ─────────────────────────────────────────────────────────────
function resizeCanvas() {
  canvas.width  = window.innerWidth;
  canvas.height = window.innerHeight;
}
window.addEventListener('resize', resizeCanvas);
resizeCanvas();

// ── Camera ────────────────────────────────────────────────────────────────────
async function startCamera() {
  const constraints = {
    video: {
      facingMode: { ideal: 'environment' },
      width:  { ideal: 1280 },
      height: { ideal: 720 },
    },
    audio: false,
  };

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    video.srcObject = stream;
    await new Promise(resolve => { video.onloadedmetadata = resolve; });
    await video.play();
    showDetectorStatus();
    return true;
  } catch (err) {
    setStatus('Camera error: ' + err.message);
    console.error('Camera error:', err);
    return false;
  }
}

// ── Detector ──────────────────────────────────────────────────────────────────
const DETECTOR_STATUS = {
  loading: 'Camera active. Loading AI model…',
  ready:   'Vehicles ready. Loading officer recognition…',
  failed:  'Model load failed. Try refreshing.',
};

function showDetectorStatus() {
  setStatus(DETECTOR_STATUS[detectorState]);
}

function setDetectorState(state) {
  detectorState = state;
  if (isRunning) showDetectorStatus();
}

const RECOGNIZER_STATUS = {
  loading: fraction => `Vehicles ready. Loading officer recognition… ${Math.round(fraction * 100)}%`,
  ready:   () => 'Detector ready. Point at officers or vehicles.',
  failed:  () => 'Officer recognition failed to load. Vehicles only. Try refreshing.',
};

let onFrameDone = null; // set while the worker is busy with a frame

// Created as soon as the page loads, so the model is usually ready by the time the user
// presses the button.
function startDetector() {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    DETECTOR_STATUS.failed = 'Detection needs a newer browser.';
    setDetectorState('failed');
    return null;
  }

  const worker = new Worker('detector-worker.js?v=3');
  const handlers = {
    'progress': ({ fraction }) => {
      DETECTOR_STATUS.loading = fraction < 1
        ? `Loading AI model… ${Math.round(fraction * 100)}%`
        : 'Starting AI model…';
      setDetectorState('loading');
    },
    'ready': () => setDetectorState('ready'),
    'load-failed': () => setDetectorState('failed'),
    'recognizer': ({ state, fraction }) => {
      DETECTOR_STATUS.ready = RECOGNIZER_STATUS[state](fraction);
      setDetectorState('ready');
    },
    'tracked': data => {
      if (data.session === session) tracker = data.tracker;
      if (statusMsg.textContent !== DETECTOR_STATUS.ready) showDetectorStatus();
      onFrameDone?.();
    },
    'frame-failed': () => {
      setStatus('Detection error. Retrying…');
      onFrameDone?.();
    },
  };
  worker.onmessage = ({ data }) => handlers[data.type](data);
  worker.onerror = event => {
    console.error('Detector worker failed:', event.message);
    setDetectorState('failed');
    onFrameDone?.();
  };
  return worker;
}

const detector = startDetector();

/** Sends the current video frame to the worker and waits until it has been processed. */
async function detectFrame() {
  const bitmap = await createImageBitmap(video);
  await new Promise(resolve => {
    onFrameDone = resolve;
    detector.postMessage({ type: 'frame', bitmap, now: Date.now() }, [bitmap]);
  });
  onFrameDone = null;
}

async function detectionLoop() {
  const passStart = performance.now();
  const canDetect = detectorState === 'ready' && !document.hidden
    && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  if (canDetect) {
    try {
      await detectFrame();
    } catch (err) {
      console.error('Could not capture a video frame:', err);
      setStatus('Detection error. Retrying…');
    }
  }
  setTimeout(detectionLoop, Math.max(0, DETECTION_INTERVAL_MS - (performance.now() - passStart)));
}

// ── Draw loop ─────────────────────────────────────────────────────────────────
/** Maps camera pixels to screen pixels, matching the video's `object-fit: cover`. */
function getVideoTransform() {
  const vw = video.videoWidth  || canvas.width;
  const vh = video.videoHeight || canvas.height;
  const scale = Math.max(canvas.width / vw, canvas.height / vh);
  return { scale, dx: (canvas.width - vw * scale) / 2, dy: (canvas.height - vh * scale) / 2 };
}

function toScreen([x, y, w, h], { scale, dx, dy }) {
  return [dx + x * scale, dy + y * scale, w * scale, h * scale];
}

function drawLoop(time) {
  const now = Date.now();
  const elapsed = time - lastDrawTime;
  lastDrawTime = time;

  // Confirmed boxes linger briefly through missed passes; pending ones don't.
  const visible = tracker.tracks.filter(track =>
    (track.confirmedType ? isInView(track, now) : track.lastSeen === tracker.updatedAt));

  drawnBoxes = new Map(visible.map(track => {
    const target = predictBox(track, now);
    const previous = drawnBoxes.get(track.id);
    return [track.id, previous ? smoothBox(previous, target, elapsed) : target];
  }));

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const transform = getVideoTransform();
  for (const track of visible) {
    const box = toScreen(drawnBoxes.get(track.id), transform);
    if (COSTS.getCostPerMinute(track.confirmedType) > 0) {
      drawNypdBox(box, track.confirmedType);
    } else {
      drawPlainBox(box, track.confirmedType);
    }
  }

  requestAnimationFrame(drawLoop);
}

function drawNypdBox([x, y, w, h], type) {
  const { box, text } = COSTS.colors[type];

  ctx.setLineDash([]);
  ctx.lineWidth   = 2.5;
  ctx.strokeStyle = box;
  ctx.strokeRect(x, y, w, h);

  const cornerLen = Math.min(w, h) * 0.12 + 8;
  drawCorner(x,     y,     cornerLen, 'tl', box);
  drawCorner(x + w, y,     cornerLen, 'tr', box);
  drawCorner(x,     y + h, cornerLen, 'bl', box);
  drawCorner(x + w, y + h, cornerLen, 'br', box);

  const barY = Math.max(0, y - 38);
  ctx.fillStyle = box;
  ctx.fillRect(x, barY, Math.max(w, 160), 38);
  ctx.fillStyle = text;
  ctx.font      = `bold 11px 'Share Tech Mono', monospace`;
  ctx.fillText(COSTS.labels[type], x + 6, barY + 13);
  ctx.font      = `bold 14px 'Oswald', sans-serif`;
  ctx.fillText(`$${COSTS.getCostPerMinute(type).toFixed(2)}/min`, x + 6, barY + 29);
}

/** Dashed box for pedestrians, civilian vehicles, and anything still being scanned. */
function drawPlainBox([x, y, w, h], type) {
  const { box, text } = COSTS.colors[type ?? 'pedestrian'];

  ctx.lineWidth   = 1.5;
  ctx.strokeStyle = box;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(x, y, w, h);

  const barY = Math.max(0, y - 22);
  ctx.fillStyle = box;
  ctx.fillRect(x, barY, Math.max(w, 120), 22);
  ctx.fillStyle = text;
  ctx.font      = `10px 'Share Tech Mono', monospace`;
  ctx.fillText(COSTS.labels[type] ?? 'SCANNING...', x + 6, barY + 15);
}

function drawCorner(x, y, len, corner, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth   = 4;
  ctx.beginPath();
  const sx = corner.includes('r') ? -1 : 1;
  const sy = corner.includes('b') ? -1 : 1;
  ctx.moveTo(x + sx * len, y);
  ctx.lineTo(x, y);
  ctx.lineTo(x, y + sy * len);
  ctx.stroke();
}

// ── Cost ticker ───────────────────────────────────────────────────────────────
function tickCost() {
  const now = Date.now();
  totalCost = COSTS.accrue(totalCost, COSTS.getCombinedRate(tracker.seen), now - lastTickTime);
  lastTickTime = now;

  totalAmountEl.textContent = formatDollars(totalCost);
  seenCountEl.textContent   = tracker.seen.officer + tracker.seen.vehicle;
  inViewCountEl.textContent = countInView(tracker, now);
  elapsedTimeEl.textContent = formatElapsed(now - startTime);

  totalAmountEl.classList.add('tick');
  setTimeout(() => totalAmountEl.classList.remove('tick'), 180);
}

function startCostTicker() {
  if (costTickerId) clearInterval(costTickerId);
  startTime    = Date.now();
  lastTickTime = startTime;
  costTickerId = setInterval(tickCost, TICK_MS);
}

// ── Reset ─────────────────────────────────────────────────────────────────────
function resetCounter() {
  session  += 1;
  tracker   = createTrackerState();
  totalCost = 0;
  detector?.postMessage({ type: 'reset', session });
  totalAmountEl.textContent = '$0.00';
  seenCountEl.textContent   = '0';
  inViewCountEl.textContent = '0';
  elapsedTimeEl.textContent = '0:00';
  if (isRunning) startCostTicker();
}

// ── Startup sequence ──────────────────────────────────────────────────────────
startBtn.addEventListener('click', async () => {
  splash.style.opacity    = '0';
  splash.style.transition = 'opacity 0.4s ease';
  setTimeout(() => splash.classList.add('hidden'), 400);
  app.classList.remove('hidden');

  setStatus('Requesting camera access…');
  const camOk = await startCamera();
  if (!camOk || isRunning) return;

  // The video is already showing; detection starts by itself once the worker is ready.
  isRunning = true;
  startCostTicker();
  requestAnimationFrame(drawLoop);
  detectionLoop();
});

// ── Controls ──────────────────────────────────────────────────────────────────
resetBtn.addEventListener('click', () => {
  resetCounter();
});

infoBtn.addEventListener('click', () => {
  infoDrawer.classList.toggle('hidden');
});

closeDrawer.addEventListener('click', () => {
  infoDrawer.classList.add('hidden');
});

document.addEventListener('touchmove', e => e.preventDefault(), { passive: false });

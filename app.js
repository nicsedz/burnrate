/**
 * app.js — NYPD Cost Counter
 * Camera feed, TF.js COCO-SSD detection, cost overlay rendering.
 */

// ── DOM refs ──────────────────────────────────────────────────────────────────
const splash         = document.getElementById('splash');
const app            = document.getElementById('app');
const video          = document.getElementById('video');
const canvas         = document.getElementById('overlay');
const ctx            = canvas.getContext('2d');
const totalAmountEl  = document.getElementById('totalAmount');
const detectionCount = document.getElementById('detectionCount');
const elapsedTimeEl  = document.getElementById('elapsedTime');
const statusMsg      = document.getElementById('statusMsg');
const startBtn       = document.getElementById('startBtn');
const resetBtn       = document.getElementById('resetBtn');
const infoBtn        = document.getElementById('infoBtn');
const infoDrawer     = document.getElementById('infoDrawer');
const closeDrawer    = document.getElementById('closeDrawer');

// ── State ─────────────────────────────────────────────────────────────────────
let model          = null;
let animFrameId    = null;
let lastDetections = [];
let totalCost      = 0;
let startTime      = null;
let costTickerId   = null;
let isRunning      = false;

// ── Person classification ─────────────────────────────────────────────────────
// Off-screen canvas for pixel sampling
const _sampleCanvas = document.createElement('canvas');
_sampleCanvas.width  = 20;
_sampleCanvas.height = 20;
const _sampleCtx = _sampleCanvas.getContext('2d', { willReadFrequently: true });

// Stable rank cache: same screen position → same rank (avoids per-frame flickering)
const _rankCache = new Map();

// Stable vehicle classification cache (avoids per-frame NYPD/civilian flipping)
const _vehicleCache = new Map();

// ── Voting / stabilisation system ────────────────────────────────────────────
const VOTE_WINDOW_MS       = 1200;  // base: collect votes for 1.2s before committing
const VOTE_THRESHOLD       = 0.60;  // base: 60% of frames must agree
const STALE_PENDING_MS     = 1500;  // drop unconfirmed entry if unseen for 1.5s
const STALE_CONFIRMED_MS   = 30000; // keep confirmed entry for 30s — never rescans

// In a crowd, more simultaneously-tracked people means more chances for a single
// stray frame (bad angle, occlusion, overlap) to misread someone — so require more
// time and a stronger majority before locking anyone in. Scales gently with how many
// entities are currently being tracked at once, and is capped so it never stalls forever.
const CROWD_SCALE_START  = 4;     // scaling kicks in once more than this many are tracked
const MAX_VOTE_WINDOW_MS = 3000;
const MAX_VOTE_THRESHOLD = 0.80;
const MAX_MIN_VOTES      = 10;

function _getVoteRequirements() {
  const extra = Math.max(0, _detectionState.size - CROWD_SCALE_START);
  return {
    windowMs:  Math.min(VOTE_WINDOW_MS + extra * 150, MAX_VOTE_WINDOW_MS),
    threshold: Math.min(VOTE_THRESHOLD + extra * 0.02, MAX_VOTE_THRESHOLD),
    minVotes:  Math.min(5 + Math.floor(extra / 2), MAX_MIN_VOTES),
  };
}

const _detectionState = new Map(); // key → { votes, confirmedType, firstSeen, lastSeen, smoothBbox, lastRawBbox }
const LERP = 0.22;

// Session-wide registry of confirmed NYPD entities — never expires, survives looking away
const _nypdRegistry = new Map(); // posKey → { type, costPerMin }

// Movement threshold in pixels — detections within this radius reuse the same state entry.
// This is a floor, not a cap: the actual radius used also scales with the subject's own
// size (see _findOrCreateKey), since a closer/larger person covers more raw pixels per
// frame for the same real-world movement than a small, distant one.
const MATCH_THRESHOLD = 120;

// Once an entity is confirmed NYPD, give it a much wider net before giving up on it —
// a brief misdetection (turning around, momentary occlusion) or the camera operator
// panning to keep following them can easily shift their on-screen position by more than
// the base MATCH_THRESHOLD. Losing the match here is what forces a re-scan from scratch,
// so confirmed entities get priority and a lot more slack than still-pending ones.
const CONFIRMED_MATCH_MULTIPLIER = 3;

// Nearest-neighbor key lookup: finds an existing entry whose last known center is within
// its matching radius, so a moving target doesn't lose its confirmed state. Confirmed
// entries are matched first (and with a larger radius) so a locked-in officer/vehicle
// doesn't get bumped by a new, unrelated pending detection appearing nearby.
function _findOrCreateKey(bbox) {
  const cx = bbox[0] + bbox[2] / 2;
  const cy = bbox[1] + bbox[3] / 2;
  const size = Math.max(bbox[2], bbox[3]);

  let bestConfirmedKey = null, bestConfirmedDist = Infinity;
  let bestPendingKey   = null, bestPendingDist   = Infinity;

  for (const [key, entry] of _detectionState) {
    const ref = entry.smoothBbox || entry.lastRawBbox;
    if (!ref) continue;
    const ecx = ref[0] + ref[2] / 2;
    const ecy = ref[1] + ref[3] / 2;
    const dist = Math.hypot(cx - ecx, cy - ecy);
    const refSize   = Math.max(ref[2], ref[3]);
    const threshold = Math.max(MATCH_THRESHOLD, (size + refSize) * 0.5)
      * (entry.confirmedType !== null ? CONFIRMED_MATCH_MULTIPLIER : 1);

    if (dist >= threshold) continue;

    if (entry.confirmedType !== null) {
      if (dist < bestConfirmedDist) { bestConfirmedDist = dist; bestConfirmedKey = key; }
    } else {
      if (dist < bestPendingDist) { bestPendingDist = dist; bestPendingKey = key; }
    }
  }

  if (bestConfirmedKey) return bestConfirmedKey;
  if (bestPendingKey) return bestPendingKey;
  return `${Math.round(cx)},${Math.round(cy)}`;
}

// Feed one frame's classification result into the voting buffer.
// Returns confirmedType (string) once committed, or null while still pending.
function _vote(key, resolvedType) {
  const now = Date.now();
  if (!_detectionState.has(key)) {
    _detectionState.set(key, { votes: [], confirmedType: null, firstSeen: now, lastSeen: now, smoothBbox: null, lastRawBbox: null });
  }
  const entry = _detectionState.get(key);
  entry.lastSeen = now;
  if (entry.confirmedType !== null) return entry.confirmedType;

  entry.votes.push(resolvedType);

  const { windowMs, threshold, minVotes } = _getVoteRequirements();
  if (now - entry.firstSeen >= windowMs && entry.votes.length >= minVotes) {
    const counts = {};
    for (const v of entry.votes) counts[v] = (counts[v] || 0) + 1;
    const [topType, topCount] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    if (topCount / entry.votes.length >= threshold) {
      entry.confirmedType = topType;
    } else {
      // No clear majority — reset window and try again
      entry.firstSeen = now;
      entry.votes     = [];
    }
  }
  return entry.confirmedType;
}

function _cleanupStale() {
  const now = Date.now();
  for (const [key, entry] of _detectionState) {
    const limit = entry.confirmedType !== null ? STALE_CONFIRMED_MS : STALE_PENDING_MS;
    if (now - entry.lastSeen > limit) _detectionState.delete(key);
  }
}

function _getStableRank(cx, cy) {
  const key = `${Math.round(cx / 60) * 60},${Math.round(cy / 60) * 60}`;
  if (!_rankCache.has(key)) {
    // ~15% of sworn NYPD are supervisors (sergeant or above)
    _rankCache.set(key, Math.random() < 0.15 ? 'sergeant' : 'officer');
    if (_rankCache.size > 30) {
      _rankCache.delete(_rankCache.keys().next().value);
    }
  }
  return _rankCache.get(key);
}

/**
 * Samples the torso region of a detected person bounding box and checks
 * for NYPD navy-blue uniform colors.
 * Returns { type: 'officer'|'sergeant'|'pedestrian', uniformRatio: number }
 */
function classifyPerson(bbox) {
  const [bx, by, bw, bh] = bbox;
  if (!video.videoWidth || bw < 12 || bh < 12) {
    return { type: _getStableRank(bx + bw / 2, by + bh / 2), uniformRatio: 0 };
  }

  // A real standing/walking person's box is taller than it is wide. A box that's
  // squat or wider-than-tall is almost always a bad detection — multiple people
  // merged into one box, or a subject cropped by the frame edge with no real torso
  // region to sample (e.g. just the top of a head filling the box because they're
  // very close to the lens). Don't trust uniform-color sampling on it; the torso
  // crop below would just be sampling hair, shadow, or background by coincidence.
  if (bh / bw < 1.0) {
    return { type: 'pedestrian', uniformRatio: 0 };
  }

  // ── Torso sample: check for navy-blue or all-black uniform ──────────────────
  const sx = bx + bw * 0.20;
  const sy = by + bh * 0.28;
  const sw = bw * 0.60;
  const sh = bh * 0.45;

  try {
    _sampleCtx.drawImage(video, sx, sy, sw, sh, 0, 0, 20, 20);
    const { data } = _sampleCtx.getImageData(0, 0, 20, 20);

    let navyPixels = 0;
    let darkPixels = 0;
    const total = 400;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const isNavy  = b > r * 1.4 && b > g * 1.2 && r < 90 && g < 110 && b > 55 && b < 210;
      const isBlack = r < 75 && g < 75 && b < 75;
      if (isNavy)          navyPixels++;
      if (isNavy || isBlack) darkPixels++;
    }

    const navyRatio = navyPixels / total;
    const darkRatio = darkPixels / total;

    // Navy uniform — confirmed without needing belt check
    if (navyRatio > 0.20) {
      return { type: _getStableRank(bx + bw / 2, by + bh / 2), uniformRatio: navyRatio };
    }

    // All-black uniform — need utility belt signature as second signal
    if (darkRatio > 0.35 && bh > 40) {
      const beltSx = bx + bw * 0.10;
      const beltSy = by + bh * 0.58;
      const beltSw = bw * 0.80;
      const beltSh = Math.max(bh * 0.14, 3);

      _sampleCtx.drawImage(video, beltSx, beltSy, beltSw, beltSh, 0, 0, 20, 20);
      const beltData = _sampleCtx.getImageData(0, 0, 20, 20).data;

      // First pass: mean brightness + equipment pixel count
      let beltBriSum = 0;
      let equipmentPixels = 0;
      for (let i = 0; i < beltData.length; i += 4) {
        const r = beltData[i], g = beltData[i + 1], b = beltData[i + 2];
        beltBriSum += (r + g + b) / 3;
        // Tan/brown holster, silver hardware, or any notably bright equipment item
        const isTan   = r > 110 && r > b * 1.6 && g > 70 && b < 110;
        const isLight = (r + g + b) > 300;
        if (isTan || isLight) equipmentPixels++;
      }
      const beltMean = beltBriSum / 400;

      // Second pass: variance (measures texture/contrast from mixed equipment)
      let varianceSum = 0;
      for (let i = 0; i < beltData.length; i += 4) {
        const bri = (beltData[i] + beltData[i + 1] + beltData[i + 2]) / 3;
        varianceSum += (bri - beltMean) ** 2;
      }
      const beltContrast   = Math.sqrt(varianceSum / 400);
      const equipmentRatio = equipmentPixels / 400;

      // Belt signature: visible equipment texture OR tan holster/hardware pixels
      const hasBelt = beltContrast > 22 || equipmentRatio > 0.06;
      if (hasBelt) {
        return { type: _getStableRank(bx + bw / 2, by + bh / 2), uniformRatio: darkRatio * 0.75 };
      }
    }

    return { type: 'pedestrian', uniformRatio: darkRatio };
  } catch (_) {
    return { type: _getStableRank(bx + bw / 2, by + bh / 2), uniformRatio: 0 };
  }
}

/**
 * Classifies a detected vehicle as NYPD or civilian using two checks:
 *
 * 1. White body ratio, sampled from a mid-height band only — rules out dark-colored
 *    cars (navy, black, grey SUVs) while avoiding the window glass and wheel/ground
 *    shadow that dilute a whole-box average even for a genuinely white vehicle.
 *
 * 2. Horizontal stripe scan — samples 8 thin strips at different heights and checks
 *    each for concentrated NYPD royal blue. The NYPD stripe/lettering runs all the way
 *    across the vehicle, so at least one strip will hit it regardless of viewing angle
 *    (side, rear, 3/4). No civilian car has a dense horizontal band of this specific blue.
 *
 * Returns { isNypd: bool, navyRatio: number }
 */
function classifyVehicle(bbox) {
  const [bx, by, bw, bh] = bbox;

  if (!video.videoWidth || bw < 50 || bh < 30) {
    return { isNypd: false, navyRatio: 0 };
  }

  try {
    // ── 1. White body ratio — strong secondary signal: NYPD cars are white ────
    // Sampled from a mid-height band only (30%-75% of bbox height), which skips
    // the window glass / sky reflections near the roofline and the wheels/ground
    // shadow near the bottom — both of which drag a whole-box average down even
    // for a genuinely white vehicle shot at a normal 3/4 angle.
    _sampleCtx.drawImage(
      video,
      bx + bw * 0.12, by + bh * 0.30, bw * 0.76, bh * 0.45,
      0, 0, 20, 20
    );
    const bodyData = _sampleCtx.getImageData(0, 0, 20, 20).data;
    let whitePixels = 0;
    for (let i = 0; i < bodyData.length; i += 4) {
      const r = bodyData[i], g = bodyData[i + 1], b = bodyData[i + 2];
      if (r > 150 && g > 150 && b > 150) whitePixels++;
    }
    const whiteRatio = whitePixels / 400;
    // No meaningful white paint at all — clearly not a white NYPD vehicle.
    if (whiteRatio < 0.05) return { isNypd: false, navyRatio: 0 };

    // ── 2. Horizontal stripe scan — extended to 86% to reach rear bumper text ─
    // 8 strips from 20% to 86% of bbox height. The extra strips at 79% and 86%
    // catch "NYPD POLICE" lettering on the rear bumper, which sits below the
    // license plate and is missed by the old 75% ceiling.
    const stripCenters   = [0.20, 0.30, 0.40, 0.50, 0.60, 0.70, 0.79, 0.86];
    const stripThickness = 0.08;
    let maxStripeBlue = 0;

    for (const ch of stripCenters) {
      const sy = by + bh * (ch - stripThickness / 2);
      const sh = Math.max(bh * stripThickness, 2);

      _sampleCtx.drawImage(
        video,
        bx + bw * 0.05, sy, bw * 0.90, sh,
        0, 0, 20, 20
      );
      const strip = _sampleCtx.getImageData(0, 0, 20, 20).data;

      let bluePixels = 0;
      for (let i = 0; i < strip.length; i += 4) {
        const r = strip[i], g = strip[i + 1], b = strip[i + 2];
        // NYPD royal/medium blue: door stripe (~0,82,165) and lettering (~0,100,200)
        const isNypdBlue = b > 95 && b > r * 1.4 && b > g * 0.95 && b - g > 20 && r < 115;
        if (isNypdBlue) bluePixels++;
      }
      const ratio = bluePixels / 400;
      if (ratio > maxStripeBlue) maxStripeBlue = ratio;
    }

    // Strong blue alone (side stripe view), OR white body + sparse blue (rear text view).
    // Thresholds are intentionally conservative — real-world NYPD stripe/lettering
    // only covers a small fraction of the sampled strips once the full door/trunk
    // panel is averaged in, so the "strong blue" bar is much lower than it looks.
    const isNypd = maxStripeBlue > 0.035 || (whiteRatio > 0.15 && maxStripeBlue > 0.015);
    return { isNypd, navyRatio: maxStripeBlue };
  } catch (_) {
    return { isNypd: false, navyRatio: 0 };
  }
}

/**
 * Returns an accuracy % (0–100) reflecting how confident the classification is.
 * - Officers/sergeants: blend of uniform color strength + model score
 * - NYPD vehicles: blend of navy color evidence + model score
 * - Pedestrians / civilian vehicles: null (not shown)
 */
function computeAccuracy(resolvedType, uniformRatio, modelScore) {
  if (resolvedType === 'pedestrian' || resolvedType === 'civilian_vehicle') return null;
  if (COSTS.vehicleClasses.has(resolvedType)) {
    // navy color ratio weighted 40%, model score 60%
    const normalizedNavy = Math.min(uniformRatio / 0.20, 1);
    const raw = normalizedNavy * 40 + modelScore * 60;
    return Math.min(97, Math.max(45, Math.round(raw)));
  }
  // Officer / sergeant: uniform color ratio weighted 55%, model score 45%
  const normalizedUniform = Math.min(uniformRatio / 0.40, 1);
  const raw = normalizedUniform * 55 + modelScore * 45;
  return Math.min(95, Math.max(38, Math.round(raw)));
}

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
    video.play();
    setStatus('Camera active. Loading AI model…');
    return true;
  } catch (err) {
    setStatus('Camera error: ' + err.message);
    console.error('Camera error:', err);
    return false;
  }
}

// ── Model loading ─────────────────────────────────────────────────────────────
// Kick off the model download immediately when the page loads — before the user
// even clicks Enter. By the time they press the button, loading is already done.
const _modelLoadPromise = cocoSsd.load({ base: 'lite_mobilenet_v2' }).catch(() => null);

async function loadModel() {
  try {
    // Await the already-in-progress preload (typically already done by now)
    model = await _modelLoadPromise;
    if (!model) throw new Error('preload returned null');
    setStatus('Detector ready. Point at officers or vehicles.');
    return true;
  } catch (_) {
    // Preload failed — try once more fresh
    try {
      model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
      setStatus('Detector ready. Point at officers or vehicles.');
      return true;
    } catch (err) {
      setStatus('Model load failed: ' + err.message);
      return false;
    }
  }
}

// ── Detection loop ────────────────────────────────────────────────────────────
async function detect() {
  if (!model || video.readyState < 2) {
    // Show live camera feed immediately even before the model is ready
    if (video.readyState >= 2) drawFrame();
    animFrameId = requestAnimationFrame(detect);
    return;
  }

  const predictions = await model.detect(video);

  lastDetections = [];
  for (const p of predictions) {
    const isOfficerClass = COSTS.officerClasses.has(p.class);
    const isVehicleClass = COSTS.vehicleClasses.has(p.class);

    if (p.score < COSTS.minConfidence) continue;
    if (isVehicleClass && p.score < 0.65) continue;
    if (!isOfficerClass && !isVehicleClass) continue;

    if (isOfficerClass) {
      const { type, uniformRatio } = classifyPerson(p.bbox);
      p.resolvedType  = type;
      p.uniformRatio  = uniformRatio;
    } else {
      const { isNypd, navyRatio } = classifyVehicle(p.bbox);
      p.resolvedType = isNypd ? p.class : 'civilian_vehicle';
      p.uniformRatio = navyRatio;
    }
    p.accuracy = computeAccuracy(p.resolvedType, p.uniformRatio, p.score);

    // Feed into voting system — null until enough frames agree
    const _key = _findOrCreateKey(p.bbox);
    const _wasConfirmed = _detectionState.get(_key)?.confirmedType ?? null;
    p.confirmedType = _vote(_key, p.resolvedType);

    // Register newly confirmed NYPD entities in the session registry
    if (p.confirmedType !== null && _wasConfirmed === null) {
      const _cost = COSTS.getCostPerMinute(p.confirmedType);
      if (_cost > 0 && !_nypdRegistry.has(_key)) {
        _nypdRegistry.set(_key, { type: p.confirmedType, costPerMin: _cost });
      }
    }

    // Smooth the bounding box and track raw position for movement matching
    const _entry = _detectionState.get(_key);
    if (_entry) {
      _entry.lastRawBbox = [...p.bbox];
      _entry.accuracy    = p.accuracy; // persist so drawFrame can use it on missed frames
      if (!_entry.smoothBbox) {
        _entry.smoothBbox = [...p.bbox];
      } else {
        _entry.smoothBbox = _entry.smoothBbox.map((v, i) => v * (1 - LERP) + p.bbox[i] * LERP);
      }
      p.smoothBbox = _entry.smoothBbox;
    } else {
      p.smoothBbox = p.bbox;
    }
    p._stateKey = _key;

    lastDetections.push(p);
  }

  _cleanupStale();
  drawFrame();
  animFrameId = requestAnimationFrame(detect);
}

// ── Draw ──────────────────────────────────────────────────────────────────────
function _drawConfirmedBox(entry, dx, dy, scale) {
  const [bx, by, bw, bh] = entry.smoothBbox;
  const x = dx + bx * scale;
  const y = dy + by * scale;
  const w = bw * scale;
  const h = bh * scale;

  const type        = entry.confirmedType;
  const isPedestrian = type === 'pedestrian' || type === 'civilian_vehicle';
  const boxColor    = COSTS.getBoxColor(type);
  const textColor   = COSTS.getTextColor(type);
  const costPerMin  = COSTS.getCostPerMinute(type);
  const label       = COSTS.getLabel(type);

  ctx.lineWidth   = isPedestrian ? 1.5 : 2.5;
  ctx.strokeStyle = boxColor;
  if (isPedestrian) { ctx.setLineDash([6, 4]); } else { ctx.setLineDash([]); }
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);

  if (!isPedestrian) {
    const cornerLen = Math.min(w, h) * 0.12 + 8;
    ctx.lineWidth = 4;
    drawCorner(ctx, x,     y,     cornerLen, 'tl', boxColor);
    drawCorner(ctx, x + w, y,     cornerLen, 'tr', boxColor);
    drawCorner(ctx, x,     y + h, cornerLen, 'bl', boxColor);
    drawCorner(ctx, x + w, y + h, cornerLen, 'br', boxColor);
  }

  const barH = isPedestrian ? 22 : 38;
  const barY = Math.max(0, y - barH);
  const barW = Math.max(w, isPedestrian ? 120 : 160);

  ctx.fillStyle = boxColor;
  ctx.fillRect(x, barY, barW, barH);

  if (isPedestrian) {
    ctx.font      = `10px 'Share Tech Mono', monospace`;
    ctx.fillStyle = textColor;
    ctx.fillText(label, x + 6, barY + 15);
  } else {
    ctx.font      = `bold 11px 'Share Tech Mono', monospace`;
    ctx.fillStyle = textColor;
    ctx.fillText(label, x + 6, barY + 13);

    if (entry.accuracy != null) {
      const accStr = `${entry.accuracy}% MATCH`;
      ctx.font      = `10px 'Share Tech Mono', monospace`;
      ctx.fillStyle = textColor === '#0a0a0a' ? 'rgba(10,10,10,0.55)' : 'rgba(245,245,240,0.55)';
      const accW    = ctx.measureText(accStr).width;
      ctx.fillText(accStr, x + barW - accW - 6, barY + 13);
    }

    ctx.font      = `bold 14px 'Oswald', sans-serif`;
    ctx.fillStyle = textColor;
    ctx.fillText(`$${costPerMin.toFixed(2)}/min`, x + 6, barY + 29);
  }
}

function drawFrame() {
  const cw = canvas.width;
  const ch = canvas.height;

  const vw = video.videoWidth  || cw;
  const vh = video.videoHeight || ch;
  const scale = Math.max(cw / vw, ch / vh);
  const drawW = vw * scale;
  const drawH = vh * scale;
  const dx = (cw - drawW) / 2;
  const dy = (ch - drawH) / 2;

  ctx.drawImage(video, dx, dy, drawW, drawH);
  ctx.fillStyle = 'rgba(0,0,0,0.08)';
  ctx.fillRect(0, 0, cw, ch);

  const now = Date.now();
  // How long to keep drawing a confirmed box after the model last saw it.
  // This bridges missed frames so boxes don't flicker when COCO-SSD skips a frame.
  const DRAW_LINGER_MS = 1500;

  // ── Confirmed detections — drawn from persistent state, not per-frame list ──
  // This is the key fix: confirmed boxes stay visible even when the model misses
  // a frame, because we render from _detectionState rather than lastDetections.
  for (const [, entry] of _detectionState) {
    if (!entry.confirmedType || !entry.smoothBbox) continue;
    if (now - entry.lastSeen > DRAW_LINGER_MS) continue;
    _drawConfirmedBox(entry, dx, dy, scale);
  }

  // ── Scanning / pending — only shown while model is actively seeing them ──────
  for (const pred of lastDetections) {
    if (pred.confirmedType !== null) continue; // already drawn from state above

    const [bx, by, bw, bh] = pred.smoothBbox || pred.bbox;
    const x = dx + bx * scale;
    const y = dy + by * scale;
    const w = bw * scale;
    const h = bh * scale;

    ctx.lineWidth   = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.setLineDash([5, 5]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);

    const barH = 20;
    const barY = Math.max(0, y - barH);
    const barW = Math.max(w, 110);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x, barY, barW, barH);
    ctx.font      = `10px 'Share Tech Mono', monospace`;
    ctx.fillStyle = '#0a0a0a';
    ctx.fillText('SCANNING...', x + 6, barY + 14);
  }

  detectionCount.textContent = _nypdRegistry.size;
}

// Helper: draw a corner bracket
function drawCorner(ctx, x, y, len, corner, color) {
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
function startCostTicker() {
  if (costTickerId) clearInterval(costTickerId);

  costTickerId = setInterval(() => {
    if (!isRunning) return;

    const perSecond = [..._nypdRegistry.values()].reduce((sum, entry) => {
      return sum + entry.costPerMin / 60;
    }, 0);

    totalCost += perSecond;

    totalAmountEl.textContent = formatDollars(totalCost);

    totalAmountEl.classList.add('tick');
    setTimeout(() => totalAmountEl.classList.remove('tick'), 180);

    if (startTime) {
      elapsedTimeEl.textContent = formatElapsed(Date.now() - startTime);
    }
  }, 1000);
}

// ── Reset ─────────────────────────────────────────────────────────────────────
function resetCounter() {
  totalCost = 0;
  startTime = isRunning ? Date.now() : null;
  totalAmountEl.textContent = '$0.00';
  elapsedTimeEl.textContent = '0:00';
  _nypdRegistry.clear();
  _detectionState.clear();
}

// ── Startup sequence ──────────────────────────────────────────────────────────
startBtn.addEventListener('click', async () => {
  splash.style.opacity    = '0';
  splash.style.transition = 'opacity 0.4s ease';
  setTimeout(() => splash.classList.add('hidden'), 400);
  app.classList.remove('hidden');

  setStatus('Requesting camera access…');
  const camOk = await startCamera();
  if (!camOk) return;

  // Camera is live — start rendering and the cost ticker immediately.
  // detect() will show the video feed now and begin detecting as soon
  // as the model (already preloading) is ready.
  isRunning = true;
  startTime = Date.now();
  startCostTicker();
  detect();

  // Await model in the background — detect() already polls for it
  const modelOk = await loadModel();
  if (!modelOk) setStatus('Model load failed. Try refreshing.');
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

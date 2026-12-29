/**
 * tracker.js — follows people and vehicles between detection passes so each is counted once.
 *
 * Pure functions: updateTracks() takes a state and returns a new one.
 *
 * Detection: { group: 'person'|'vehicle', bbox: [x, y, w, h], isStrong: boolean }
 *   Weak (low-confidence) detections can keep a track alive but never start one or vote.
 * Track: { id, group, bbox, velocity, votes, votingSince, confirmedType, lastSeen,
 *          isStrong, lastChecked }
 *
 * Vehicles get a vote on every pass, through `classify`. People are recognized by a slower
 * model, one look at a time: nextToRecognize() picks who, addRecognition() adds the vote.
 */

const COUNTED_TYPES = ['officer', 'vehicle'];

// ── Voting: a track's type is locked in once enough passes agree ─────────────
const BASE_VOTING      = { windowMs: 1200, threshold: 0.60, minVotes: 5 };
const MAX_VOTING       = { windowMs: 3000, threshold: 0.80, minVotes: 10 };
// People and cars labeled not-NYPD keep being rechecked, so a bad first read can be
// corrected. Overturning a label takes a stronger majority than setting the first one.
const RECHECK_THRESHOLD = 0.80;
// Each look by the recognition model is far more reliable than a color check.
const RECOGNITION_VOTING  = { windowMs: 0, threshold: 0.60, minVotes: 3 };
const RECHECK_INTERVAL_MS = 1000;
// Crowds cause more misreads, so ask for more evidence past this many tracks.
const CROWD_SCALE_START = 4;

// ── Matching ─────────────────────────────────────────────────────────────────
const MIN_OVERLAP          = 0.2;  // intersection-over-union
const MIN_SIZE_RATIO       = 0.5;  // boxes further apart in size aren't the same subject
const DUPLICATE_CONTAINMENT = 0.8; // a box this far inside another is the same subject

// ── Timing ───────────────────────────────────────────────────────────────────
const IN_VIEW_MS        = 1500;    // bridges passes where the model misses someone
const KEEP_COUNTED_MS   = 10_000;  // remember NYPD longer, so they aren't counted twice
const MAX_PREDICTION_MS = 500;
const VELOCITY_BLEND    = 0.5;
const SMOOTHING_MS      = 80;

const isCounted = track => COUNTED_TYPES.includes(track.confirmedType);
const isInView  = (track, now) => now - track.lastSeen <= IN_VIEW_MS;

function createTrackerState() {
  return { tracks: [], nextId: 1, seen: { officer: 0, vehicle: 0 }, updatedAt: 0 };
}

// ── Box geometry ─────────────────────────────────────────────────────────────
const area = ([, , w, h]) => w * h;
const center = ([x, y, w, h]) => [x + w / 2, y + h / 2];

function intersection(a, b) {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return Math.max(0, w) * Math.max(0, h);
}

function overlapScore(track, bbox, now) {
  const predicted = predictBox(track, now);
  const shared = intersection(predicted, bbox);
  const iou = shared / (area(predicted) + area(bbox) - shared);
  return iou >= MIN_OVERLAP ? iou : 0;
}

/** Fallback for quick camera moves: same size, within about one body width. */
function proximityScore(track, bbox, now) {
  if (!isInView(track, now)) return 0;
  const [small, large] = [area(track.bbox), area(bbox)].sort((a, b) => a - b);
  if (small / large < MIN_SIZE_RATIO) return 0;

  const [tx, ty] = center(track.bbox);
  const [bx, by] = center(bbox);
  const distance = Math.hypot(
    (tx - bx) / ((track.bbox[2] + bbox[2]) / 2),
    (ty - by) / ((track.bbox[3] + bbox[3]) / 2)
  );
  return Math.max(0, 1 - distance);
}

/** Where the track should be at `now`, given how it was moving. */
function predictBox(track, now) {
  const elapsed = Math.min(Math.max(now - track.lastSeen, 0), MAX_PREDICTION_MS);
  const [x, y, w, h] = track.bbox;
  return [x + track.velocity[0] * elapsed, y + track.velocity[1] * elapsed, w, h];
}

/** Eases a drawn box toward its target; the result doesn't depend on frame rate. */
function smoothBox(from, to, elapsedMs) {
  const blend = 1 - Math.exp(-elapsedMs / SMOOTHING_MS);
  return from.map((value, i) => value + (to[i] - value) * blend);
}

// ── Matching detections to tracks ────────────────────────────────────────────
/** Adds the best remaining pairs to `matches`; no track or detection is used twice. */
function matchBest(matches, tracks, detections, score, now) {
  const usedDetections = new Set(matches.values());
  const candidates = tracks
    .filter(track => !matches.has(track.id))
    .flatMap(track => detections
      .filter(d => d.group === track.group && !usedDetections.has(d))
      .map(detection => ({ id: track.id, detection, score: score(track, detection.bbox, now) })))
    .filter(candidate => candidate.score > 0)
    .sort((a, b) => b.score - a.score);

  const result = new Map(matches);
  for (const { id, detection } of candidates) {
    if (result.has(id) || usedDetections.has(detection)) continue;
    result.set(id, detection);
    usedDetections.add(detection);
  }
  return result;
}

function matchDetections(tracks, detections, now) {
  const strong = detections.filter(d => d.isStrong);
  const weak   = detections.filter(d => !d.isStrong);
  return [
    [strong, overlapScore],
    [strong, proximityScore],
    [weak, overlapScore],
  ].reduce((matches, [group, score]) => matchBest(matches, tracks, group, score, now), new Map());
}

// ── Voting ───────────────────────────────────────────────────────────────────
function getVotingRules(trackCount) {
  const extra = Math.max(0, trackCount - CROWD_SCALE_START);
  return {
    windowMs:  Math.min(BASE_VOTING.windowMs + extra * 150, MAX_VOTING.windowMs),
    threshold: Math.min(BASE_VOTING.threshold + extra * 0.02, MAX_VOTING.threshold),
    minVotes:  Math.min(BASE_VOTING.minVotes + Math.floor(extra / 2), MAX_VOTING.minVotes),
  };
}

function addVote(track, type, now, rules) {
  if (type === 'unknown') return track;

  const votes = [...track.votes, type];
  const votingSince = track.votingSince ?? now;
  if (now - votingSince < rules.windowMs || votes.length < rules.minVotes) {
    return { ...track, votes, votingSince };
  }

  const countOf = candidate => votes.filter(vote => vote === candidate).length;
  const [winner] = [...new Set(votes)].sort((a, b) => countOf(b) - countOf(a));
  const threshold = track.confirmedType === null
    ? rules.threshold
    : Math.max(rules.threshold, RECHECK_THRESHOLD);
  const hasMajority = countOf(winner) / votes.length >= threshold;
  // Either way, the next vote starts a fresh round.
  return {
    ...track, votes: [], votingSince: null,
    confirmedType: hasMajority ? winner : track.confirmedType,
  };
}

// ── Track lifecycle ──────────────────────────────────────────────────────────
function moveTrack(track, bbox, now) {
  const elapsed = now - track.lastSeen;
  const [fromX, fromY] = center(track.bbox);
  const [toX, toY] = center(bbox);
  const isContinuous = elapsed > 0 && elapsed <= MAX_PREDICTION_MS;
  const velocity = isContinuous
    ? [(toX - fromX) / elapsed, (toY - fromY) / elapsed]
        .map((v, i) => track.velocity[i] * (1 - VELOCITY_BLEND) + v * VELOCITY_BLEND)
    : [0, 0];
  return { ...track, bbox, velocity, lastSeen: now };
}

function startTrack(id, { group, bbox }, now) {
  return {
    id, group, bbox, velocity: [0, 0],
    votes: [], votingSince: null, confirmedType: null, lastSeen: now,
    isStrong: true, lastChecked: 0,
  };
}

function isDuplicate(detection, tracks) {
  return tracks.some(track => track.group === detection.group
    && intersection(track.bbox, detection.bbox)
      > DUPLICATE_CONTAINMENT * Math.min(area(track.bbox), area(detection.bbox)));
}

function addNewlyCounted(seen, before, after) {
  const wasCounted = new Set(before.filter(isCounted).map(track => track.id));
  return after
    .filter(track => isCounted(track) && !wasCounted.has(track.id))
    .reduce((counts, { confirmedType }) =>
      ({ ...counts, [confirmedType]: counts[confirmedType] + 1 }), seen);
}

/**
 * Advances the tracker by one detection pass.
 * `classify(detection)` returns a type or 'unknown'; it is not called for tracks already
 * confirmed as NYPD.
 */
function updateTracks(state, detections, now, classify) {
  const alive = state.tracks.filter(track =>
    now - track.lastSeen <= (isCounted(track) ? KEEP_COUNTED_MS : IN_VIEW_MS));
  const matches = matchDetections(alive, detections, now);
  const matched = new Set(matches.values());
  const rules = getVotingRules(alive.length);

  const vote = (track, detection) => (!isCounted(track) && detection.isStrong
    ? addVote(track, classify(detection), now, rules)
    : track);

  const continued = alive.map(track => {
    const detection = matches.get(track.id);
    if (!detection) return track;
    const moved = { ...moveTrack(track, detection.bbox, now), isStrong: detection.isStrong };
    return vote(moved, detection);
  });

  const { tracks, nextId } = detections
    .filter(d => d.isStrong && !matched.has(d))
    .reduce((acc, detection) => {
      const visible = acc.tracks.filter(track => track.lastSeen === now);
      if (isDuplicate(detection, visible)) return acc;
      const track = vote(startTrack(acc.nextId, detection, now), detection);
      return { tracks: [...acc.tracks, track], nextId: acc.nextId + 1 };
    }, { tracks: continued, nextId: state.nextId });

  return { tracks, nextId, seen: addNewlyCounted(state.seen, alive, tracks), updatedAt: now };
}

// ── Recognizing people ───────────────────────────────────────────────────────
/** The person most worth a look right now, or null. */
function nextToRecognize(state, now) {
  const isDue = track => track.confirmedType === null
    || now - track.lastChecked >= RECHECK_INTERVAL_MS;
  const isDecided = track => Number(track.confirmedType !== null);
  const [next = null] = state.tracks
    .filter(track => track.group === 'person' && track.isStrong && track.lastSeen === now)
    .filter(track => !isCounted(track) && isDue(track))
    // Finishing one person at a time gives the first answer sooner.
    .sort((a, b) => isDecided(a) - isDecided(b)
      || b.votes.length - a.votes.length
      || a.lastChecked - b.lastChecked);
  return next;
}

function markChecked(state, id, now) {
  return {
    ...state,
    tracks: state.tracks.map(track => (track.id === id ? { ...track, lastChecked: now } : track)),
  };
}

function addRecognition(state, id, type) {
  const tracks = state.tracks.map(track => (track.id === id && !isCounted(track)
    ? addVote(track, type, 0, RECOGNITION_VOTING)
    : track));
  return { ...state, tracks, seen: addNewlyCounted(state.seen, state.tracks, tracks) };
}

/** How many confirmed NYPD officers and vehicles are on screen right now. */
function countInView(state, now) {
  return state.tracks.filter(track => isCounted(track) && isInView(track, now)).length;
}

if (typeof module !== 'undefined') {
  module.exports = {
    createTrackerState, updateTracks, countInView, isInView, predictBox, smoothBox,
    nextToRecognize, markChecked, addRecognition,
  };
}

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTrackerState, updateTracks, countInView, predictBox, smoothBox } = require('../tracker.js');

const FRAME_MS = 125;
const LOCK_FRAMES = 16; // 2 seconds, comfortably past the voting window

const det = (type, bbox, extra = {}) => ({
  group: type === 'vehicle' || type === 'civilian_vehicle' ? 'vehicle' : 'person',
  type, bbox, isStrong: true, ...extra,
});
const classify = d => d.type;

/** Feeds `frames` passes; `scene(i)` returns the detections for pass i. */
function run(scene, { frames = LOCK_FRAMES, state = createTrackerState(), start = 0, classifier = classify } = {}) {
  return Array.from({ length: frames }).reduce(
    (s, _, i) => updateTracks(s, scene(i), start + i * FRAME_MS, classifier), state);
}

test('two officers side by side count as two', () => {
  const state = run(() => [det('officer', [100, 100, 100, 250]), det('officer', [210, 100, 100, 250])]);
  assert.equal(state.seen.officer, 2);
});

test('officer arriving next to a confirmed officer is counted', () => {
  const first = det('officer', [100, 100, 100, 250]);
  const alone = run(() => [first]);
  const state = run(() => [first, det('officer', [210, 100, 100, 250])], { state: alone, start: 2000 });
  assert.equal(state.seen.officer, 2);
});

test('officer standing in front of a confirmed civilian car is counted', () => {
  const car = det('civilian_vehicle', [100, 100, 400, 250]);
  const parked = run(() => [car]);
  const state = run(() => [car, det('officer', [250, 90, 100, 250])], { state: parked, start: 2000 });
  assert.deepEqual(state.seen, { officer: 1, vehicle: 0 });
});

test('officer beside a confirmed pedestrian is counted', () => {
  const walker = det('pedestrian', [100, 100, 100, 250]);
  const before = run(() => [walker]);
  const state = run(() => [walker, det('officer', [210, 100, 100, 250])], { state: before, start: 2000 });
  assert.equal(state.seen.officer, 1);
});

test('walking officer keeps one identity and is counted once', () => {
  const state = run(i => [det('officer', [100 + i * 25, 100, 100, 250])], { frames: 40 });
  assert.equal(state.tracks.length, 1);
  assert.equal(state.seen.officer, 1);
});

test('sudden camera shake does not create a second officer', () => {
  const locked = run(() => [det('officer', [100, 100, 100, 250])]);
  const state = run(() => [det('officer', [190, 110, 100, 250])], { state: locked, start: 2000 });
  assert.equal(state.seen.officer, 1);
});

test('officers who cross paths stay two', () => {
  const state = run(i => [
    det('officer', [100 + i * 15, 100, 100, 250]),
    det('officer', [700 - i * 15, 130, 100, 250]),
  ], { frames: 40 });
  assert.equal(state.seen.officer, 2);
});

test('officer hidden for a few seconds is not counted again', () => {
  const officer = det('officer', [100, 100, 100, 250]);
  const locked = run(() => [officer]);
  const state = run(() => [officer], { state: locked, start: 7000 });
  assert.equal(state.seen.officer, 1);
});

test('officer taking the spot a pedestrian left is counted', () => {
  const locked = run(() => [det('pedestrian', [100, 100, 100, 250])]);
  const state = run(() => [det('officer', [100, 100, 100, 250])], { state: locked, start: 5000 });
  assert.equal(state.seen.officer, 1);
});

test('confirmed officers are never classified again', () => {
  const locked = run(() => [det('officer', [100, 100, 100, 250])]);
  let calls = 0;
  run(() => [det('officer', [100, 100, 100, 250])], {
    state: locked, start: 2000, classifier: d => { calls++; return d.type; },
  });
  assert.equal(calls, 0);
});

test('officer first misread as a pedestrian is corrected and counted once', () => {
  const box = [100, 100, 100, 250];
  const misread = run(() => [det('pedestrian', box)]);
  assert.equal(misread.tracks[0].confirmedType, 'pedestrian');
  const state = run(() => [det('officer', box)], { state: misread, start: 2000, frames: 40 });
  assert.equal(state.tracks[0].confirmedType, 'officer');
  assert.equal(state.seen.officer, 1);
});

test('police car first misread as civilian is corrected', () => {
  const box = [100, 100, 400, 250];
  const misread = run(() => [det('civilian_vehicle', box)]);
  const state = run(() => [det('vehicle', box)], { state: misread, start: 2000, frames: 40 });
  assert.equal(state.seen.vehicle, 1);
});

test('pedestrian stays a pedestrian through frequent misreads', () => {
  // 2 of every 3 reads say officer: enough for a first read, not enough to overturn one
  const box = [100, 100, 100, 250];
  const locked = run(() => [det('pedestrian', box)]);
  const state = run(i => [det(i % 3 ? 'officer' : 'pedestrian', box)], { state: locked, start: 2000, frames: 80 });
  assert.equal(state.tracks[0].confirmedType, 'pedestrian');
  assert.equal(state.seen.officer, 0);
});

test('unknown results never confirm a type', () => {
  const state = run(() => [det('unknown', [100, 100, 100, 250])], { frames: 60 });
  assert.equal(state.tracks[0].confirmedType, null);
  assert.deepEqual(state.seen, { officer: 0, vehicle: 0 });
});

test('evenly split votes do not confirm', () => {
  const state = run(i => [det(i % 2 ? 'officer' : 'pedestrian', [100, 100, 100, 250])], { frames: 40 });
  assert.equal(state.tracks[0].confirmedType, null);
});

test('one stray misread does not flip the result', () => {
  const state = run(i => [det(i === 3 ? 'pedestrian' : 'officer', [100, 100, 100, 250])]);
  assert.equal(state.tracks[0].confirmedType, 'officer');
});

test('low-confidence detection cannot start a track', () => {
  const state = run(() => [det('officer', [100, 100, 100, 250], { isStrong: false })]);
  assert.equal(state.tracks.length, 0);
});

test('low-confidence detection keeps an existing track in view', () => {
  const locked = run(() => [det('officer', [100, 100, 100, 250])]);
  const state = run(() => [det('officer', [100, 100, 100, 250], { isStrong: false })], { state: locked, start: 2000, frames: 40 });
  assert.equal(countInView(state, 2000 + 39 * FRAME_MS), 1);
});

test('partial box inside a tracked person does not count as another person', () => {
  const state = run(() => [det('officer', [100, 100, 100, 250]), det('officer', [105, 105, 90, 90])]);
  assert.equal(state.seen.officer, 1);
});

test('in-view count drops when an officer leaves but seen count stays', () => {
  const locked = run(() => [det('officer', [100, 100, 100, 250])]);
  const state = run(() => [], { state: locked, start: 2000, frames: 24 });
  assert.equal(countInView(state, 5000), 0);
  assert.equal(state.seen.officer, 1);
});

test('pedestrians are not included in the in-view count', () => {
  const state = run(() => [det('pedestrian', [100, 100, 100, 250])]);
  assert.equal(countInView(state, LOCK_FRAMES * FRAME_MS), 0);
});

test('updating does not modify the previous state', () => {
  const before = run(() => [det('officer', [100, 100, 100, 250])], { frames: 3 });
  const snapshot = structuredClone(before);
  updateTracks(before, [det('officer', [120, 100, 100, 250])], 400, classify);
  assert.deepEqual(before, snapshot);
});

test('predicted box moves with the track, up to a limit', () => {
  const track = { bbox: [100, 100, 50, 100], velocity: [0.1, 0], lastSeen: 1000 };
  assert.deepEqual(predictBox(track, 1100), [110, 100, 50, 100]);
  assert.deepEqual(predictBox(track, 60_000), predictBox(track, 120_000));
});

test('smoothed box closes the same distance regardless of frame rate', () => {
  const from = [0, 0, 100, 100], to = [100, 0, 100, 100];
  const oneStep = smoothBox(from, to, 32);
  const twoSteps = smoothBox(smoothBox(from, to, 16), to, 16);
  assert.ok(Math.abs(oneStep[0] - twoSteps[0]) < 1e-9);
  assert.ok(oneStep[0] > 0 && oneStep[0] < 100);
});

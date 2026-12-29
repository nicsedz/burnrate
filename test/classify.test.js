const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyPerson, classifyVehicle } = require('../classify.js');

const PIXELS = 400;
const solid = (...rgb) => Array.from({ length: PIXELS }, () => [...rgb, 255]).flat();
const mixed = (a, b, shareOfB) =>
  Array.from({ length: PIXELS }, (_, i) => [...(i < PIXELS * shareOfB ? b : a), 255]).flat();

const NAVY = [25, 35, 80];
const BLACK = [20, 20, 20];
const WHITE = [230, 230, 230];
const RED = [200, 30, 30];
const NYPD_BLUE = [0, 82, 165];
const DARK_NAVY = [18, 19, 26]; // how uniforms usually look on camera: almost black, slightly blue
const KHAKI = [180, 160, 120];
const PERSON = [100, 100, 100, 250];
const CAR = [100, 100, 300, 200];

/** Samples `top` above the waist and `bottom` below it. */
const outfit = (top, bottom) => (x, y, w, h) =>
  (y + h / 2 < PERSON[1] + PERSON[3] * 0.55 ? top : bottom);

test('navy uniform is an officer', () => {
  assert.equal(classifyPerson(PERSON, () => solid(...NAVY)), 'officer');
});

test('red shirt is a pedestrian', () => {
  assert.equal(classifyPerson(PERSON, () => solid(...RED)), 'pedestrian');
});

test('almost-black navy uniform is an officer even when the belt blends in', () => {
  assert.equal(classifyPerson(PERSON, () => solid(...DARK_NAVY)), 'officer');
});

test('dark jacket with light trousers is a pedestrian', () => {
  const sample = outfit(solid(...BLACK), mixed(KHAKI, BLACK, 0.4));
  assert.equal(classifyPerson(PERSON, sample), 'pedestrian');
});

test('navy shirt with light trousers is a pedestrian', () => {
  assert.equal(classifyPerson(PERSON, outfit(solid(...NAVY), solid(...KHAKI))), 'pedestrian');
});

test('plain black outfit without a belt is a pedestrian', () => {
  assert.equal(classifyPerson(PERSON, () => solid(...BLACK)), 'pedestrian');
});

test('black uniform with bright belt equipment is an officer', () => {
  const beltTop = PERSON[1] + PERSON[3] * 0.5;
  const sample = (x, y) => (y > beltTop ? mixed(BLACK, WHITE, 0.2) : solid(...BLACK));
  assert.equal(classifyPerson(PERSON, sample), 'officer');
});

test('person too small to sample is unknown, never an officer', () => {
  assert.equal(classifyPerson([0, 0, 8, 20], () => solid(...NAVY)), 'unknown');
});

test('person box wider than tall is unknown', () => {
  assert.equal(classifyPerson([0, 0, 200, 100], () => solid(...NAVY)), 'unknown');
});

test('white car with a blue stripe is an NYPD vehicle', () => {
  assert.equal(classifyVehicle(CAR, () => mixed(WHITE, NYPD_BLUE, 0.1)), 'vehicle');
});

test('plain white car is civilian', () => {
  assert.equal(classifyVehicle(CAR, () => solid(...WHITE)), 'civilian_vehicle');
});

test('blue car with no white paint is civilian', () => {
  assert.equal(classifyVehicle(CAR, () => solid(...NYPD_BLUE)), 'civilian_vehicle');
});

test('vehicle too small to sample is unknown', () => {
  assert.equal(classifyVehicle([0, 0, 40, 20], () => solid(...WHITE)), 'unknown');
});

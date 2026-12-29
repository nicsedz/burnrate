const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyVehicle } = require('../classify.js');

const PIXELS = 400;
const solid = (...rgb) => Array.from({ length: PIXELS }, () => [...rgb, 255]).flat();
const mixed = (a, b, shareOfB) =>
  Array.from({ length: PIXELS }, (_, i) => [...(i < PIXELS * shareOfB ? b : a), 255]).flat();

const WHITE = [230, 230, 230];
const NYPD_BLUE = [0, 82, 165];
const CAR = [100, 100, 300, 200];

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

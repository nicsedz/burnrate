const test = require('node:test');
const assert = require('node:assert/strict');
const { fitInSquare, toModelInput, officerScore, toPersonType } = require('../recognize.js');

test('tall person is centered in the square without stretching', () => {
  assert.deepEqual(fitInSquare([10, 20, 50, 100], 256), [64, 0, 128, 256]);
});

test('wide box is centered vertically', () => {
  assert.deepEqual(fitInSquare([0, 0, 200, 100], 256), [0, 64, 256, 128]);
});

test('pixels become separate red, green and blue planes from 0 to 1, without alpha', () => {
  const input = toModelInput(new Uint8ClampedArray([255, 0, 51, 255, 0, 255, 102, 255]));
  assert.deepEqual([...input].map(v => +v.toFixed(3)), [1, 0, 0, 1, 0.2, 0.4]);
});

test('score is one half when the evidence is balanced', () => {
  assert.equal(officerScore([1, 0], { weights: [0, 5], bias: 0 }), 0.5);
});

test('score rises with evidence for an officer and ignores embedding length', () => {
  const head = { weights: [4, -4], bias: 0 };
  assert.ok(officerScore([1, 0], head) > 0.9);
  assert.ok(officerScore([0, 1], head) < 0.1);
  assert.ok(Math.abs(officerScore([3, 4], head) - officerScore([6, 8], head)) < 1e-12);
});

test('mismatched weights are rejected instead of giving a wrong answer', () => {
  assert.throws(() => officerScore([1, 0, 0], { weights: [1, 2], bias: 0 }), /512|size|length/i);
});

test('scores that are not numbers are unknown, never an officer', () => {
  assert.equal(toPersonType(NaN), 'unknown');
  assert.equal(toPersonType(0.99), 'officer');
  assert.equal(toPersonType(0.01), 'pedestrian');
});

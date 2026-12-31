/**
 * recognize.js — turns a cropped person into a MobileCLIP input, and its output into a type.
 *
 * MobileCLIP describes each person as a list of numbers (an embedding). A small trained
 * layer, model/officer-head.json, scores that list from 0 (pedestrian) to 1 (officer).
 */

const RECOGNIZER_SIZE   = 256;
const RECOGNIZER_MARGIN = '#777'; // fills the space beside the person, as in training
const MIN_OFFICER_SCORE = 0.6;

/** Where to draw a box so it fits a square without stretching: [x, y, w, h]. */
function fitInSquare([, , w, h], size) {
  const scale = size / Math.max(w, h);
  return [(size - w * scale) / 2, (size - h * scale) / 2, w * scale, h * scale];
}

/** RGBA bytes to the model's layout: all red, then all green, then all blue, from 0 to 1. */
function toModelInput(rgba) {
  const count = rgba.length / 4;
  const input = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    for (let channel = 0; channel < 3; channel++) {
      input[channel * count + i] = rgba[i * 4 + channel] / 255;
    }
  }
  return input;
}

/** @returns {number} 0 to 1 */
function officerScore(embedding, { weights, bias }) {
  if (embedding.length !== weights.length) {
    throw new Error(`Embedding length ${embedding.length} does not match weights length ${weights.length}`);
  }
  const length = Math.hypot(...embedding);
  const evidence = weights.reduce((sum, weight, i) => sum + weight * embedding[i] / length, bias);
  return 1 / (1 + Math.exp(-evidence));
}

/** @returns {'officer'|'pedestrian'|'unknown'} */
function toPersonType(score) {
  if (!Number.isFinite(score)) return 'unknown';
  return score >= MIN_OFFICER_SCORE ? 'officer' : 'pedestrian';
}

if (typeof module !== 'undefined') {
  module.exports = { fitInSquare, toModelInput, officerScore, toPersonType };
}

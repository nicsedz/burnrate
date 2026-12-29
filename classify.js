/**
 * classify.js — decides whether a detected vehicle is NYPD, by color.
 *
 * Takes a bounding box and a `sample(x, y, w, h)` function that returns that region of the
 * frame scaled to SAMPLE_SIZE × SAMPLE_SIZE RGBA pixels. Returns 'unknown' when there isn't
 * enough to go on; unknowns are never charged.
 */

const SAMPLE_SIZE = 20;

const MIN_VEHICLE_WIDTH     = 50;
const MIN_VEHICLE_HEIGHT    = 30;
const MIN_WHITE_RATIO       = 0.05;
const WHITE_BODY_RATIO      = 0.15;
const STRONG_STRIPE_RATIO   = 0.035;
const SPARSE_STRIPE_RATIO   = 0.015;
const STRIPE_THICKNESS      = 0.08;
// The lowest strips catch "NYPD POLICE" lettering on the rear bumper.
const STRIPE_CENTERS        = [0.20, 0.30, 0.40, 0.50, 0.60, 0.70, 0.79, 0.86];

const isWhite = (r, g, b) => r > 150 && g > 150 && b > 150;
// Door stripe (~0,82,165) and lettering (~0,100,200)
const isNypdBlue = (r, g, b) => b > 95 && b > r * 1.4 && b > g * 0.95 && b - g > 20 && r < 115;

/** Share of pixels (0–1) for which `matches(r, g, b)` is true. */
function pixelRatio(pixels, matches) {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (matches(pixels[i], pixels[i + 1], pixels[i + 2])) count++;
  }
  return count / (pixels.length / 4);
}

/** @returns {'vehicle'|'civilian_vehicle'|'unknown'} */
function classifyVehicle([x, y, w, h], sample) {
  if (w < MIN_VEHICLE_WIDTH || h < MIN_VEHICLE_HEIGHT) return 'unknown';

  // Mid-height band only: skips window glass above and wheels and shadow below.
  const whiteRatio = pixelRatio(sample(x + w * 0.12, y + h * 0.30, w * 0.76, h * 0.45), isWhite);
  if (whiteRatio < MIN_WHITE_RATIO) return 'civilian_vehicle';

  // The blue stripe or lettering crosses the vehicle, so some strip hits it at any angle.
  const stripeRatio = Math.max(...STRIPE_CENTERS.map(center => pixelRatio(
    sample(x + w * 0.05, y + h * (center - STRIPE_THICKNESS / 2), w * 0.90, Math.max(h * STRIPE_THICKNESS, 2)),
    isNypdBlue
  )));

  const isNypd = stripeRatio > STRONG_STRIPE_RATIO
    || (whiteRatio > WHITE_BODY_RATIO && stripeRatio > SPARSE_STRIPE_RATIO);
  return isNypd ? 'vehicle' : 'civilian_vehicle';
}

if (typeof module !== 'undefined') module.exports = { SAMPLE_SIZE, classifyVehicle };

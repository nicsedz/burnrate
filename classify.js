/**
 * classify.js — decides whether a detected person or vehicle is NYPD, by color.
 *
 * Both functions take a bounding box and a `sample(x, y, w, h)` function that returns
 * that region of the frame scaled to SAMPLE_SIZE × SAMPLE_SIZE RGBA pixels.
 * They return 'unknown' when there isn't enough to go on; unknowns are never charged.
 */

const SAMPLE_SIZE = 20;

const MIN_PERSON_PX         = 12;
const NAVY_UNIFORM_RATIO    = 0.20;
const DARK_UNIFORM_RATIO    = 0.35;
const MIN_BELT_CHECK_HEIGHT = 40;
const BELT_CONTRAST         = 22;
const BELT_EQUIPMENT_RATIO  = 0.06;

const MIN_VEHICLE_WIDTH     = 50;
const MIN_VEHICLE_HEIGHT    = 30;
const MIN_WHITE_RATIO       = 0.05;
const WHITE_BODY_RATIO      = 0.15;
const STRONG_STRIPE_RATIO   = 0.035;
const SPARSE_STRIPE_RATIO   = 0.015;
const STRIPE_THICKNESS      = 0.08;
// The lowest strips catch "NYPD POLICE" lettering on the rear bumper.
const STRIPE_CENTERS        = [0.20, 0.30, 0.40, 0.50, 0.60, 0.70, 0.79, 0.86];

const isNavy  = (r, g, b) => b > r * 1.4 && b > g * 1.2 && r < 90 && g < 110 && b > 55 && b < 210;
const isBlack = (r, g, b) => r < 75 && g < 75 && b < 75;
const isWhite = (r, g, b) => r > 150 && g > 150 && b > 150;
// Tan holster, silver hardware, or any notably bright item on a dark uniform
const isEquipment = (r, g, b) => (r > 110 && r > b * 1.6 && g > 70 && b < 110) || r + g + b > 300;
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

/** Standard deviation of brightness: high where mixed equipment breaks up a dark uniform. */
function brightnessContrast(pixels) {
  const n = pixels.length / 4;
  let sum = 0, sumOfSquares = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const brightness = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
    sum += brightness;
    sumOfSquares += brightness ** 2;
  }
  return Math.sqrt(Math.max(0, sumOfSquares / n - (sum / n) ** 2));
}

function hasUtilityBelt([x, y, w, h], sample) {
  const belt = sample(x + w * 0.10, y + h * 0.58, w * 0.80, Math.max(h * 0.14, 3));
  return brightnessContrast(belt) > BELT_CONTRAST
    || pixelRatio(belt, isEquipment) > BELT_EQUIPMENT_RATIO;
}

/** @returns {'officer'|'pedestrian'|'unknown'} */
function classifyPerson(bbox, sample) {
  const [x, y, w, h] = bbox;
  if (w < MIN_PERSON_PX || h < MIN_PERSON_PX) return 'unknown';
  // A box wider than it is tall is usually several people merged together or someone cut
  // off by the frame edge, so the "torso" region would be sampling something else.
  if (h < w) return 'unknown';

  const torso = sample(x + w * 0.20, y + h * 0.28, w * 0.60, h * 0.45);
  if (pixelRatio(torso, isNavy) > NAVY_UNIFORM_RATIO) return 'officer';

  // Plain dark clothing is common, so it also needs a visible utility belt.
  const isDark = (r, g, b) => isNavy(r, g, b) || isBlack(r, g, b);
  const isDarkOutfit = h > MIN_BELT_CHECK_HEIGHT && pixelRatio(torso, isDark) > DARK_UNIFORM_RATIO;
  return isDarkOutfit && hasUtilityBelt(bbox, sample) ? 'officer' : 'pedestrian';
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

if (typeof module !== 'undefined') module.exports = { SAMPLE_SIZE, classifyPerson, classifyVehicle };

/**
 * costs.js — NYPD cost constants and cost math
 *
 * Sources:
 *  - NYC FY2024 Adopted Budget (OMB), NYPD Agency Budget
 *  - Citizens Budget Commission: "NYPD Personnel Cost" (2023)
 *  - NYPD fleet budget approx $437M/yr, ~9,000 vehicles
 *
 * Methodology:
 *  Officer: avg total compensation is ~$113,000/yr for officers and ~$138,000/yr
 *  for sergeants. A camera can't read rank, so everyone is charged one blended rate
 *  (~15% supervisors), spread over a 2,080-hour paid work year.
 *    → $116,750 / 124,800 min ≈ $0.94/min
 *
 *  Vehicle: fleet budget spread over every vehicle and every minute of the year.
 *    → $437M / 9,000 vehicles / 525,600 min ≈ $0.09/min
 */

const OFFICER_COMPENSATION   = 113_000;
const SERGEANT_COMPENSATION  = 138_000;
const SUPERVISOR_SHARE       = 0.15;
const PAID_MINUTES_PER_YEAR  = 2_080 * 60;

const FLEET_BUDGET           = 437_000_000;
const FLEET_SIZE             = 9_000;
const MINUTES_PER_YEAR       = 365 * 24 * 60;

const MS_PER_MINUTE          = 60_000;

// Rounded to the cent so the rate shown on screen is exactly the rate charged.
const roundToCents = dollars => Math.round(dollars * 100) / 100;

const COSTS = {
  // Dollars per minute. Types not listed here cost nothing.
  perMinute: {
    officer: roundToCents(
      (OFFICER_COMPENSATION * (1 - SUPERVISOR_SHARE) + SERGEANT_COMPENSATION * SUPERVISOR_SHARE)
      / PAID_MINUTES_PER_YEAR
    ),
    vehicle: roundToCents(FLEET_BUDGET / FLEET_SIZE / MINUTES_PER_YEAR),
  },

  labels: {
    officer:          'NYPD OFFICER',
    vehicle:          'NYPD VEHICLE',
    pedestrian:       'PEDESTRIAN',
    civilian_vehicle: 'CIVILIAN VEHICLE',
  },

  colors: {
    officer:          { box: '#453CFF', text: '#f5f5f0' },
    vehicle:          { box: '#453CFF', text: '#f5f5f0' },
    pedestrian:       { box: '#FFFFFF', text: '#0a0a0a' },
    civilian_vehicle: { box: '#FFFFFF', text: '#0a0a0a' },
  },

  getCostPerMinute(type) {
    return this.perMinute[type] ?? 0;
  },

  /** Total dollars per minute for counts such as { officer: 2, vehicle: 1 }. */
  getCombinedRate(counts) {
    return Object.entries(counts)
      .reduce((sum, [type, count]) => sum + count * this.getCostPerMinute(type), 0);
  },

  /** New running total after `elapsedMs` at `ratePerMinute`. */
  accrue(total, ratePerMinute, elapsedMs) {
    return total + ratePerMinute * (elapsedMs / MS_PER_MINUTE);
  },
};

if (typeof module !== 'undefined') module.exports = COSTS;

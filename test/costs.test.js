const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const COSTS = require('../costs.js');

test('officer rate spreads blended compensation over on-duty minutes', () => {
  // 85% officers at $113k + 15% supervisors at $138k = $116,750 over 2,080 hours
  assert.equal(COSTS.getCostPerMinute('officer'), 0.94);
});

test('vehicle rate spreads the fleet budget over every minute of the year', () => {
  // $437M / 9,000 vehicles / 525,600 minutes
  assert.equal(COSTS.getCostPerMinute('vehicle'), 0.09);
});

test('people and cars that are not NYPD cost nothing', () => {
  assert.equal(COSTS.getCostPerMinute('pedestrian'), 0);
  assert.equal(COSTS.getCostPerMinute('civilian_vehicle'), 0);
});

test('combined rate multiplies each type by how many were seen', () => {
  assert.equal(COSTS.getCombinedRate({ officer: 2, vehicle: 1 }).toFixed(2), '1.97');
});

test('cost accrues by real elapsed time, not by number of ticks', () => {
  assert.equal(COSTS.accrue(10, 3, 60_000), 13);
  assert.equal(COSTS.accrue(10, 3, 5_000), 10.25);
});

test('rates printed on the page match the rates being charged', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').toLowerCase();
  for (const type of ['officer', 'vehicle']) {
    const printed = html.split(`$${COSTS.getCostPerMinute(type).toFixed(2)}/min`).length - 1;
    assert.equal(printed, 2, `${type} rate should appear on the splash and in the info drawer`);
  }
});

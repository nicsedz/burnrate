/**
 * costs.js — NYPD Cost Constants
 *
 * Sources:
 *  - NYC FY2024 Adopted Budget (OMB), NYPD Agency Budget
 *  - Citizens Budget Commission: "NYPD Personnel Cost" (2023)
 *  - NYPD Annual Report headcount: ~35,000 officers
 *  - NYPD fleet budget approx $437M/yr, ~9,000 vehicles
 *
 * Methodology:
 *  Officer: avg total compensation ~$113,000/yr (salary ~$72k + benefits ~$41k)
 *    → $113,000 / 52,560 minutes/yr = ~$2.15/min (rounded to $2.17 w/ overhead)
 *
 *  Sergeant: avg total compensation ~$138,000/yr (salary ~$90k + benefits)
 *    → $138,000 / 52,560 minutes/yr ≈ $2.63/min (rounded to $2.65)
 *
 *  Vehicle: $437M fleet budget / 9,000 vehicles / 525,600 min/yr ≈ $0.92/min
 *    → Conservative estimate used: $0.83/min (active patrol hours only)
 */

const COSTS = {
  // Cost per minute in dollars
  officer:   2.17,
  sergeant:  2.65,
  vehicle:   0.83,
  pedestrian: 0,

  // COCO-SSD class names we treat as persons (classified further client-side)
  officerClasses: new Set(['person']),

  // COCO-SSD class names we treat as NYPD vehicles
  vehicleClasses: new Set(['car', 'truck', 'bus', 'motorcycle']),

  // Minimum confidence threshold to draw a box (0–1)
  minConfidence: 0.45,

  labels: {
    officer:          'NYPD OFFICER',
    sergeant:         'NYPD SGT',
    pedestrian:       'PEDESTRIAN',
    civilian_vehicle: 'CIVILIAN VEHICLE',
    car:              'NYPD VEHICLE',
    truck:            'NYPD VEHICLE',
    bus:              'NYPD VEHICLE',
    motorcycle:       'NYPD VEHICLE',
  },

  colors: {
    officer:              '#453CFF',
    sergeant:             '#FF3C3C',
    pedestrian:           '#FFFFFF',
    civilian_vehicle:     '#FFFFFF',
    vehicle:              '#ffb800',
    officerText:          '#f5f5f0',
    sergeantText:         '#f5f5f0',
    pedestrianText:       '#0a0a0a',
    civilian_vehicleText: '#0a0a0a',
    vehicleText:          '#0a0a0a',
  },

  getCostPerMinute(type) {
    if (type === 'officer')    return this.officer;
    if (type === 'sergeant')   return this.sergeant;
    if (type === 'pedestrian' || type === 'civilian_vehicle') return 0;
    if (this.vehicleClasses.has(type)) return this.vehicle;
    return null;
  },

  getLabel(type) {
    return this.labels[type] || type.toUpperCase();
  },

  getBoxColor(type) {
    return this.colors[type] || this.colors.officer;
  },

  getTextColor(type) {
    return this.colors[type + 'Text'] || this.colors.officerText;
  },
};

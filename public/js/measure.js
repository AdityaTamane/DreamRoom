// Fit engine: body profile, scan -> measurements, size charts, fit reports.
import { CAT_OF, TYPE_DEFAULTS } from './data.js';

const r1 = v => Math.round(v * 10) / 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const BUILDS = {
  slim: { label: 'Slim', c: .94, w: .9, h: .95 },
  athletic: { label: 'Athletic', c: 1.05, w: .93, h: .98 },
  average: { label: 'Average', c: 1, w: 1, h: 1 },
  curvy: { label: 'Curvy', c: 1.02, w: .98, h: 1.08 },
  broad: { label: 'Broad / plus', c: 1.1, w: 1.16, h: 1.1 },
};

export const MEASURES = [
  { k: 'chest', label: 'Chest' }, { k: 'waist', label: 'Waist' }, { k: 'hip', label: 'Hip' },
  { k: 'shoulder', label: 'Shoulder' }, { k: 'torso', label: 'Torso' }, { k: 'inseam', label: 'Inseam' },
  { k: 'arm', label: 'Arm' }, { k: 'thigh', label: 'Thigh' },
];

export function priorProfile(height = 172, build = 'average') {
  const b = BUILDS[build] || BUILDS.average;
  const hip = r1(height * .58 * b.h);
  return {
    height, build,
    chest: r1(height * .555 * b.c), waist: r1(height * .485 * b.w), hip,
    shoulder: r1(height * .255 * Math.sqrt(b.c)), torso: r1(height * .297),
    inseam: r1(height * .455), arm: r1(height * .345), thigh: r1(hip * .58),
  };
}

export const DEFAULT_PROFILE = { ...priorProfile(172, 'average'), source: 'estimate' };

// ---------------------------------------------------------------- scanning
const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
const m3 = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z || 0) + (b.z || 0)) / 2 });
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** samples: [{world, lm}] from MediaPipe Pose. Uses ratios to stature (scale-free),
 *  calibrated by the user's real height, blended with anthropometric priors. */
export function computeFromScan(samples, height, build) {
  const prior = priorProfile(height, build);
  const b = BUILDS[build] || BUILDS.average;
  const R = { sh: [], hp: [], torso: [], leg: [], arm: [], tilt: [], hipTilt: [] };
  for (const { world: w, lm } of samples) {
    if (!w) continue;
    const eyeY = (w[2].y + w[5].y) / 2, heelY = (w[29].y + w[30].y) / 2;
    const stature = Math.abs(heelY - eyeY) / .936;
    if (stature < .5) continue;
    R.sh.push(d3(w[11], w[12]) / stature);
    R.hp.push(d3(w[23], w[24]) / stature);
    R.torso.push(d3(m3(w[11], w[12]), m3(w[23], w[24])) / stature);
    R.leg.push((d3(w[23], w[25]) + d3(w[25], w[27]) + d3(w[24], w[26]) + d3(w[26], w[28])) / 2 / stature);
    R.arm.push((d3(w[11], w[13]) + d3(w[13], w[15]) + d3(w[12], w[14]) + d3(w[14], w[16])) / 2 / stature);
    if (lm) {
      R.tilt.push(Math.atan2(lm[11].y - lm[12].y, lm[11].x - lm[12].x));
      R.hipTilt.push(Math.atan2(lm[23].y - lm[24].y, lm[23].x - lm[24].x));
    }
  }
  if (!R.sh.length) return null;
  const H = height;
  const near = (v, p, k) => clamp(v * k + p * (1 - k), p * .78, p * 1.25);
  const shoulder = near(median(R.sh) * H * 1.17, prior.shoulder, .65);
  const chest = near(shoulder * 2.2 * b.c, prior.chest, .55);
  const hip = near(median(R.hp) * H * 4.5 * b.h, prior.hip, .5);
  const waist = near((chest + hip) / 2 * .87 * (b.w / ((b.c + b.h) / 2)), prior.waist, .5);
  const torso = near(median(R.torso) * H, prior.torso, .75);
  const inseam = near(median(R.leg) * H * .9, prior.inseam, .7);
  const arm = near(median(R.arm) * H, prior.arm, .7);
  const cv = arr => { const m = arr.reduce((s, v) => s + v, 0) / arr.length; const sd = Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length); return m ? sd / m : 1; };
  const quality = samples.length < 3 ? 72 : Math.round(clamp(100 - (cv(R.sh) + cv(R.hp) + cv(R.torso)) * 260, 45, 99));
  const deg = a => { let d = a * 180 / Math.PI; if (d > 90) d -= 180; if (d < -90) d += 180; return d; };
  return {
    height: H, build,
    chest: r1(chest), waist: r1(waist), hip: r1(hip), shoulder: r1(shoulder), torso: r1(torso),
    inseam: r1(inseam), arm: r1(arm), thigh: r1(hip * .58),
    quality, frames: samples.length,
    shoulderTilt: R.tilt.length ? r1(deg(median(R.tilt))) : 0,
    hipTilt: R.hipTilt.length ? r1(deg(median(R.hipTilt))) : 0,
    legRatio: r1(median(R.leg) * 100),
  };
}

export function bodyShape(p) {
  const c = p.chest, w = p.waist, h = p.hip;
  if (h - c > 6 && h - w > 18) return 'Pear';
  if (c - h > 6 && c - w > 14) return 'Inverted triangle';
  if (Math.abs(c - h) <= 6 && Math.min(c, h) - w >= 18) return 'Hourglass';
  if (w >= Math.min(c, h) - 6) return 'Apple / straight';
  return 'Rectangle';
}

// ---------------------------------------------------------------- size charts
export const SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
export const PANT_SIZES = ['28', '30', '32', '34', '36', '38'];
const BODY_TOP = { chest: [84, 90, 96, 102, 108, 114], waist: [70, 76, 82, 88, 94, 100], hip: [88, 94, 100, 106, 112, 118], shoulder: [40.4, 42, 43.6, 45.2, 46.8, 48.4] };
const BODY_PANT = { waist: [72, 77, 82, 87, 92, 97], hip: [90, 95, 100, 105, 110, 115] };
export const FIT_EASE = { slim: .05, regular: .10, relaxed: .17, oversized: .28 };
const SHOULDER_FIT = { slim: 1, regular: 1.01, relaxed: 1.05, oversized: 1.14 };
const LEN = { tee: 66, polo: 67, shirt: 72, hoodie: 65, sweater: 64, jacket: 63, kurta: 100, dress: 92 };
const IDEAL_LEN = { tee: 1.36, polo: 1.36, shirt: 1.45, hoodie: 1.3, sweater: 1.3, jacket: 1.28 };

const chartCache = new Map();
export function sizeChart(p) {
  if (chartCache.has(p.id)) return chartCache.get(p.id);
  const e = FIT_EASE[p.fit] ?? .1;
  const cat = CAT_OF[p.type];
  let rows;
  if (cat === 'bottom' && p.type !== 'skirt') {
    const we = p.stretch > 10 ? -.01 : .01;
    rows = PANT_SIZES.map((s, i) => ({
      size: s,
      waist: r1(BODY_PANT.waist[i] * (1 + we)), hip: r1(BODY_PANT.hip[i] * (1 + e * .8)),
      thigh: r1(BODY_PANT.hip[i] * .58 * (1 + e * 1.3)), inseam: p.type === 'shorts' ? 18 : (p.inseam || 78), rise: r1(24 + i * .6),
      target: { waist: we, hip: e * .8, thigh: e * 1.3 },
    }));
  } else if (p.type === 'skirt') {
    rows = SIZES.map((s, i) => ({ size: s, waist: r1(BODY_TOP.waist[i] * 1.01), hip: r1(BODY_TOP.hip[i] * (1 + e)), length: p.length || 60, target: { waist: .01, hip: e } }));
  } else {
    const dress = p.type === 'dress';
    const we = dress ? e * .4 : (TYPE_DEFAULTS[p.type]?.fitted ? e * .9 : e * 1.15);
    const he = dress ? e * 1.6 : e * .9;
    const sf = SHOULDER_FIT[p.fit] ?? 1;
    rows = SIZES.map((s, i) => ({
      size: s,
      chest: r1(BODY_TOP.chest[i] * (1 + e)), waist: r1(BODY_TOP.waist[i] * (1 + we)), hip: r1(BODY_TOP.hip[i] * (1 + he)),
      shoulder: r1(BODY_TOP.shoulder[i] * sf), length: r1((LEN[p.type] || 68) + i * 1.6),
      target: { chest: e, waist: we, hip: he, shoulder: sf - 1 },
    }));
  }
  chartCache.set(p.id, rows);
  return rows;
}

export const sizesFor = p => sizeChart(p).map(r => r.size);

function idealLength(p, pr) {
  if (p.type === 'kurta') return pr.height * .6;
  if (p.type === 'dress') return pr.height * .55;
  return pr.torso * (IDEAL_LEN[p.type] || 1.36);
}

const VERDICT_TEXT = { tight: 'Tight', snug: 'Snug', ideal: 'Ideal', loose: 'Loose', short: 'Short', long: 'Long' };
export const verdictText = v => VERDICT_TEXT[v] || v;

/** Ease per zone, verdicts and an overall score for one product+size against a body. */
export function fitReport(p, size, pr) {
  const chart = sizeChart(p);
  const row = chart.find(r => r.size === size) || chart[Math.floor(chart.length / 2)];
  const zones = [];
  // stretch fabrics can sit below body measurement without feeling tight
  const give = Math.min((p.stretch || 0) / 100 * .25, .045);
  const tightAt = -.015 - give;
  const circ = (k, label, body, w = 1) => {
    if (row[k] == null || !body) return;
    const ease = row[k] / body - 1, target = row.target[k] ?? .08, dev = ease - target;
    const verdict = ease < tightAt ? 'tight' : dev < -.045 - give ? 'snug' : dev > .075 ? 'loose' : 'ideal';
    zones.push({ k, label, garment: row[k], body: r1(body), ease, target, dev, verdict, w });
  };
  const lenZone = (k, label, ideal) => {
    if (row[k] == null) return;
    const diff = row[k] - ideal;
    zones.push({ k, label, garment: row[k], body: r1(ideal), diff, verdict: diff < -4 ? 'short' : diff > 5 ? 'long' : 'ideal', w: .5, length: true });
  };
  const cat = CAT_OF[p.type];
  if (cat === 'bottom' && p.type !== 'skirt') {
    circ('waist', 'Waist', pr.waist, 1.4); circ('hip', 'Hip', pr.hip, 1); circ('thigh', 'Thigh', pr.thigh || pr.hip * .58, .7);
    if (p.type !== 'shorts') lenZone('inseam', 'Inseam', pr.inseam);
  } else if (p.type === 'skirt') {
    circ('waist', 'Waist', pr.waist, 1.4); circ('hip', 'Hip', pr.hip, 1);
  } else {
    circ('shoulder', 'Shoulder', pr.shoulder, .8); circ('chest', 'Chest', pr.chest, 1.4); circ('waist', 'Waist', pr.waist, p.type === 'dress' || p.type === 'kurta' ? 1 : .5); circ('hip', p.type === 'dress' ? 'Hip' : 'Hem', pr.hip, .6);
    lenZone('length', 'Length', idealLength(p, pr));
  }
  let score = 0;
  for (const z of zones) {
    if (z.length) score += Math.abs(z.diff) / 50 * z.w;
    else score += Math.abs(z.dev) * z.w + (z.ease < tightAt ? (tightAt - z.ease) * 6 * z.w : 0);
  }
  const match = Math.round(clamp(100 - score * 85, 40, 99));
  return { size: row.size, row, zones, score, match };
}

export function recommend(p, pr) {
  let best = null;
  for (const s of sizesFor(p)) { const r = fitReport(p, s, pr); if (!best || r.score < best.score) best = r; }
  return best;
}

/** Rendering hints derived from a fit report (how much the garment stands off the body). */
export function easeForRender(report, pr) {
  const g = k => report.zones.find(z => z.k === k);
  const e = k => (g(k) && !g(k).length ? g(k).ease : undefined);
  return { chest: e('chest'), waist: e('waist'), hip: e('hip'), shoulder: e('shoulder'), thigh: e('thigh') };
}

// Rendering engine: body frames from pose landmarks, procedural garments that
// follow the body, mesh-warped imported garments, avatar, HUD and fit heatmap.
import { DEFAULT_PROFILE } from './measure.js';

// ---------------------------------------------------------------- vector math
export const V = (x, y) => ({ x, y });
const add = (a, b) => V(a.x + b.x, a.y + b.y);
const sub = (a, b) => V(a.x - b.x, a.y - b.y);
const mul = (a, s) => V(a.x * s, a.y * s);
const len = a => Math.hypot(a.x, a.y);
const norm = a => { const l = Math.hypot(a.x, a.y) || 1; return V(a.x / l, a.y / l); };
const lerp = (a, b, t) => V(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
const mid = (a, b) => lerp(a, b, .5);
const perp = a => V(-a.y, a.x);
const dot = (a, b) => a.x * b.x + a.y * b.y;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerpN = (a, b, t) => a + (b - a) * t;

// ---------------------------------------------------------------- colour
function hexRgb(h) { h = String(h).replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); const n = parseInt(h, 16) || 0; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
export function shade(h, a) { const [r, g, b] = hexRgb(h); const f = a < 0 ? 0 : 255, t = Math.abs(a); return `rgb(${Math.round(r + (f - r) * t)},${Math.round(g + (f - g) * t)},${Math.round(b + (f - b) * t)})`; }
export function rgba(h, al) { const [r, g, b] = hexRgb(h); return `rgba(${r},${g},${b},${al})`; }
const luma = h => { const [r, g, b] = hexRgb(h); return (r * .299 + g * .587 + b * .114) / 255; };
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------------------------------------------------------------- body frame
export function makeFrame(lm, W, H, profile) {
  const pr = profile || DEFAULT_PROFILE;
  const p = i => V(lm[i].x * W, lm[i].y * H);
  const F = { W, H, lm, LS: p(11), RS: p(12), LE: p(13), RE: p(14), LW: p(15), RW: p(16), LH: p(23), RH: p(24), LK: p(25), RK: p(26), LA: p(27), RA: p(28), NO: p(0), LEar: p(7), REar: p(8) };
  F.SC = mid(F.LS, F.RS); F.HC = mid(F.LH, F.RH);
  F.uS = norm(sub(F.LS, F.RS));
  const uh = sub(F.LH, F.RH);
  F.uH = len(uh) < 2 ? F.uS : norm(uh);
  if (dot(F.uS, F.uH) < 0) F.uH = mul(F.uH, -1);
  F.torsoPx = Math.max(8, len(sub(F.HC, F.SC)));
  F.d = norm(sub(F.HC, F.SC));
  F.shHalf = Math.max(len(sub(F.LS, F.RS)) / 2, F.torsoPx * .18);
  F.hipHalfLm = Math.max(len(uh) / 2, F.shHalf * .45);
  F.torsoCm = pr.torso; F.inseamCm = pr.inseam; F.pxPerCm = F.torsoPx / pr.torso;
  const lc = F.shHalf * .93, lh = F.hipHalfLm * 1.62, lw = (lc + lh) / 2 * .9;
  if (!profile) F.body = { chest: lc, waist: lw, hip: lh };
  else { const k = F.pxPerCm; F.body = { chest: (lc + pr.chest / 6.1 * k) / 2, waist: (lw + pr.waist / 6.3 * k) / 2, hip: (lh + pr.hip / 6.1 * k) / 2 }; }
  F.legHalf = F.body.hip * .56;
  F.at = (t, a) => {
    const c = t <= 1 ? lerp(F.SC, F.HC, t) : add(F.HC, mul(F.d, (t - 1) * F.torsoPx));
    return add(c, mul(norm(lerp(F.uS, F.uH, clamp(t, 0, 1))), a));
  };
  F.uAt = t => norm(lerp(F.uS, F.uH, clamp(t, 0, 1)));
  F.bodyHalf = t => t <= 0 ? F.shHalf : t <= .3 ? lerpN(F.shHalf, F.body.chest, t / .3) : t <= .7 ? lerpN(F.body.chest, F.body.waist, (t - .3) / .4) : t <= 1 ? lerpN(F.body.waist, F.body.hip, (t - .7) / .3) : F.body.hip;
  const limb = (A, B, C) => {
    const d1 = norm(sub(B, A)), d2 = norm(sub(C, B));
    return {
      pt: s => s <= 1 ? lerp(A, B, s) : add(B, mul(sub(C, B), s - 1)),
      dir: s => { if (Math.abs(s - 1) < .2) return norm(lerp(d1, d2, clamp((s - .8) / .4, 0, 1))); return s < 1 ? d1 : d2; },
    };
  };
  F.arm = { 1: limb(F.LS, F.LE, F.LW), '-1': limb(F.RS, F.RE, F.RW) };
  F.legs = { 1: limb(F.LH, F.LK, F.LA), '-1': limb(F.RH, F.RK, F.RA) };
  F.armOut = (side, dir) => { const n = perp(dir); const ref = sub(mul(F.uS, side), mul(F.d, .6)); return dot(n, ref) < 0 ? mul(n, -1) : n; };
  F.legOut = (side, dir) => { const n = perp(dir); return dot(n, mul(F.uH, side)) < 0 ? mul(n, -1) : n; };
  F.vis = i => lm[i].visibility ?? 1;
  return F;
}

function smooth(P, pts) {
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    P.bezierCurveTo(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6, p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6, p2.x, p2.y);
  }
}
const polyPath = pts => { const P = new Path2D(); P.moveTo(pts[0].x, pts[0].y); for (const q of pts.slice(1)) P.lineTo(q.x, q.y); P.closePath(); return P; };
const quadAt = (F, t0, t1, R) => polyPath([F.at(t0, -R), F.at(t0, R), F.at(t1, R), F.at(t1, -R)]);

// ---------------------------------------------------------------- fabric tiles
const tiles = new Map();
export const TILE_KINDS = new Set(['stripes', 'pinstripe', 'check', 'denim', 'heather', 'floral', 'motif', 'knit', 'linen']);
export function fabricTile(kind, color, accent) { return tile(kind, color, accent); }
function tile(kind, color, accent) {
  const key = kind + color + accent;
  if (tiles.has(key)) return tiles.get(key);
  const N = 64, c = document.createElement('canvas'); c.width = c.height = N;
  const x = c.getContext('2d'), rnd = rng(kind.length * 977 + 13);
  const light = luma(color) > .55;
  switch (kind) {
    case 'stripes': x.fillStyle = accent; x.fillRect(0, 0, N, N * .34); break;
    case 'pinstripe': x.fillStyle = accent; x.globalAlpha = .75; x.fillRect(0, 0, 2, N); x.globalAlpha = .35; x.fillRect(N / 2, 0, 1, N); break;
    case 'check':
      x.fillStyle = accent; x.globalAlpha = .55; x.fillRect(0, 0, N / 2, N); x.fillRect(0, 0, N, N / 2);
      x.globalAlpha = .45; x.fillRect(0, 0, N / 2, N / 2);
      x.globalAlpha = .18; x.fillStyle = '#fff'; x.fillRect(N * .74, 0, 2, N); x.fillRect(0, N * .74, N, 2); break;
    case 'denim':
      for (let i = -N; i < N * 2; i += 4) { x.strokeStyle = `rgba(255,255,255,${.05 + rnd() * .06})`; x.lineWidth = 1.2; x.beginPath(); x.moveTo(i, 0); x.lineTo(i + N / 2, N); x.stroke(); }
      for (let i = 0; i < 260; i++) { x.fillStyle = rnd() < .5 ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.14)'; x.fillRect(rnd() * N, rnd() * N, 1.4, 1.4); } break;
    case 'heather': for (let i = 0; i < 700; i++) { x.fillStyle = rnd() < .5 ? 'rgba(255,255,255,.10)' : 'rgba(0,0,0,.12)'; x.fillRect(rnd() * N, rnd() * N, 2.2, 1); } break;
    case 'knit': for (let i = 0; i < N; i += 4) { x.fillStyle = light ? 'rgba(0,0,0,.05)' : 'rgba(255,255,255,.04)'; x.fillRect(i, 0, 1.5, N); } break;
    case 'linen':
      for (let i = 0; i < 90; i++) { const y = rnd() * N; x.fillStyle = rnd() < .5 ? 'rgba(255,255,255,.10)' : 'rgba(0,0,0,.08)'; x.fillRect(0, y, N, .8 + rnd()); }
      for (let i = 0; i < 40; i++) { x.fillStyle = 'rgba(0,0,0,.05)'; x.fillRect(rnd() * N, 0, .8, N); } break;
    case 'floral':
      for (let k = 0; k < 4; k++) {
        const fx = rnd() * N, fy = rnd() * N, r = 4 + rnd() * 4;
        for (const [ox, oy] of [[0, 0], [N, 0], [-N, 0], [0, N], [0, -N], [N, N], [-N, -N], [N, -N], [-N, N]]) {
          x.fillStyle = 'rgba(70,120,70,.65)'; x.beginPath(); x.ellipse(fx + ox + r * 1.4, fy + oy + r * .8, r * .9, r * .35, .6, 0, 7); x.fill();
          x.fillStyle = accent; for (let p = 0; p < 5; p++) { const a = p / 5 * Math.PI * 2; x.beginPath(); x.arc(fx + ox + Math.cos(a) * r * .7, fy + oy + Math.sin(a) * r * .7, r * .55, 0, 7); x.fill(); }
          x.fillStyle = '#f6d36b'; x.beginPath(); x.arc(fx + ox, fy + oy, r * .35, 0, 7); x.fill();
        }
      } break;
    case 'motif':
      for (const [mx, my] of [[16, 16], [48, 48]]) {
        x.fillStyle = accent; x.globalAlpha = .85;
        x.beginPath(); x.moveTo(mx, my - 9); x.bezierCurveTo(mx + 9, my - 4, mx + 6, my + 8, mx, my + 8); x.bezierCurveTo(mx - 7, my + 8, mx - 6, my - 1, mx, my - 9); x.fill();
        x.globalAlpha = 1; x.fillStyle = shade(color, -.25); x.beginPath(); x.arc(mx, my + 2, 2.4, 0, 7); x.fill();
        x.fillStyle = accent; for (let p = 0; p < 6; p++) { const a = p / 6 * Math.PI * 2; x.beginPath(); x.arc(mx + 16 + Math.cos(a) * 4, my + 16 + Math.sin(a) * 4, 1.2, 0, 7); x.fill(); }
      } break;
  }
  tiles.set(key, c);
  return c;
}
const TILE_SCALE = { stripes: .2, pinstripe: .09, check: .32, denim: .05, heather: .06, knit: .05, linen: .06, floral: .3, motif: .26 };

export function swatchCanvas(g, size = 240) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const x = c.getContext('2d'); x.fillStyle = g.color; x.fillRect(0, 0, size, size);
  if (TILE_KINDS.has(g.pattern)) { x.fillStyle = x.createPattern(tile(g.pattern, g.color, g.accent || shade(g.color, -.4)), 'repeat'); x.fillRect(0, 0, size, size); }
  const gr = x.createRadialGradient(size * .3, size * .25, 10, size / 2, size / 2, size * .75);
  gr.addColorStop(0, 'rgba(255,255,255,.18)'); gr.addColorStop(1, 'rgba(0,0,0,.35)'); x.fillStyle = gr; x.fillRect(0, 0, size, size);
  return c;
}

// ---------------------------------------------------------------- painting
function paint(ctx, F, path, g, axA, axB, R, shadow = true) {
  const accent = g.accent || shade(g.color, -.4);
  // cheap offset shadow (shadowBlur is one of the most expensive canvas operations)
  if (shadow) { ctx.save(); ctx.translate(F.torsoPx * .008, F.torsoPx * .018); ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fill(path); ctx.restore(); }
  ctx.save(); ctx.clip(path);
  ctx.fillStyle = g.color; ctx.fill(path);
  if (TILE_KINDS.has(g.pattern)) {
    const pat = ctx.createPattern(tile(g.pattern, g.color, accent), 'repeat');
    const s = F.torsoPx * (TILE_SCALE[g.pattern] || .1) / 64;
    const ang = Math.atan2(F.uS.y, F.uS.x) * 180 / Math.PI;
    pat.setTransform(new DOMMatrix().translateSelf(F.SC.x, F.SC.y).rotateSelf(ang).scaleSelf(s, s));
    ctx.fillStyle = pat; ctx.fill(path);
  }
  if (g.pattern === 'colorblock') { ctx.fillStyle = accent; ctx.fill(quadAt(F, .56, 4, F.torsoPx * 3)); ctx.fillStyle = rgba('#ffffff', .5); ctx.fill(quadAt(F, .55, .565, F.torsoPx * 3)); }
  // cylindrical shading across the axis
  const m = mid(axA, axB), n = norm(perp(sub(axB, axA)));
  const a = add(m, mul(n, -R)), b = add(m, mul(n, R));
  const gr = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  gr.addColorStop(0, 'rgba(0,0,0,.42)'); gr.addColorStop(.18, 'rgba(0,0,0,.10)'); gr.addColorStop(.42, 'rgba(255,255,255,.10)');
  gr.addColorStop(.6, 'rgba(255,255,255,.03)'); gr.addColorStop(.85, 'rgba(0,0,0,.14)'); gr.addColorStop(1, 'rgba(0,0,0,.45)');
  ctx.fillStyle = gr; ctx.fill(path);
  const gv = ctx.createLinearGradient(axA.x, axA.y, axB.x, axB.y);
  gv.addColorStop(0, 'rgba(255,255,255,.07)'); gv.addColorStop(1, 'rgba(0,0,0,.16)');
  ctx.fillStyle = gv; ctx.fill(path);
  ctx.restore();
  ctx.save(); ctx.strokeStyle = rgba(g.color, 1); ctx.globalAlpha = .9; ctx.strokeStyle = shade(g.color, -.45); ctx.lineWidth = Math.max(1, F.torsoPx * .006); ctx.stroke(path); ctx.restore();
}

const easeMul = e => 1 + clamp(e ?? .1, -.1, .6) * .85;
const ovOf = g => g.fit === 'oversized' ? 1 : g.fit === 'relaxed' ? .4 : 0;

// ---------------------------------------------------------------- tops & dresses
function topGeo(F, g) {
  const ov = ovOf(g);
  const sleeveless = g.sleeve === 'none';
  const neckT = -.15, shT = -.06 + ov * .07;
  const shA = F.shHalf * (sleeveless ? .8 : (1.07 + ov * .14)) * Math.sqrt(easeMul(g.ease.shoulder ?? 0));
  const neckA = F.shHalf * (g.neck === 'scoop' ? .5 : g.neck === 'v' ? .38 : .33);
  const pad = F.torsoPx * .012;
  const chestA = F.body.chest * easeMul(g.ease.chest) + pad;
  let waistA = F.body.waist * easeMul(g.ease.waist) + pad;
  const hipA = F.body.hip * easeMul(g.ease.hip) + pad;
  if (!g.fitted) waistA = Math.max(waistA, (chestA + hipA) / 2 * .97);
  const hemT = neckT + g.lengthCm / F.torsoCm;
  const flare = g.flare || 0;
  const w = t => t <= .3 ? lerpN(shA * .97, chestA, clamp((t - shT) / (.3 - shT), 0, 1)) : t <= .7 ? lerpN(chestA, waistA, (t - .3) / .4) : t <= 1 ? lerpN(waistA, hipA, (t - .7) / .3) : hipA * (1 + flare * (t - 1));
  const ts = [.3, .5, .7, .85, 1, 1.2, 1.45, 1.7, 2, 2.4, 2.8, 3.2].filter(t => t < hemT - .05); ts.push(hemT);
  const L = ts.map(t => F.at(t, w(t))), R = ts.map(t => F.at(t, -w(t)));
  const shL = F.at(shT, shA), shR = F.at(shT, -shA), nkL = F.at(neckT, neckA), nkR = F.at(neckT, -neckA);
  const P = new Path2D();
  P.moveTo(nkL.x, nkL.y);
  let c = F.at(neckT + .02, (neckA + shA) / 2); P.quadraticCurveTo(c.x, c.y, shL.x, shL.y);
  c = F.at((shT + .3) / 2, Math.max(shA, w(.3)) * 1.01); P.quadraticCurveTo(c.x, c.y, L[0].x, L[0].y);
  smooth(P, L);
  const hc = F.at(hemT + (g.hemCurve ?? .04), 0); P.quadraticCurveTo(hc.x, hc.y, R[R.length - 1].x, R[R.length - 1].y);
  smooth(P, [...R].reverse());
  c = F.at((shT + .3) / 2, -Math.max(shA, w(.3)) * 1.01); P.quadraticCurveTo(c.x, c.y, shR.x, shR.y);
  c = F.at(neckT + .02, -(neckA + shA) / 2); P.quadraticCurveTo(c.x, c.y, nkR.x, nkR.y);
  const neck = new Path2D(); neck.moveTo(nkR.x, nkR.y);
  let vPt = null;
  if (g.neck === 'v') { vPt = F.at(neckT + .36, 0); P.lineTo(vPt.x, vPt.y); P.lineTo(nkL.x, nkL.y); neck.lineTo(vPt.x, vPt.y); neck.lineTo(nkL.x, nkL.y); }
  else { const dip = { crew: .3, collar: .2, mandarin: .22, hood: .26, scoop: .62, zip: .2 }[g.neck] ?? .3; const q = F.at(neckT + dip, 0); P.quadraticCurveTo(q.x, q.y, nkL.x, nkL.y); neck.quadraticCurveTo(q.x, q.y, nkL.x, nkL.y); }
  P.closePath();
  return { path: P, neck, vPt, shL, shR, nkL, nkR, armL: L[0], armR: R[0], hemT, neckT, shT, neckA, shA, w, kind: 'top' };
}

function sleeveGeo(F, g, geo, side) {
  const A = F.arm[side], S = A.pt(0), E = A.pt(1);
  const ov = ovOf(g);
  const base = Math.max(F.torsoPx * .1, F.shHalf * .26) * (1 + ov * .35) * Math.sqrt(easeMul(g.ease.chest));
  const seam = side > 0 ? geo.shL : geo.shR, pit = side > 0 ? geo.armL : geo.armR;
  const P = new Path2D(); P.moveTo(seam.x, seam.y);
  if (g.sleeve === 'short') {
    const f = .42 + ov * .3, end = A.pt(f), n = F.armOut(side, A.dir(f / 2)), w = base * .92;
    const o = add(end, mul(n, w)), i = add(end, mul(n, -w * .95));
    P.lineTo(o.x, o.y); P.lineTo(i.x, i.y); P.lineTo(pit.x, pit.y); P.closePath();
    return { path: P, axA: S, axB: end, cuff: [o, i], R: base * 1.1 };
  }
  const sEnd = g.sleeve === 'threeq' ? 1.55 : 2.04, end = A.pt(sEnd);
  const nE = F.armOut(side, A.dir(1)), nW = F.armOut(side, A.dir(1.6));
  const wE = base * .8, wW = base * (g.cuffW ?? .58);
  const eo = add(E, mul(nE, wE)), ei = add(E, mul(nE, -wE)), wo = add(end, mul(nW, wW)), wi = add(end, mul(nW, -wW));
  P.lineTo(eo.x, eo.y); P.lineTo(wo.x, wo.y); P.lineTo(wi.x, wi.y); P.lineTo(ei.x, ei.y); P.lineTo(pit.x, pit.y); P.closePath();
  return { path: P, axA: S, axB: end, cuff: [wo, wi], R: base * 1.1, elbow: [eo, ei] };
}

function drawHood(ctx, F, g, geo) {
  const t = geo.neckT, a = geo.neckA;
  const P = new Path2D();
  // a lowered hood: a thick roll of fabric around the back of the neck
  let p = F.at(t + .08, a * 1.9); P.moveTo(p.x, p.y);
  let c = F.at(t - .13, a * 1.9), e = F.at(t - .1, 0); P.quadraticCurveTo(c.x, c.y, e.x, e.y);
  c = F.at(t - .13, -a * 1.9); e = F.at(t + .08, -a * 1.9); P.quadraticCurveTo(c.x, c.y, e.x, e.y);
  c = F.at(t + .14, 0); P.quadraticCurveTo(c.x, c.y, p.x, p.y);
  paint(ctx, F, P, { ...g, color: shade(g.color, -.12), pattern: g.pattern === 'colorblock' ? 'solid' : g.pattern }, F.at(t - .12, 0), F.at(t + .08, 0), a * 1.9);
  ctx.save(); ctx.strokeStyle = shade(g.color, -.5); ctx.lineWidth = F.torsoPx * .012; ctx.beginPath();
  p = F.at(t + .03, a * 1.35); ctx.moveTo(p.x, p.y); c = F.at(t - .06, 0); e = F.at(t + .03, -a * 1.35); ctx.quadraticCurveTo(c.x, c.y, e.x, e.y); ctx.stroke(); ctx.restore();
}

function stitch(ctx, F, color, dash = true) {
  ctx.strokeStyle = color; ctx.lineWidth = Math.max(.8, F.torsoPx * .006); ctx.setLineDash(dash ? [F.torsoPx * .018, F.torsoPx * .012] : []);
}
function button(ctx, F, p, color, r = .016) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(1.5, F.torsoPx * r), 0, 7); ctx.fill(); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(.6, F.torsoPx * r * .35), 0, 7); ctx.fill(); }

function collar(ctx, F, g, geo, size = 1) {
  const { neckT: t, neckA: a } = geo;
  const col = shade(g.color, g.type === 'polo' ? -.05 : .06);
  for (const s of [1, -1]) {
    const P = polyPath([F.at(t, a * s * 1.02), F.at(t + .03 * size, a * s * .08), F.at(t + .19 * size, a * s * .36), F.at(t + .08 * size, a * s * 1.3)]);
    paint(ctx, F, P, { ...g, color: col }, F.at(t, a * s), F.at(t + .16, a * s * .5), a * .7, false);
  }
}

function graphic(ctx, F, g) {
  const c = F.at(.3, 0), s = F.torsoPx * .2, ang = Math.atan2(F.uS.y, F.uS.x);
  ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(ang);
  ctx.strokeStyle = g.accent; ctx.lineWidth = s * .07;
  ctx.beginPath(); ctx.moveTo(0, -s * .55); ctx.lineTo(s * .5, s * .3); ctx.lineTo(-s * .5, s * .3); ctx.closePath(); ctx.stroke();
  ctx.fillStyle = g.accent; ctx.font = `800 ${s * .26}px Inter, sans-serif`; ctx.textAlign = 'center';
  ctx.fillText(g.graphic, 0, s * .72);
  ctx.restore();
}

function topDetails(ctx, F, g, geo) {
  const { neckT: t, hemT, w } = geo;
  const dark = shade(g.color, -.38), light = shade(g.color, .3), lw = Math.max(1, F.torsoPx * .008);
  ctx.save(); ctx.clip(geo.path);
  // folds
  ctx.lineCap = 'round';
  for (const s of [1, -1]) {
    ctx.strokeStyle = 'rgba(0,0,0,.16)'; ctx.lineWidth = F.torsoPx * .012;
    const a0 = F.at(.32, s * w(.32) * .95), a1 = F.at(.46, s * w(.46) * .55), ac = F.at(.42, s * w(.42) * .9);
    ctx.beginPath(); ctx.moveTo(a0.x, a0.y); ctx.quadraticCurveTo(ac.x, ac.y, a1.x, a1.y); ctx.stroke();
  }
  if ((g.ease.chest ?? .1) < -.012) {
    ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = F.torsoPx * .01;
    for (let k = 0; k < 4; k++) { const tt = .2 + k * .07, A = F.at(tt, -w(tt) * .85), B = F.at(tt + .03, w(tt) * .85), C = F.at(tt + .1, 0); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.quadraticCurveTo(C.x, C.y, B.x, B.y); ctx.stroke(); }
  }
  if ((g.ease.waist ?? 0) > .14 || g.flare > .2) {
    for (const k of [-.55, -.2, .25, .6]) {
      const A = F.at(.75, w(.75) * k), B = F.at(hemT - .02, w(hemT) * k * 1.05);
      ctx.strokeStyle = 'rgba(0,0,0,.13)'; ctx.lineWidth = F.torsoPx * .016; ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.06)'; ctx.lineWidth = F.torsoPx * .01; ctx.beginPath(); ctx.moveTo(A.x + 3, A.y); ctx.lineTo(B.x + 3, B.y); ctx.stroke();
    }
  }
  // hem band
  if (g.type === 'hoodie' || g.type === 'sweater' || g.style === 'bomber') { ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fill(quadAt(F, hemT - .08, hemT + .2, F.torsoPx * 3)); for (let k = -10; k <= 10; k++) { const A = F.at(hemT - .08, w(hemT) * k / 10), B = F.at(hemT + .02, w(hemT) * k / 10); ctx.strokeStyle = 'rgba(0,0,0,.18)'; ctx.lineWidth = lw * .7; ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); } }
  ctx.restore();

  ctx.save();
  switch (g.type) {
    case 'tee': case 'sweater':
      ctx.strokeStyle = shade(g.color, -.15); ctx.lineWidth = F.torsoPx * (g.fit === 'oversized' ? .035 : .024); ctx.stroke(geo.neck);
      if (g.graphic) graphic(ctx, F, g);
      break;
    case 'polo': {
      collar(ctx, F, g, geo, .85);
      const A = F.at(t + .08, 0), B = F.at(t + .34, 0);
      stitch(ctx, F, dark, false); ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
      button(ctx, F, F.at(t + .16, 0), light); button(ctx, F, F.at(t + .27, 0), light);
      break;
    }
    case 'shirt': {
      ctx.save(); ctx.clip(geo.path);
      stitch(ctx, F, dark, false); ctx.lineWidth = lw; const A = F.at(t + .1, F.torsoPx * .03), B = F.at(hemT + .1, F.torsoPx * .03);
      ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
      for (let tt = t + .16; tt < hemT - .05; tt += .17) button(ctx, F, F.at(tt, 0), g.style === 'denim' ? '#b87333' : light);
      const pk = polyPath([F.at(.16, w(.2) * .3), F.at(.16, w(.2) * .72), F.at(.42, w(.2) * .72), F.at(.46, w(.2) * .51), F.at(.42, w(.2) * .3)]);
      ctx.fillStyle = 'rgba(0,0,0,.06)'; ctx.fill(pk); stitch(ctx, F, dark); ctx.stroke(pk);
      if (g.pattern === 'check' || g.fit === 'oversized') { const pk2 = polyPath([F.at(.16, -w(.2) * .3), F.at(.16, -w(.2) * .72), F.at(.42, -w(.2) * .72), F.at(.46, -w(.2) * .51), F.at(.42, -w(.2) * .3)]); ctx.fillStyle = 'rgba(0,0,0,.06)'; ctx.fill(pk2); ctx.stroke(pk2); }
      ctx.restore();
      collar(ctx, F, g, geo, 1);
      break;
    }
    case 'hoodie': {
      ctx.save(); ctx.clip(geo.path);
      const pk = polyPath([F.at(.62, -w(.62) * .52), F.at(.62, w(.62) * .52), F.at(hemT - .09, w(hemT) * .7), F.at(hemT - .09, -w(hemT) * .7)]);
      ctx.fillStyle = 'rgba(0,0,0,.08)'; ctx.fill(pk); stitch(ctx, F, dark, false); ctx.lineWidth = lw; ctx.stroke(pk);
      if (g.graphic) graphic(ctx, F, g);
      ctx.restore();
      ctx.strokeStyle = shade(g.color, .45); ctx.lineWidth = F.torsoPx * .012; ctx.lineCap = 'round';
      for (const s of [1, -1]) { const A = F.at(t + .08, geo.neckA * .45 * s), B = F.at(t + .42, geo.neckA * .4 * s); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); button(ctx, F, B, '#c9ced6', .01); }
      break;
    }
    case 'jacket': {
      ctx.save(); ctx.clip(geo.path);
      if (g.style === 'bomber') {
        ctx.strokeStyle = '#c9ced6'; ctx.lineWidth = F.torsoPx * .014; const A = F.at(t + .1, 0), B = F.at(hemT + .1, 0); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
        stitch(ctx, F, shade(g.color, -.55)); ctx.beginPath(); ctx.moveTo(A.x - 4, A.y); ctx.lineTo(B.x - 4, B.y); ctx.stroke();
        const zp = F.at(.3, 0); ctx.fillStyle = '#e7eaee'; ctx.fillRect(zp.x - F.torsoPx * .015, zp.y - F.torsoPx * .03, F.torsoPx * .03, F.torsoPx * .06);
      } else {
        const yoke = new Path2D(); let p = F.at(.14, w(.2)); yoke.moveTo(p.x, p.y); const c = F.at(.2, 0); p = F.at(.14, -w(.2)); yoke.quadraticCurveTo(c.x, c.y, p.x, p.y);
        stitch(ctx, F, '#d98b3a'); ctx.stroke(yoke);
        const A = F.at(t + .1, F.torsoPx * .035), B = F.at(hemT + .1, F.torsoPx * .035); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
        for (let tt = t + .16; tt < hemT - .05; tt += .19) button(ctx, F, F.at(tt, 0), '#b87333', .02);
        for (const s of [1, -1]) { const fl = polyPath([F.at(.24, s * w(.3) * .25), F.at(.24, s * w(.3) * .75), F.at(.33, s * w(.3) * .72), F.at(.36, s * w(.3) * .5), F.at(.33, s * w(.3) * .28)]); ctx.fillStyle = 'rgba(0,0,0,.12)'; ctx.fill(fl); ctx.stroke(fl); button(ctx, F, F.at(.32, s * w(.3) * .5), '#b87333', .013); }
        ctx.fillStyle = 'rgba(0,0,0,.12)'; ctx.fill(quadAt(F, hemT - .1, hemT + .2, F.torsoPx * 3));
      }
      ctx.restore();
      if (g.style === 'bomber') { ctx.strokeStyle = shade(g.color, -.25); ctx.lineWidth = F.torsoPx * .04; ctx.stroke(geo.neck); }
      else collar(ctx, F, g, geo, 1.15);
      break;
    }
    case 'kurta': {
      ctx.strokeStyle = shade(g.color, .15); ctx.lineWidth = F.torsoPx * .03; ctx.stroke(geo.neck);
      ctx.strokeStyle = g.accent; ctx.lineWidth = F.torsoPx * .006; ctx.stroke(geo.neck);
      ctx.save(); ctx.clip(geo.path);
      stitch(ctx, F, shade(g.color, -.4), false); ctx.lineWidth = lw; const A = F.at(t + .12, 0), B = F.at(.42, 0); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
      for (const tt of [.0, .13, .26]) button(ctx, F, F.at(tt + .02, 0), g.accent, .013);
      // zari hem border
      const band = quadAt(F, hemT - .1, hemT + .2, F.torsoPx * 3); ctx.fillStyle = rgba(g.accent, .85); ctx.fill(band);
      ctx.fillStyle = shade(g.color, -.2); for (let k = -12; k <= 12; k++) { const p = F.at(hemT - .05, w(hemT) * k / 12); ctx.beginPath(); ctx.arc(p.x, p.y, F.torsoPx * .012, 0, 7); ctx.fill(); }
      // side slits
      ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.lineWidth = lw * 1.4; ctx.setLineDash([]);
      for (const s of [1, -1]) { const p0 = F.at(hemT - .4, s * w(hemT - .4) * .985), p1 = F.at(hemT, s * w(hemT) * .985); ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke(); }
      ctx.restore();
      break;
    }
    case 'dress': {
      ctx.save(); ctx.clip(geo.path);
      const wl = new Path2D(); let p = F.at(.72, w(.72) * 1.1); wl.moveTo(p.x, p.y); const c = F.at(.76, 0); p = F.at(.72, -w(.72) * 1.1); wl.quadraticCurveTo(c.x, c.y, p.x, p.y);
      ctx.strokeStyle = shade(g.color, -.35); ctx.lineWidth = F.torsoPx * .02; ctx.stroke(wl);
      if (g.style === 'wrap') {
        ctx.strokeStyle = shade(g.color, -.3); ctx.lineWidth = lw * 1.5; const A = geo.nkL, B = F.at(.74, -w(.74) * .7); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.quadraticCurveTo(F.at(.45, w(.45) * .1).x, F.at(.45, w(.45) * .1).y, B.x, B.y); ctx.stroke();
        const tie = F.at(.74, -w(.74) * .8); ctx.fillStyle = shade(g.color, -.15); ctx.beginPath(); ctx.ellipse(tie.x, tie.y, F.torsoPx * .05, F.torsoPx * .03, 0, 0, 7); ctx.fill();
      }
      if (g.pattern === 'motif') { const band = quadAt(F, hemT - .12, hemT + .3, F.torsoPx * 4); ctx.fillStyle = rgba(g.accent, .9); ctx.fill(band); const band2 = quadAt(F, .7, .76, F.torsoPx * 3); ctx.fill(band2); }
      ctx.restore();
      break;
    }
  }
  ctx.restore();
}

function drawTopTorso(ctx, F, g) {
  const geo = topGeo(F, g);
  if (g.neck === 'hood') drawHood(ctx, F, g, geo);
  paint(ctx, F, geo.path, g, F.at(geo.neckT, 0), F.at(geo.hemT, 0), Math.max(geo.w(.5), geo.w(geo.hemT)) * 1.08);
  topDetails(ctx, F, g, geo);
  return geo;
}

function drawSleeves(ctx, F, g, geo) {
  if (g.sleeve === 'none') {
    // armhole binding
    ctx.save(); ctx.strokeStyle = shade(g.color, -.3); ctx.lineWidth = F.torsoPx * .012;
    for (const [a, b] of [[geo.shL, geo.armL], [geo.shR, geo.armR]]) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    ctx.restore(); return;
  }
  for (const side of [1, -1]) {
    const sl = sleeveGeo(F, g, geo, side);
    paint(ctx, F, sl.path, g, sl.axA, sl.axB, sl.R);
    ctx.save(); ctx.clip(sl.path);
    ctx.strokeStyle = 'rgba(0,0,0,.16)'; ctx.lineWidth = F.torsoPx * .012; ctx.lineCap = 'round';
    if (sl.elbow) { const m = mid(sl.elbow[0], sl.elbow[1]); ctx.beginPath(); ctx.moveTo(lerp(m, sl.elbow[0], .7).x, lerp(m, sl.elbow[0], .7).y); ctx.lineTo(lerp(m, sl.elbow[1], .4).x, lerp(m, sl.elbow[1], .4).y); ctx.stroke(); }
    const [o, i] = sl.cuff, cw = F.torsoPx * (g.sleeve === 'short' ? .025 : .06);
    const dir = norm(sub(sl.axA, sl.axB));
    const band = polyPath([o, i, add(i, mul(dir, cw)), add(o, mul(dir, cw))]);
    ctx.fillStyle = g.type === 'kurta' || (g.type === 'dress' && g.pattern === 'motif') ? rgba(g.accent, .85) : 'rgba(0,0,0,.16)'; ctx.fill(band);
    ctx.restore();
  }
}

// ---------------------------------------------------------------- bottoms
function bottomGeo(F, g) {
  const skirt = g.type === 'skirt';
  const wT = skirt ? .72 : .86;
  const pad = F.torsoPx * .01;
  const wA = F.bodyHalf(wT) * easeMul(g.ease.waist ?? 0) * (skirt ? 1 : 1.03) + pad;
  const hT = 1.04, hA = F.body.hip * easeMul(g.ease.hip) * 1.03 + pad * 1.2;
  const wL = F.at(wT, wA), wR = F.at(wT, -wA), hL = F.at(hT, hA), hR = F.at(hT, -hA);
  const P = new Path2D();
  if (skirt) {
    const hemT = wT + g.lengthCm / F.torsoCm, fl = g.flare ?? .5;
    const wd = t => hA * (1 + fl * Math.max(0, t - hT));
    const ts = [1.3, 1.6, 1.9, 2.2, 2.6].filter(t => t < hemT - .06).concat(hemT);
    const L = [hL, ...ts.map(t => F.at(t, wd(t)))], R = [hR, ...ts.map(t => F.at(t, -wd(t)))];
    P.moveTo(wL.x, wL.y); let c = F.at((wT + hT) / 2, hA * 1.01); P.quadraticCurveTo(c.x, c.y, hL.x, hL.y);
    smooth(P, L); c = F.at(hemT + .06, 0); P.quadraticCurveTo(c.x, c.y, R[R.length - 1].x, R[R.length - 1].y);
    smooth(P, [...R].reverse()); c = F.at((wT + hT) / 2, -hA * 1.01); P.quadraticCurveTo(c.x, c.y, wR.x, wR.y);
    c = F.at(wT + .05, 0); P.quadraticCurveTo(c.x, c.y, wL.x, wL.y); P.closePath();
    return { path: P, kind: 'skirt', wT, wA, hT, hA, hemT, wd };
  }
  const shapes = { skinny: [.72, .48], slim: [.8, .6], straight: [.86, .8], wide: [1, 1.12], jogger: [.82, .5], cargo: [.95, .86] };
  const shp = shapes[g.legShape] || shapes.straight;
  const thighW = F.legHalf * easeMul(g.ease.thigh) * 1.05 + pad;
  const kneeW = thighW * shp[0], hemW = thighW * shp[1];
  const r = (g.inseamCm || 78) / F.inseamCm;
  const sEnd = clamp(.16 + r * 1.84, .3, 2.06);
  const wAt = s => s <= 1 ? lerpN(thighW, kneeW, s) : lerpN(kneeW, hemW, s - 1);
  const leg = side => {
    const Lb = F.legs[side];
    const ss = [.3, .65, 1, 1.4, 1.75].filter(s => s < sEnd - .06).concat(sEnd);
    const outer = [], inner = [];
    for (const s of ss) { const c = Lb.pt(s), n = F.legOut(side, Lb.dir(s)); outer.push(add(c, mul(n, wAt(s)))); inner.push(add(c, mul(n, -wAt(s)))); }
    return { outer, inner, ss, Lb };
  };
  const Lg = leg(1), Rg = leg(-1), crotch = F.at(1.2, 0);
  P.moveTo(wL.x, wL.y); P.lineTo(hL.x, hL.y); smooth(P, [hL, ...Lg.outer]);
  P.lineTo(Lg.inner.at(-1).x, Lg.inner.at(-1).y); smooth(P, [...Lg.inner].reverse());
  let c = F.at(1.12, F.legHalf * .25); P.quadraticCurveTo(c.x, c.y, crotch.x, crotch.y);
  c = F.at(1.12, -F.legHalf * .25); P.quadraticCurveTo(c.x, c.y, Rg.inner[0].x, Rg.inner[0].y);
  smooth(P, Rg.inner); P.lineTo(Rg.outer.at(-1).x, Rg.outer.at(-1).y); smooth(P, [...Rg.outer].reverse().concat([hR]));
  P.lineTo(wR.x, wR.y); c = F.at(wT + .04, 0); P.quadraticCurveTo(c.x, c.y, wL.x, wL.y); P.closePath();
  return { path: P, kind: 'pants', wT, wA, hT, hA, sEnd, Lg, Rg, crotch, wAt };
}

function drawBottom(ctx, F, g) {
  const geo = bottomGeo(F, g);
  const R = Math.max(geo.hA, geo.wA) * 1.3;
  paint(ctx, F, geo.path, g, F.at(geo.wT, 0), geo.kind === 'skirt' ? F.at(geo.hemT, 0) : F.at(2.2, 0), geo.kind === 'skirt' ? geo.wd(geo.hemT) * 1.05 : R);
  const dark = shade(g.color, -.4), lw = Math.max(1, F.torsoPx * .008), isDenim = g.pattern === 'denim';
  ctx.save(); ctx.clip(geo.path); ctx.lineCap = 'round';
  // per-leg shading + details
  if (geo.kind === 'pants') {
    for (const L of [geo.Lg, geo.Rg]) {
      const a = L.Lb.pt(.1), b = L.Lb.pt(geo.sEnd), n = norm(perp(sub(b, a))), m = mid(a, b), wdt = geo.wAt(.5) * 1.1;
      const gr = ctx.createLinearGradient(m.x - n.x * wdt, m.y - n.y * wdt, m.x + n.x * wdt, m.y + n.y * wdt);
      gr.addColorStop(0, 'rgba(0,0,0,.3)'); gr.addColorStop(.45, isDenim ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.06)'); gr.addColorStop(1, 'rgba(0,0,0,.3)');
      ctx.fillStyle = gr; ctx.fill(polyPath([...L.outer, ...[...L.inner].reverse()]));
      if (isDenim) {
        const k = L.Lb.pt(1), rg = ctx.createRadialGradient(k.x, k.y, 1, k.x, k.y, geo.wAt(1) * 1.6); rg.addColorStop(0, 'rgba(255,255,255,.16)'); rg.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = rg; ctx.fill(geo.path);
        ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = lw;
        for (let i = 0; i < 4; i++) { const p0 = lerp(L.inner[0], L.outer[0], .1 + i * .08), p1 = lerp(L.inner[0], L.outer[0], .38 + i * .1); ctx.beginPath(); ctx.moveTo(p0.x, p0.y - i * 3); ctx.lineTo(p1.x, p1.y - i * 5 - 6); ctx.stroke(); }
        stitch(ctx, F, '#d98b3a'); ctx.beginPath(); ctx.moveTo(L.outer[0].x, L.outer[0].y); for (const p of L.outer) ctx.lineTo(p.x, p.y); ctx.stroke(); ctx.setLineDash([]);
      } else if (g.legShape !== 'jogger' && g.legShape !== 'cargo') {
        ctx.strokeStyle = 'rgba(255,255,255,.14)'; ctx.lineWidth = lw * 1.2; const c0 = L.Lb.pt(.15), c1 = L.Lb.pt(geo.sEnd); ctx.beginPath(); ctx.moveTo(c0.x, c0.y); ctx.lineTo(c1.x, c1.y); ctx.stroke();
      }
      if (g.legShape === 'cargo') {
        const side = L === geo.Lg ? 1 : -1; const s0 = .45, s1 = .82, p = s => L.Lb.pt(s), n2 = F.legOut(side, L.Lb.dir(.6)), wv = geo.wAt(.6);
        const pk = polyPath([add(p(s0), mul(n2, wv * .2)), add(p(s0), mul(n2, wv * 1.05)), add(p(s1), mul(n2, wv * 1.05)), add(p(s1), mul(n2, wv * .2))]);
        ctx.fillStyle = 'rgba(0,0,0,.14)'; ctx.fill(pk); stitch(ctx, F, dark); ctx.stroke(pk); ctx.setLineDash([]);
      }
      // hem
      const [o, i] = [L.outer.at(-1), L.inner.at(-1)], dir = norm(sub(L.Lb.pt(geo.sEnd - .2), L.Lb.pt(geo.sEnd)));
      const cw = F.torsoPx * (g.legShape === 'jogger' ? .09 : g.type === 'shorts' ? .06 : .03);
      ctx.fillStyle = g.legShape === 'jogger' ? 'rgba(0,0,0,.22)' : 'rgba(0,0,0,.14)'; ctx.fill(polyPath([o, i, add(i, mul(dir, cw)), add(o, mul(dir, cw))]));
      if (geo.sEnd > 1.9 && g.legShape !== 'jogger') { ctx.strokeStyle = 'rgba(0,0,0,.2)'; ctx.lineWidth = lw * 1.3; for (let k = 0; k < 3; k++) { const p0 = lerp(o, i, .15 + k * .25), q = add(p0, mul(dir, F.torsoPx * (.12 + k * .03))); ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.quadraticCurveTo(lerp(p0, q, .5).x + 6, lerp(p0, q, .5).y, q.x, q.y); ctx.stroke(); } }
    }
    // pockets + fly
    stitch(ctx, F, isDenim ? '#d98b3a' : dark); ctx.lineWidth = lw;
    for (const s of [1, -1]) { const A = F.at(geo.wT + .06, s * geo.wA * .78), B = F.at(1.06, s * geo.hA * .99), C = F.at(1.02, s * geo.wA * .62); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.quadraticCurveTo(C.x, C.y, B.x, B.y); ctx.stroke(); }
    const f0 = F.at(geo.wT + .08, F.torsoPx * .04), f1 = F.at(1.1, F.torsoPx * .04), f2 = F.at(1.17, 0);
    ctx.beginPath(); ctx.moveTo(f0.x, f0.y); ctx.lineTo(f1.x, f1.y); ctx.quadraticCurveTo(F.at(1.16, F.torsoPx * .04).x, F.at(1.16, F.torsoPx * .04).y, f2.x, f2.y); ctx.stroke();
    ctx.setLineDash([]);
  } else {
    ctx.strokeStyle = 'rgba(0,0,0,.14)'; ctx.lineWidth = F.torsoPx * .014;
    for (const k of [-.7, -.35, 0, .35, .7]) { const A = F.at(geo.hT, geo.hA * k * .9), B = F.at(geo.hemT, geo.wd(geo.hemT) * k); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); }
    for (const tt of [geo.wT + (geo.hemT - geo.wT) * .45, geo.wT + (geo.hemT - geo.wT) * .72]) { ctx.strokeStyle = 'rgba(0,0,0,.18)'; ctx.lineWidth = lw * 1.3; const R2 = geo.wd(tt) * 1.2, A = F.at(tt, -R2), B = F.at(tt, R2), C = F.at(tt + .04, 0); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.quadraticCurveTo(C.x, C.y, B.x, B.y); ctx.stroke(); }
  }
  // waistband
  const wb = quadAt(F, geo.wT - .05, geo.wT + .075, F.torsoPx * 3);
  ctx.fillStyle = g.legShape === 'jogger' || g.legShape === 'cargo' || g.type === 'skirt' ? 'rgba(0,0,0,.22)' : 'rgba(0,0,0,.14)'; ctx.fill(wb);
  if (g.legShape === 'jogger' || g.legShape === 'cargo' || g.type === 'skirt') { ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = lw * .8; for (let k = -12; k <= 12; k++) { const A = F.at(geo.wT, geo.wA * k / 12), B = F.at(geo.wT + .07, geo.wA * k / 12 * 1.01); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); } }
  else { for (const k of [-.85, -.4, .4, .85]) { const p = F.at(geo.wT + .01, geo.wA * k); ctx.fillStyle = shade(g.color, -.2); ctx.fillRect(p.x - F.torsoPx * .01, p.y - F.torsoPx * .01, F.torsoPx * .02, F.torsoPx * .1); } button(ctx, F, F.at(geo.wT + .035, 0), isDenim ? '#b87333' : shade(g.color, .3), .018); }
  ctx.restore();
  return geo;
}

// ---------------------------------------------------------------- imported garments (mesh warp)
function tri(ctx, img, s0, s1, s2, d0, d1, d2) {
  const sx1 = s1.x - s0.x, sy1 = s1.y - s0.y, sx2 = s2.x - s0.x, sy2 = s2.y - s0.y;
  const det = sx1 * sy2 - sx2 * sy1; if (Math.abs(det) < 1e-6) return;
  const dx1 = d1.x - d0.x, dy1 = d1.y - d0.y, dx2 = d2.x - d0.x, dy2 = d2.y - d0.y;
  const a = (dx1 * sy2 - dx2 * sy1) / det, c = (dx2 * sx1 - dx1 * sx2) / det, b = (dy1 * sy2 - dy2 * sy1) / det, d = (dy2 * sx1 - dy1 * sx2) / det;
  const e = d0.x - a * s0.x - c * s0.y, f = d0.y - b * s0.x - d * s0.y;
  const cx = (d0.x + d1.x + d2.x) / 3, cy = (d0.y + d1.y + d2.y) / 3;
  const ex = p => { const vx = p.x - cx, vy = p.y - cy, l = Math.hypot(vx, vy) || 1; return [p.x + vx / l * .8, p.y + vy / l * .8]; };
  ctx.save(); ctx.beginPath(); ctx.moveTo(...ex(d0)); ctx.lineTo(...ex(d1)); ctx.lineTo(...ex(d2)); ctx.closePath(); ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  // draw only the source patch under this triangle instead of the whole image
  const W = img.width, H = img.height;
  const x0 = Math.max(0, Math.floor(Math.min(s0.x, s1.x, s2.x)) - 2), y0 = Math.max(0, Math.floor(Math.min(s0.y, s1.y, s2.y)) - 2);
  const x1 = Math.min(W, Math.ceil(Math.max(s0.x, s1.x, s2.x)) + 2), y1 = Math.min(H, Math.ceil(Math.max(s0.y, s1.y, s2.y)) + 2);
  if (x1 > x0 && y1 > y0) ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}
export function grid(rows, cols, fn) { const g = []; for (let i = 0; i <= rows; i++) { const r = []; for (let j = 0; j <= cols; j++) r.push(fn(i / rows, j / cols)); g.push(r); } return g; }
export function drawMesh(ctx, img, S, D) {
  for (let i = 0; i < S.length - 1; i++) for (let j = 0; j < S[0].length - 1; j++) {
    tri(ctx, img, S[i][j], S[i][j + 1], S[i + 1][j], D[i][j], D[i][j + 1], D[i + 1][j]);
    tri(ctx, img, S[i + 1][j + 1], S[i + 1][j], S[i][j + 1], D[i + 1][j + 1], D[i + 1][j], D[i][j + 1]);
  }
}
export const torsoFn = (F, t0, t1, K, sc = 1) => (u, v) => { const t = t0 + (t1 - t0) * u; return F.at(t, (-K + 2 * K * v) * F.bodyHalf(t) * sc); };
export const limbFn = (F, which, side, s0, s1, half, sc = 1) => (u, v) => {
  const L = which === 'arm' ? F.arm[side] : F.legs[side], s = s0 + (s1 - s0) * u;
  const n = which === 'arm' ? F.armOut(side, L.dir(s)) : F.legOut(side, L.dir(s));
  return add(L.pt(s), mul(n, (-1 + 2 * v) * half * sc));
};

/** Flat-lay templates: synthetic landmarks placed on a cut-out product image (normalised). */
export function flatTemplate(kind) {
  const lm = Array.from({ length: 33 }, () => ({ x: .5, y: .5, z: 0, visibility: 1 }));
  const set = (i, x, y) => { lm[i] = { x, y, z: 0, visibility: 1 }; };
  const pair = (l, r, dx, y) => { set(l, .5 + dx, y); set(r, .5 - dx, y); };
  if (kind === 'pants' || kind === 'skirt') {
    const skirt = kind === 'skirt';
    pair(11, 12, .3, skirt ? -.71 : -.37); pair(23, 24, skirt ? .17 : .2, skirt ? .25 : .06);
    pair(25, 26, .22, .52); pair(27, 28, .23, .98); pair(13, 14, .4, -.2); pair(15, 16, .45, 0);
  } else {
    const dress = kind === 'dress' || kind === 'dress-sleeveless';
    const scY = .07, torso = dress ? .47 : .767;
    pair(11, 12, dress ? .22 : .25, scY); pair(23, 24, dress ? .13 : .16, scY + torso);
    if (kind === 'long') { pair(13, 14, .37, .48); pair(15, 16, .43, .9); }
    else { const tip = [.43, .3], S = [.25, scY]; const ex = S[0] + (tip[0] - S[0]) / .45, ey = S[1] + (tip[1] - S[1]) / .45; pair(13, 14, ex, ey); pair(15, 16, ex + .1, ey + .2); }
    pair(25, 26, .15, 1.4); pair(27, 28, .15, 1.9);
  }
  return lm;
}

export function drawImported(ctx, F, G) {
  const img = G.canvas; if (!img) return null;
  const sig = [F.W, F.H, G.scale || 1, Math.round(F.body.hip), ...[11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].flatMap(i => [Math.round(F.lm[i].x * F.W), Math.round(F.lm[i].y * F.H)])].join(',');
  const cache = G._warp || (G._warp = { cv: document.createElement('canvas'), sig: '' });
  if (cache.sig !== sig) {
    if (cache.cv.width !== F.W || cache.cv.height !== F.H) { cache.cv.width = F.W; cache.cv.height = F.H; }
    const cx = cache.cv.getContext('2d'); cx.clearRect(0, 0, F.W, F.H);
    cache.ret = warpImported(cx, F, G); cache.sig = sig;
  }
  ctx.drawImage(cache.cv, 0, 0);
  return cache.ret;
}
function warpImported(ctx, F, G) {
  const img = G.canvas;
  const S = G.srcF || (G.srcF = makeFrame(G.srcLm, img.width, img.height, null));
  const sc = G.scale || 1;
  const tOf = (Fr, p) => dot(sub(p, Fr.SC), Fr.d) / Fr.torsoPx;
  const tTop = clamp(tOf(S, V(img.width / 2, 0)), -.6, 1), tBot = clamp(tOf(S, V(img.width / 2, img.height)), tTop + .2, 4);
  const person = G.mode === 'person', k = G.kind;
  const meshes = [];
  const T = (t0, t1, K, rows, cols) => meshes.push([grid(rows, cols, torsoFn(S, t0, t1, K)), grid(rows, cols, torsoFn(F, t0, t1, K, sc))]);
  const Lm = (which, side, s0, s1, halfS, halfD, rows = 8, cols = 4) => meshes.push([grid(rows, cols, limbFn(S, which, side, s0, s1, halfS)), grid(rows, cols, limbFn(F, which, side, s0, s1, halfD, sc))]);
  if (k === 'set') {
    T(tTop, 1.06, person ? 1.9 : 1.3, 12, 12);
    for (const side of [1, -1]) Lm('leg', side, .04, 2.12, S.legHalf * 1.55, F.legHalf * 1.55, 12, 4);
    if (G.mode === 'clean') for (const side of [1, -1]) Lm('arm', side, .12, 2.05, S.torsoPx * .16, F.torsoPx * .16, 10, 3);
  } else if (k === 'pants') {
    T(tTop, 1.06, person ? 1.7 : 1.25, 4, 10);
    for (const side of [1, -1]) Lm('leg', side, .04, person ? 2.12 : Math.max(.3, tBot > 1.5 ? 2.06 : 1), S.legHalf * 1.55, F.legHalf * 1.55, 12, 4);
  } else if (k === 'skirt') {
    T(tTop, tBot, 2.4, 14, 12);
  } else {
    T(tTop, tBot, person ? 1.9 : (k.startsWith('dress') ? 1.7 : 1.3), 14, 12);
    if (!person && (k === 'short' || k === 'long' || k === 'dress')) for (const side of [1, -1]) Lm('arm', side, .12, k === 'long' ? 2.05 : .52, S.torsoPx * .15, F.torsoPx * .15, k === 'long' ? 10 : 5, 3);
  }
  for (const [src, dst] of meshes) drawMesh(ctx, img, src, dst);
  return { kind: 'imported', tTop, tBot };
}

// ---------------------------------------------------------------- avatar & studio
export function avatarLandmarks(pr, W, H, o = {}) {
  const zoom = o.zoom || 1, focus = o.focus ?? .5, t = o.time || 0;
  const k = H * .9 / pr.height * zoom, cx = W / 2 + (o.dx || 0), cy = H / 2;
  const P = (xcm, f, extraY = 0) => ({ x: (cx + xcm * k) / W, y: (cy + (f - focus) * pr.height * k + extraY * k) / H, z: 0, visibility: 1 });
  const sh = pr.shoulder * .43, hipLm = (pr.hip / 6.1) / 1.62;
  const shY = .185, hipY = shY + pr.torso / pr.height;
  const sway = Math.sin(t * 1.2) * .8, br = Math.sin(t * .9) * .25;
  const lm = new Array(33);
  lm[0] = P(0, .072);
  [[1, 2.4], [2, 3.2], [3, 4], [4, -2.4], [5, -3.2], [6, -4]].forEach(([i, x]) => { lm[i] = P(x, .062); });
  lm[7] = P(7, .068); lm[8] = P(-7, .068); lm[9] = P(2, .09); lm[10] = P(-2, .09);
  lm[11] = P(sh, shY, -br); lm[12] = P(-sh, shY, -br);
  lm[13] = P(sh + 5 + sway * .3, .375); lm[14] = P(-(sh + 5) + sway * .3, .375);
  lm[15] = P(sh + 9 + sway, .515); lm[16] = P(-(sh + 9) + sway, .515);
  [[17, 1], [19, 1], [21, 1], [18, -1], [20, -1], [22, -1]].forEach(([i, s]) => { lm[i] = P(s * (sh + 10) + sway, .545); });
  lm[23] = P(hipLm, hipY); lm[24] = P(-hipLm, hipY);
  lm[25] = P(hipLm * .92, .715); lm[26] = P(-hipLm * .92, .715);
  lm[27] = P(hipLm * .8, .955); lm[28] = P(-hipLm * .8, .955);
  lm[29] = P(hipLm * .8, .972); lm[30] = P(-hipLm * .8, .972);
  lm[31] = P(hipLm * .8 + 3, .99); lm[32] = P(-hipLm * .8 - 3, .99);
  return lm;
}

function capsule(ctx, A, B, ra, rb) {
  const n = norm(perp(sub(B, A)));
  ctx.beginPath(); ctx.moveTo(A.x + n.x * ra, A.y + n.y * ra); ctx.lineTo(B.x + n.x * rb, B.y + n.y * rb); ctx.lineTo(B.x - n.x * rb, B.y - n.y * rb); ctx.lineTo(A.x - n.x * ra, A.y - n.y * ra); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.arc(A.x, A.y, ra, 0, 7); ctx.fill(); ctx.beginPath(); ctx.arc(B.x, B.y, rb, 0, 7); ctx.fill();
}
function skin(ctx, F) {
  const a = add(F.SC, mul(F.uS, -F.shHalf * 2.2)), b = add(F.SC, mul(F.uS, F.shHalf * 2.2));
  const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  // matte plaster dress-form, lit from the front
  g.addColorStop(0, '#8E857A'); g.addColorStop(.28, '#CFC6B8'); g.addColorStop(.5, '#EAE3D7'); g.addColorStop(.72, '#CFC6B8'); g.addColorStop(1, '#8E857A');
  return g;
}
export function drawAvatarBody(ctx, F) {
  ctx.save(); ctx.fillStyle = skin(ctx, F);
  const lh = F.legHalf * .82;
  for (const s of [1, -1]) {
    const L = F.legs[s]; const Hh = L.pt(.05), K = L.pt(1), A = L.pt(2);
    capsule(ctx, Hh, K, lh, lh * .58); capsule(ctx, K, A, lh * .56, lh * .3);
    ctx.beginPath(); ctx.ellipse(A.x + s * lh * .25, A.y + lh * .35, lh * .48, lh * .26, 0, 0, 7); ctx.fill();
  }
  const pts = (s) => [F.at(-.2, s * F.shHalf * .3), F.at(-.1, s * F.shHalf * .78), F.at(.02, s * F.shHalf * 1.1), F.at(.3, s * F.body.chest), F.at(.7, s * F.body.waist), F.at(1, s * F.body.hip), F.at(1.2, s * F.body.hip * .8)];
  const L = pts(1), R = pts(-1), P = new Path2D(); P.moveTo(L[0].x, L[0].y); smooth(P, L); const cr = F.at(1.27, 0); P.quadraticCurveTo(F.at(1.3, F.body.hip * .3).x, F.at(1.3, F.body.hip * .3).y, cr.x, cr.y); P.quadraticCurveTo(F.at(1.3, -F.body.hip * .3).x, F.at(1.3, -F.body.hip * .3).y, R.at(-1).x, R.at(-1).y); smooth(P, [...R].reverse()); P.closePath();
  ctx.fill(P);
  // neck + head
  const nb = F.at(-.18, 0), headC = mid(F.NO, mid(F.LEar, F.REar)), up = norm(sub(headC, nb));
  capsule(ctx, nb, add(headC, mul(up, -F.shHalf * .2)), F.shHalf * .22, F.shHalf * .2);
  const ang = Math.atan2(F.uS.y, F.uS.x), rx = F.shHalf * .44, ry = rx * 1.3;
  ctx.beginPath(); ctx.ellipse(headC.x, headC.y - ry * .15, rx, ry, ang, 0, 7); ctx.fill();
  ctx.strokeStyle = 'rgba(255,240,215,.10)'; ctx.lineWidth = 1; ctx.stroke(P);
  ctx.restore();
}
export function drawAvatarArms(ctx, F) {
  ctx.save(); ctx.fillStyle = skin(ctx, F);
  const r = Math.max(F.torsoPx * .075, F.shHalf * .2);
  for (const s of [1, -1]) { const A = F.arm[s], S = A.pt(0), E = A.pt(1), Wr = A.pt(2); capsule(ctx, S, E, r, r * .78); capsule(ctx, E, Wr, r * .76, r * .52); const hd = add(Wr, mul(A.dir(1.8), r * 1.1)); ctx.beginPath(); ctx.ellipse(hd.x, hd.y, r * .55, r * .85, Math.atan2(A.dir(1.8).y, A.dir(1.8).x) - Math.PI / 2, 0, 7); ctx.fill(); }
  ctx.restore();
}

const studioCache = new Map();
export function drawStudio(ctx, W, H) {
  const key = W + 'x' + H;
  let cv = studioCache.get(key);
  if (!cv) { cv = document.createElement('canvas'); cv.width = W; cv.height = H; paintStudio(cv.getContext('2d'), W, H); studioCache.set(key, cv); }
  ctx.drawImage(cv, 0, 0);
}
function paintStudio(ctx, W, H) {
  // black set, one warm spotlight from above, a pool of light on the floor
  ctx.fillStyle = '#0B0A09'; ctx.fillRect(0, 0, W, H);
  const spot = ctx.createRadialGradient(W / 2, H * .38, W * .02, W / 2, H * .45, W * .78);
  spot.addColorStop(0, 'rgba(70,58,44,.95)'); spot.addColorStop(.45, 'rgba(38,32,26,.75)'); spot.addColorStop(1, 'rgba(11,10,9,0)');
  ctx.fillStyle = spot; ctx.fillRect(0, 0, W, H);
  const fy = H * .955, pool = ctx.createRadialGradient(W / 2, fy, 2, W / 2, fy, W * .42);
  pool.addColorStop(0, 'rgba(255,226,180,.16)'); pool.addColorStop(.6, 'rgba(255,226,180,.05)'); pool.addColorStop(1, 'rgba(255,226,180,0)');
  ctx.save(); ctx.translate(W / 2, fy); ctx.scale(1, .16); ctx.translate(-W / 2, -fy); ctx.fillStyle = pool; ctx.beginPath(); ctx.arc(W / 2, fy, W * .42, 0, 7); ctx.fill();
  const sh = ctx.createRadialGradient(W / 2, fy, 1, W / 2, fy, W * .2); sh.addColorStop(0, 'rgba(0,0,0,.6)'); sh.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = sh; ctx.beginPath(); ctx.arc(W / 2, fy, W * .2, 0, 7); ctx.fill(); ctx.restore();
}

// ---------------------------------------------------------------- outfit
/** items: [{spec}|{imported}] in any order. Returns geometry for fit maps. */
export function drawOutfit(ctx, F, items, opts = {}) {
  const order = { bottom: 0, dress: 1, top: 2 };
  const sorted = [...items].sort((a, b) => order[a.cat] - order[b.cat]);
  const out = [], sleeves = [];
  const importedTop = sorted.some(it => it.imported && it.cat !== 'bottom');
  if (opts.avatar) { drawAvatarBody(ctx, F); if (importedTop || !sorted.some(it => it.cat !== 'bottom')) drawAvatarArms(ctx, F); }
  out.labels = [];
  // fit bands are painted right after each garment, so layers on top hide them naturally
  const bands = (it, geo) => { const rep = opts.reports && opts.reports[it.cat]; if (rep && geo && geo.kind !== 'imported') fitBands(ctx, F, geo, rep, out.labels); };
  for (const it of sorted) {
    if (it.imported) { out.push({ it, geo: drawImported(ctx, F, it.imported) }); continue; }
    const g = it.spec;
    if (it.cat === 'bottom') { const geo = drawBottom(ctx, F, g); out.push({ it, geo }); bands(it, geo); }
    else { const geo = drawTopTorso(ctx, F, g); out.push({ it, geo }); bands(it, geo); sleeves.push(() => drawSleeves(ctx, F, g, geo)); }
  }
  if (opts.avatar && !importedTop && sorted.some(it => it.cat !== 'bottom')) drawAvatarArms(ctx, F);
  sleeves.forEach(f => f());
  return out;
}

// ---------------------------------------------------------------- fit heatmap + HUD
export const VERDICT_COLOR = { tight: '#D0654E', snug: '#D4A24C', ideal: '#86B596', loose: '#87A3D6', short: '#B39AD8', long: '#B39AD8' };

/** Draws the labels collected by drawOutfit(..., {reports}). */
export function drawFitMap(ctx, F, drawn) { fitLabels(ctx, F, drawn.labels || []); }

function fitBands(ctx, F, geo, rep, labels) {
  {
    ctx.save(); ctx.clip(geo.path);
    for (const z of rep.zones) {
      const col = VERDICT_COLOR[z.verdict];
      let t; if (geo.kind === 'top') t = { shoulder: geo.shT + .04, chest: .3, waist: .72, hip: Math.min(1, geo.hemT - .08), length: geo.hemT - .03 }[z.k];
      else if (geo.kind === 'skirt') t = { waist: geo.wT + .03, hip: geo.hT }[z.k];
      else t = { waist: geo.wT + .03, hip: geo.hT }[z.k];
      let band, anchor, R = F.torsoPx * 3;
      if (t != null) { band = quadAt(F, t - .05, t + .05, R); anchor = F.at(t, 0); }
      else if (geo.kind === 'pants') {
        const s = z.k === 'thigh' ? .35 : geo.sEnd - .05;
        const a = geo.Lg.Lb.pt(s), b = geo.Rg.Lb.pt(s), u = norm(sub(a, b)), dd = norm(perp(u)), c = mid(a, b), hh = F.torsoPx * .05;
        band = polyPath([add(add(c, mul(u, -R)), mul(dd, -hh)), add(add(c, mul(u, R)), mul(dd, -hh)), add(add(c, mul(u, R)), mul(dd, hh)), add(add(c, mul(u, -R)), mul(dd, hh))]);
        anchor = c;
      } else continue;
      ctx.fillStyle = rgba(col, .28); ctx.fill(band);
      labels.push({ anchor, z, col });
    }
    ctx.restore();
  }
}

function fitLabels(ctx, F, labels) {
  // labels on the side with more room
  const left = F.SC.x > F.W / 2;
  const fs = Math.max(11, Math.round(F.W * .018));
  ctx.save(); ctx.font = `400 ${fs}px Inter, sans-serif`; ctx.textBaseline = 'middle';
  labels.sort((a, b) => a.anchor.y - b.anchor.y);
  let lastY = -1e9;
  for (const { anchor, z, col } of labels) {
    const txt = z.length ? `${z.label} ${z.diff > 0 ? '+' : ''}${Math.round(z.diff)}cm · ${cap(z.verdict)}` : `${z.label} ${z.ease > 0 ? '+' : ''}${Math.round(z.ease * 100)}% · ${cap(z.verdict)}`;
    const tw = ctx.measureText(txt).width + fs * 1.4;
    let y = Math.max(anchor.y, lastY + fs * 2.1); lastY = y;
    const edge = F.body.hip * 1.6 + F.torsoPx * .2;
    let x = left ? clamp(anchor.x - edge - tw, 6, F.W - tw - 6) : clamp(anchor.x + edge, 6, F.W - tw - 6);
    ctx.strokeStyle = 'rgba(242,237,228,.45)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(anchor.x, anchor.y); ctx.lineTo(left ? x + tw : x, y); ctx.stroke();
    ctx.beginPath(); ctx.arc(anchor.x, anchor.y, 2.5, 0, 7); ctx.fillStyle = '#F2EDE4'; ctx.fill();
    ctx.fillStyle = 'rgba(11,10,9,.86)'; roundRect(ctx, x, y - fs * .95, tw, fs * 1.9, 1); ctx.fill();
    ctx.strokeStyle = 'rgba(242,237,228,.18)'; ctx.stroke();
    ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x + fs * .6, y, fs * .22, 0, 7); ctx.fill();
    ctx.fillStyle = '#F2EDE4'; ctx.fillText(txt, x + fs * 1.05, y + 1);
  }
  ctx.restore();
}
const cap = s => s[0].toUpperCase() + s.slice(1);
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [27, 29], [28, 30]];
export function drawHUD(ctx, F, pr, opts = {}) {
  const lm = F.lm, W = F.W, H = F.H, P = i => V(lm[i].x * W, lm[i].y * H);
  ctx.save(); ctx.lineCap = 'round';
  ctx.strokeStyle = opts.color || 'rgba(201,168,106,.9)'; ctx.lineWidth = Math.max(1.25, F.torsoPx * .008);
  for (const [a, b] of BONES) { if ((lm[a].visibility ?? 1) < .35 || (lm[b].visibility ?? 1) < .35) continue; const A = P(a), B = P(b); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); }
  ctx.fillStyle = '#0B0A09';
  for (let i = 11; i < 33; i++) { if ((lm[i].visibility ?? 1) < .35) continue; const p = P(i); ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(2, F.torsoPx * .012), 0, 7); ctx.fill(); ctx.stroke(); }
  if (pr && opts.labels !== false) {
    const fs = Math.max(10, Math.round(W * .015)); ctx.font = `500 ${fs}px Inter, sans-serif`; ctx.fillStyle = '#E4CC97'; ctx.textAlign = 'center';
    const s = F.at(-.32, 0); ctx.fillText(`SHOULDER ${Math.round(pr.shoulder)} CM`, s.x, s.y);
    const h = F.at(1.18, 0); ctx.fillText(`HIP ${Math.round(pr.hip)} CM`, h.x, h.y + fs);
  }
  ctx.restore();
}

export function drawScanBeam(ctx, W, H, t) {
  const y = (Math.sin(t * 1.6) * .5 + .5) * H;
  const g = ctx.createLinearGradient(0, y - 30, 0, y); g.addColorStop(0, 'rgba(201,168,106,0)'); g.addColorStop(1, 'rgba(201,168,106,.14)');
  ctx.save(); ctx.fillStyle = g; ctx.fillRect(0, y - 30, W, 30); ctx.fillStyle = 'rgba(228,204,151,.9)'; ctx.fillRect(0, y, W, 1); ctx.restore();
}

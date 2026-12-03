// 3D studio: a body built from your measurements, 3D garment shells (catalogue garments
// procedurally, imported garments shaped from their photo silhouettes and wrapped in their
// front/back photos), orbit controls, fit heatmap and measurement HUD. Units: cm.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makeFrame, fabricTile, TILE_KINDS, shade, VERDICT_COLOR } from './render.js';
import { delight } from './texture.js';
import { drapeGarment } from './cloth.js';
import { BoundGarment, studioPose } from './glbgarment.js';

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth01 = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const ZREF = new THREE.Vector3(0, 0, 1), X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
const em = e => 1 + clamp(e ?? .1, -.08, .6) * .9;
const ovOf = g => g.fit === 'oversized' ? 1 : g.fit === 'relaxed' ? .4 : 0;

// cubic hermite through keys sorted by y (ascending)
function interp(keys, y, p) {
  const n = keys.length;
  if (y <= keys[0].y) return keys[0][p];
  if (y >= keys[n - 1].y) return keys[n - 1][p];
  let i = 0; while (keys[i + 1].y < y) i++;
  const k0 = keys[Math.max(0, i - 1)], k1 = keys[i], k2 = keys[i + 1], k3 = keys[Math.min(n - 1, i + 2)];
  const h = k2.y - k1.y, t = (y - k1.y) / h;
  const m1 = (k2[p] - k0[p]) / ((k2.y - k0.y) || 1) * h, m2 = (k3[p] - k1[p]) / ((k3.y - k1.y) || 1) * h;
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * k1[p] + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * k2[p] + (t3 - t2) * m2;
}

export class Limb {
  constructor(pts, radii) { this.curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', .5); this.radii = radii; this.len = this.curve.getLength(); }
  r(t) { const f = clamp(t, 0, 1) * (this.radii.length - 1), i = Math.min(this.radii.length - 2, Math.floor(f)); return lerp(this.radii[i], this.radii[i + 1], f - i); }
  frame(t) {
    const tc = clamp(t, 0, 1), c = this.curve.getPoint(tc), d = this.curve.getTangent(tc).normalize();
    if (t < 0) c.addScaledVector(d, t * this.len); if (t > 1) c.addScaledVector(d, (t - 1) * this.len);
    return { c, d };
  }
}

// ---------------------------------------------------------------- body model
export class BodyModel {
  constructor(pr) {
    this.pr = pr; const H = this.H = pr.height, s = this.s = H / 172, T = pr.torso;
    const ell = (C, k) => { const a = C / (Math.PI * Math.sqrt(2 * (1 + k * k))); return [a, a * k]; };
    const [ha, hb] = ell(pr.hip, .74), [wa, wb] = ell(pr.waist, .76), [ca, cb] = ell(pr.chest, .68), sh = pr.shoulder / 2;
    const shY = this.shY = .812 * H, hy = this.hipY = shY - T;
    this.zoneY = { shoulder: shY - 1, chest: hy + .7 * T, waist: hy + .3 * T, hip: hy + 3 };
    this.keys = [[hy - 7, ha * .5, hb * .55, -.5], [hy - 3, ha * .88, hb * .9, -1], [hy + 3, ha, hb, -1.2], [hy + .3 * T, wa, wb, 0], [hy + .52 * T, (wa + ca) / 2, (wb + cb) / 2, .5],
      [hy + .7 * T, ca, cb, 1.2], [hy + .84 * T, ca * .98, cb * .92, .6], [shY - 1, sh * .95, cb * .74, 0], [shY + 2.5, sh * .76, cb * .58, -.4],
      [shY + 5, 6.6 * s, 5.8 * s, -.6], [shY + 9, 5.7 * s, 5.3 * s, -.4], [shY + 13, 5.5 * s, 5.1 * s, 0]].map(([y, a, b, cz]) => ({ y, a, b, cz }));
    // measured silhouette (front width + side depth) replaces the modelled torso where it was captured
    const smp = pr.shape && pr.shape.samples;
    if (smp && smp.length >= 5) {
      const lo = smp[0].y, hi = smp[smp.length - 1].y, czAt = y => interp(this.keys, y, 'cz');
      const keep = this.keys.filter(k => k.y < lo - 2 || k.y > hi + 2);
      this.keys = [...keep, ...smp.map(q => ({ y: q.y, a: q.a, b: q.b, cz: czAt(q.y) }))].sort((p, q) => p.y - q.y);
    }
    this.neckTop = shY + 13; this.crotchY = hy - 7;
    const rU = pr.chest * .05, tr = pr.thigh / TAU;
    this.arms = {}; this.legs = {};
    for (const side of [1, -1]) {
      const S = new THREE.Vector3(side * (sh - 3.4 * s), shY, -1);
      const d1 = new THREE.Vector3(side * Math.sin(.45), -Math.cos(.45), .03).normalize(), d2 = new THREE.Vector3(side * Math.sin(.25), -Math.cos(.25), .14).normalize();
      const up = pr.arm * .54, fo = pr.arm * .46, E = S.clone().addScaledVector(d1, up), W = E.clone().addScaledVector(d2, fo);
      const arm = this.arms[side] = new Limb([S.clone().addScaledVector(d1, -4 * s), S, S.clone().addScaledVector(d1, up * .5), E, E.clone().addScaledVector(d2, fo * .5), W], [rU * .8, rU, rU * .9, rU * .72, rU * .78, rU * .52]);
      arm.hand = W.clone().addScaledVector(d2, 8 * s); arm.which = 'arm'; arm.side = side;
      const hj = ha * .5, P0 = new THREE.Vector3(side * hj, hy + 4, -1), K = new THREE.Vector3(side * hj * .86, .285 * H, .8), A = new THREE.Vector3(side * hj * .8, .05 * H, -1.2);
      const leg = this.legs[side] = new Limb([P0, P0.clone().lerp(K, .5), K, K.clone().lerp(A, .45).add(new THREE.Vector3(0, 0, -1.5)), A], [tr, tr * .86, tr * .58, tr * .64, tr * .36]);
      leg.which = 'leg'; leg.side = side; leg.ankle = A; leg.crotchT = (P0.y - this.crotchY) / (P0.y - K.y) * .5;
    }
    this.headC = new THREE.Vector3(0, this.neckTop + 10 * s, .8);
  }
  torso(y) { const k = this.keys; return { a: Math.max(2, interp(k, y, 'a')), b: Math.max(2, interp(k, y, 'b')), cz: interp(k, y, 'cz') }; }
  yOfT(t) { return this.shY - t * this.pr.torso; }
  tOfY(y) { return (this.shY - y) / this.pr.torso; }
}

// ---------------------------------------------------------------- geometry
const sec = (c, x, z, a, b, v) => ({ c, x, z, a, b, v });
function loft(secs, seg = 48, caps = [false, false]) {
  const pos = [], uv = [], idx = [], R = seg + 1;
  for (const s of secs) for (let j = 0; j <= seg; j++) {
    const th = j / seg * TAU, ca = Math.cos(th), sa = Math.sin(th);
    pos.push(s.c.x + s.x.x * s.a * ca + s.z.x * s.b * sa, s.c.y + s.x.y * s.a * ca + s.z.y * s.b * sa, s.c.z + s.x.z * s.a * ca + s.z.z * s.b * sa);
    uv.push(j / seg, s.v);
  }
  for (let i = 0; i < secs.length - 1; i++) for (let j = 0; j < seg; j++) { const a = i * R + j, b = a + 1, c = a + R, d = c + 1; idx.push(a, b, c, b, d, c); }
  const cap = (i, top) => { const s = secs[i], ci = pos.length / 3; pos.push(s.c.x, s.c.y, s.c.z); uv.push(.25, s.v); for (let j = 0; j < seg; j++) { const a = i * R + j; if (top) idx.push(ci, a + 1, a); else idx.push(ci, a, a + 1); } };
  if (caps[0]) cap(0, true); if (caps[1]) cap(secs.length - 1, false);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  g.userData = { secs, seg, caps }; // kept so the live engine can re-pose this surface every frame
  return g;
}
function torsoSecs(y0, y1, fn, step = .8, vOf = null) {
  const out = [], n = Math.max(2, Math.ceil((y0 - y1) / step));
  for (let i = 0; i <= n; i++) { const y = lerp(y0, y1, i / n), w = fn(y); const sc = sec(new THREE.Vector3(0, y, w.cz), X, Z, w.a, w.b, vOf ? vOf(y) : i / n); sc.bind = { k: 't', y, cz: w.cz }; out.push(sc); }
  return out;
}
function tubeSecs(limb, t0, t1, rfn, n = 40) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = lerp(t0, t1, i / n), { c, d } = limb.frame(t);
    const x = new THREE.Vector3().crossVectors(ZREF, d).normalize(), z = new THREE.Vector3().crossVectors(d, x).normalize(), r = rfn(t, i / n);
    const sc = sec(c, x, z, r, r * .94, i / n); sc.bind = { k: 'l', which: limb.which, side: limb.side, t }; out.push(sc);
  }
  return out;
}

const BODY_MAT = () => new THREE.MeshStandardMaterial({ color: '#E2D9CB', roughness: .7, metalness: 0 }); // ivory plaster dress-form
export function buildBody(body) {
  const g = new THREE.Group(), mat = BODY_MAT(), s = body.s;
  g.add(new THREE.Mesh(loft(torsoSecs(body.neckTop, body.crotchY, y => body.torso(y), 1.1), 40, [true, true]), mat));
  for (const side of [1, -1]) {
    const arm = body.arms[side], leg = body.legs[side];
    g.add(new THREE.Mesh(loft(tubeSecs(arm, 0, 1, t => arm.r(t), 26), 18, [true, true]), mat));
    g.add(new THREE.Mesh(loft(tubeSecs(leg, 0, 1, t => leg.r(t), 28), 22, [true, true]), mat));
    const hand = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 16), mat); hand.scale.set(2.6 * s, 8 * s, 4.4 * s); hand.position.copy(arm.hand); g.add(hand);
    const foot = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mat); foot.scale.set(4.3 * s, 3 * s, 11 * s); foot.position.copy(leg.ankle).add(new THREE.Vector3(0, -3 * s, 5 * s)); g.add(foot);
  }
  const head = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 20), mat); head.scale.set(7.6 * s, 10.6 * s, 9.4 * s); head.position.copy(body.headC); g.add(head);
  return g;
}

// ---------------------------------------------------------------- catalogue garment shapes
function easeAt(body, e, y) {
  const Zn = body.zoneY, pts = [[Zn.shoulder, e.shoulder ?? 0], [Zn.chest, e.chest ?? .1], [Zn.waist, e.waist ?? .1], [Zn.hip, e.hip ?? .1]];
  if (y >= pts[0][0]) return pts[0][1];
  for (let i = 0; i < 3; i++) { const [y0, e0] = pts[i], [y1, e1] = pts[i + 1]; if (y >= y1) return lerp(e1, e0, (y - y1) / (y0 - y1)); }
  return pts[3][1];
}
function topShape(body, g, layer = 0) {
  const ov = ovOf(g), pad = .9 + (g.gsm || 180) / 450 + layer, Zn = body.zoneY;
  const raw = y => { const w = body.torso(Math.max(y, Zn.hip)), m = y > body.shY + 3 ? 1 : em(easeAt(body, g.ease, y)); return { a: w.a * m + pad, b: w.b * m + pad, cz: w.cz }; };
  const C = raw(Zn.chest), Hh = raw(Zn.hip);
  return y => {
    const w = raw(y);
    if (!g.fitted && y < Zn.chest) { const k = clamp((Zn.chest - y) / (Zn.chest - Zn.hip), 0, 1); w.a = Math.max(w.a, lerp(C.a, Hh.a, k) * .985); w.b = Math.max(w.b, lerp(C.b, Hh.b, k) * .985); }
    const dy = Math.abs(y - (body.shY - 1)); if (dy < 5) w.a += ov * 3.5 * (1 - dy / 5);
    if (y < Zn.hip) { const k = (Zn.hip - y) / body.pr.torso * (g.flare || 0); w.a *= 1 + k; w.b *= 1 + k * .85; }
    return w;
  };
}
const SLEEVE_END = { short: ov => .2 + .4 * (.42 + ov * .3), elbow: () => .58, threeq: () => .82, long: () => 1.03 };
function sleeveR(body, side, g) {
  const arm = body.arms[side], ov = ovOf(g), ec = g.ease.chest ?? .1;
  return t => { let r = arm.r(t) * (1 + clamp(ec, -.05, .5) * .7) + 1.3 + ov * 2; if (g.sleeve === 'long' && (g.cuffW ?? .58) < .55 && t > .9) r = lerp(r, arm.r(t) + 1, smooth01((t - .9) / .1)); return r; };
}
const LEG_SHAPE = { skinny: [.62, .5], slim: [.7, .56], straight: [.8, .74], wide: [1.02, 1.1], jogger: [.72, .5], cargo: [.9, .84] };

// ---------------------------------------------------------------- textures
const TILE_CM = { stripes: 5, pinstripe: 1.6, check: 9, denim: 1.2, heather: 1.4, knit: 1, linen: 1.3, floral: 9, motif: 7 };
function fabric(g, W, H, circ, hcm) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'); x.fillStyle = g.color; x.fillRect(0, 0, W, H);
  if (TILE_KINDS.has(g.pattern)) { const cm = TILE_CM[g.pattern] || 2, p = x.createPattern(fabricTile(g.pattern, g.color, g.accent), 'repeat'); p.setTransform(new DOMMatrix().scaleSelf(cm * W / circ / 64, cm * H / hcm / 64)); x.fillStyle = p; x.fillRect(0, 0, W, H); }
  return { c, x, W, H, pu: W / circ, pv: H / hcm };
}
function toTex(canvas) { const t = new THREE.CanvasTexture(canvas); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.anisotropy = 8; t.wrapS = THREE.RepeatWrapping; return t; }
function btn(x, cx, cy, r, col) { x.fillStyle = col; x.beginPath(); x.arc(cx, cy, r, 0, TAU); x.fill(); x.fillStyle = 'rgba(0,0,0,.35)'; x.beginPath(); x.arc(cx, cy, r * .35, 0, TAU); x.fill(); }
function dashed(x, col, w, dash) { x.strokeStyle = col; x.lineWidth = w; x.setLineDash(dash); }
function band(x, W, y0, y1, col) { x.fillStyle = col; x.fillRect(0, y0, W, y1 - y0); }

function topTexture(g, body, yTop, yBot, heat) {
  const circ = TAU * body.torso(body.zoneY.chest).a * 1.05, hcm = yTop - yBot;
  const F = fabric(g, 1024, 1024, circ, hcm), { x, W, H, pu, pv } = F, Zn = body.zoneY;
  const X0 = W * .25, Xc = cm => X0 - cm * pu, Yy = y => (yTop - y) * pv;
  const dark = shade(g.color, -.38), light = shade(g.color, .3);
  if (g.pattern === 'colorblock') { band(x, W, Yy(body.yOfT(.56)), H, g.accent); band(x, W, Yy(body.yOfT(.56)) - 3, Yy(body.yOfT(.56)) + 3, 'rgba(255,255,255,.5)'); }
  if (['hoodie', 'sweater'].includes(g.type) || g.style === 'bomber') { band(x, W, H - 7 * pv, H, 'rgba(0,0,0,.2)'); x.fillStyle = 'rgba(0,0,0,.18)'; for (let i = 0; i < W; i += .9 * pu) x.fillRect(i, H - 7 * pv, 1.5, 7 * pv); }
  const placket = (len, every, col, r = .55) => { dashed(x, dark, 2, []); x.beginPath(); x.moveTo(Xc(1.6), 0); x.lineTo(Xc(1.6), Yy(yTop - len)); x.stroke(); for (let y = yTop - 4; y > yTop - len + 2; y -= every) btn(x, X0, Yy(y), r * pu, col); };
  switch (g.type) {
    case 'tee': case 'sweater': band(x, W, 0, 2.2 * pv, shade(g.color, -.15));
      if (g.graphic) { x.save(); x.translate(X0, Yy(Zn.chest + 5)); x.scale(-1, 1); const s = 9 * pu; x.strokeStyle = g.accent; x.lineWidth = s * .08; x.beginPath(); x.moveTo(0, -s * .6); x.lineTo(s * .55, s * .35); x.lineTo(-s * .55, s * .35); x.closePath(); x.stroke(); x.fillStyle = g.accent; x.font = `800 ${s * .3}px Inter, sans-serif`; x.textAlign = 'center'; x.fillText(g.graphic, 0, s * .8); x.restore(); }
      break;
    case 'polo': placket(14, 6, light); break;
    case 'shirt': placket(hcm, 9, g.style === 'denim' ? '#b87333' : light);
      dashed(x, dark, 2, [6, 4]); x.strokeRect(Xc(13), Yy(Zn.chest + 10), 8 * pu, 11 * pv);
      if (g.pattern === 'check' || g.fit === 'oversized') x.strokeRect(Xc(-5), Yy(Zn.chest + 10), 8 * pu, 11 * pv);
      break;
    case 'hoodie': {
      const y0 = Yy(yBot + 26), y1 = Yy(yBot + 8); x.fillStyle = 'rgba(0,0,0,.1)'; x.beginPath(); x.moveTo(Xc(12), y0); x.lineTo(Xc(-12), y0); x.lineTo(Xc(-16), y1); x.lineTo(Xc(16), y1); x.closePath(); x.fill(); dashed(x, dark, 2, []); x.stroke();
      if (g.graphic) { x.save(); x.translate(X0, Yy(Zn.chest + 3)); x.scale(-1, 1); x.fillStyle = g.accent; x.font = `800 ${4 * pu}px Inter, sans-serif`; x.textAlign = 'center'; x.fillText(g.graphic, 0, 0); x.restore(); }
      x.strokeStyle = shade(g.color, .45); x.lineWidth = .7 * pu; x.setLineDash([]); for (const s of [-3.5, 3.5]) { x.beginPath(); x.moveTo(Xc(s), 0); x.lineTo(Xc(s), 22 * pv); x.stroke(); btn(x, Xc(s), 22 * pv, .6 * pu, '#c9ced6'); }
      break;
    }
    case 'jacket':
      if (g.style === 'bomber') { x.fillStyle = '#c9ced6'; x.fillRect(X0 - .5 * pu, 0, 1 * pu, H); }
      else { placket(hcm, 10, '#b87333', .75); dashed(x, '#d98b3a', 2, [6, 4]); x.beginPath(); x.moveTo(0, Yy(body.shY - 6)); x.lineTo(W, Yy(body.shY - 6)); x.stroke();
        for (const s of [-1, 1]) { x.fillStyle = 'rgba(0,0,0,.14)'; x.fillRect(Xc(s > 0 ? 13 : -4), Yy(Zn.chest + 7), 9 * pu, 6 * pv); x.strokeRect(Xc(s > 0 ? 13 : -4), Yy(Zn.chest + 7), 9 * pu, 6 * pv); } }
      break;
    case 'kurta': placket(22, 7, g.accent, .5);
      band(x, W, H - 8 * pv, H, g.accent); x.fillStyle = shade(g.color, -.2); for (let i = 0; i < W; i += 3 * pu) { x.beginPath(); x.arc(i, H - 4 * pv, .7 * pu, 0, TAU); x.fill(); }
      x.globalCompositeOperation = 'destination-out'; for (const u of [0, .5, 1]) x.fillRect(u * W - .4 * pu, H - 26 * pv, .8 * pu, 26 * pv); x.globalCompositeOperation = 'source-over';
      break;
    case 'dress':
      band(x, W, Yy(Zn.waist + 2), Yy(Zn.waist - 1), shade(g.color, -.3));
      if (g.pattern === 'motif') { band(x, W, H - 12 * pv, H, g.accent); band(x, W, Yy(Zn.waist + 3), Yy(Zn.waist - 2), g.accent); }
      if (g.style === 'wrap') { x.strokeStyle = shade(g.color, -.3); x.lineWidth = 4; x.setLineDash([]); x.beginPath(); x.moveTo(Xc(8), 0); x.quadraticCurveTo(Xc(2), Yy(Zn.chest), Xc(-12), Yy(Zn.waist)); x.stroke(); }
      break;
  }
  // necklines are cut out of the front
  x.globalCompositeOperation = 'destination-out';
  if (g.neck === 'v') { x.beginPath(); x.moveTo(Xc(-7), 0); x.lineTo(Xc(7), 0); x.lineTo(X0, 15 * pv); x.closePath(); x.fill(); }
  if (g.neck === 'scoop') { x.beginPath(); x.ellipse(X0, 0, 10 * pu, 11 * pv, 0, 0, TAU); x.fill(); }
  x.globalCompositeOperation = 'source-over';
  if (heat) for (const [y, col] of heat) band(x, W, Yy(y + 2.5), Yy(y - 2.5), col);
  return toTex(F.c);
}
function limbTexture(g, circ, hcm, cuff, heat = []) {
  const F = fabric(g, 512, 512, circ, hcm), { x, W, H, pv } = F;
  if (cuff) band(x, W, H - cuff[0] * pv, H, cuff[1]);
  for (const [v, col] of heat) band(x, W, v * H - 2.5 * pv, v * H + 2.5 * pv, col);
  return toTex(F.c);
}
function pantsTexture(g, body, yTop, yBot, heat) {
  const circ = TAU * body.torso(body.zoneY.hip).a, F = fabric(g, 1024, 512, circ, yTop - yBot), { x, W, H, pu, pv } = F;
  const X0 = W * .25, Xc = cm => X0 - cm * pu, denim = g.pattern === 'denim', elastic = ['jogger', 'cargo'].includes(g.legShape) || g.type === 'skirt';
  band(x, W, 0, 4 * pv, elastic ? 'rgba(0,0,0,.22)' : 'rgba(0,0,0,.14)');
  if (elastic) { x.fillStyle = 'rgba(0,0,0,.2)'; for (let i = 0; i < W; i += .8 * pu) x.fillRect(i, 0, 1.4, 4 * pv); }
  else { x.fillStyle = shade(g.color, -.2); for (const u of [.05, .17, .33, .45, .6, .75, .9]) x.fillRect(u * W, 0, 1.2 * pu, 6 * pv); btn(x, X0, 2 * pv, .8 * pu, denim ? '#b87333' : shade(g.color, .3));
    dashed(x, denim ? '#d98b3a' : shade(g.color, -.4), 2, [6, 4]); x.beginPath(); x.moveTo(Xc(-2), 4 * pv); x.lineTo(Xc(-2), H * .75); x.quadraticCurveTo(Xc(-2), H * .9, X0, H * .92); x.stroke();
    for (const s of [1, -1]) { x.beginPath(); x.moveTo(Xc(s * 8), 4 * pv); x.quadraticCurveTo(Xc(s * 10), H * .45, Xc(s * 16), H * .55); x.stroke(); } }
  if (heat) for (const [y, col] of heat) band(x, W, (yTop - y - 2.5) * pv, (yTop - y + 2.5) * pv, col);
  return toTex(F.c);
}
function legTexture(g, side, circ, hcm, heat) {
  const F = fabric(g, 512, 1024, circ, hcm), { x, W, H, pu, pv } = F, denim = g.pattern === 'denim';
  const outerU = side > 0 ? 0 : .5;
  if (denim) {
    const rg = x.createRadialGradient(W * .25, H * .42, 2, W * .25, H * .42, 14 * pu); rg.addColorStop(0, 'rgba(255,255,255,.18)'); rg.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = rg; x.fillRect(0, 0, W, H);
    dashed(x, '#d98b3a', 2, [6, 4]); for (const u of [outerU, outerU + 1]) { x.beginPath(); x.moveTo(u * W, 0); x.lineTo(u * W, H); x.stroke(); }
  } else if (g.legShape !== 'jogger' && g.legShape !== 'cargo') { x.fillStyle = 'rgba(255,255,255,.12)'; x.fillRect(W * .25 - 1, 0, 2, H); }
  if (g.legShape === 'cargo') { const cx = outerU * W; x.fillStyle = 'rgba(0,0,0,.16)'; for (const o of [cx, cx + W]) { x.fillRect(o - 7 * pu, H * .32, 14 * pu, 18 * pv); } }
  band(x, W, H - (g.legShape === 'jogger' ? 8 : 3) * pv, H, g.legShape === 'jogger' ? 'rgba(0,0,0,.25)' : 'rgba(0,0,0,.14)');
  for (const [v, col] of heat || []) band(x, W, v * H - 2.5 * pv, v * H + 2.5 * pv, col);
  return toTex(F.c);
}

function garmentMesh(geo, tex, opts = {}) {
  const g = new THREE.Group();
  const outer = new THREE.MeshStandardMaterial({ map: tex, roughness: opts.rough ?? .82, metalness: 0, side: THREE.FrontSide, alphaTest: .35, transparent: false });
  const inner = new THREE.MeshStandardMaterial({ map: tex, color: '#55586a', roughness: .95, side: THREE.BackSide, alphaTest: .35 });
  g.add(new THREE.Mesh(geo, outer), new THREE.Mesh(geo, inner));
  return g;
}
const ROUGH = { denim: .92, heather: .95, knit: .9, linen: .9, check: .9, solid: .78 };

// ---------------------------------------------------------------- imported garments: photo projection
function srcOf(img, lm, person) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(delight(img), 0, 0); // photo lighting removed: the 3D scene relights it
  const S = makeFrame(lm, w, h, null), src = { S, data: x.getImageData(0, 0, w, h).data, w, h, occ: null };
  if (person) {
    // In worn photos the sleeves hang beside or cross the body. Mask the arms so they are
    // neither counted as torso width nor painted onto the chest.
    const m = document.createElement('canvas'); m.width = w; m.height = h; const mx = m.getContext('2d', { willReadFrequently: true });
    mx.strokeStyle = '#000'; mx.lineCap = mx.lineJoin = 'round'; mx.lineWidth = S.torsoPx * .23;
    for (const side of [1, -1]) { const A = S.arm[side], p0 = A.pt(.3), p1 = A.pt(1), p2 = A.pt(2.08); mx.beginPath(); mx.moveTo(p0.x, p0.y); mx.lineTo(p1.x, p1.y); mx.lineTo(p2.x, p2.y); mx.stroke(); }
    const md = mx.getImageData(0, 0, w, h).data, occ = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) occ[i] = md[i * 4 + 3] > 100 ? 1 : 0;
    src.occ = occ;
  }
  return src;
}
function scanRow(src, c, n, lim, useOcc) {
  let lo = null, hi = null, rs = 0, gs = 0, bs = 0, cnt = 0; const { data, w, h } = src, occ = useOcc && src.occ;
  for (let k = -lim; k <= lim; k += 1) {
    const px = Math.round(c.x + n.x * k), py = Math.round(c.y + n.y * k);
    if (px < 0 || py < 0 || px >= w || py >= h) continue;
    const q = py * w + px, i = q * 4; if (data[i + 3] < 70 || (occ && occ[q])) continue;
    if (lo === null) lo = k; hi = k; if ((cnt++ & 3) === 0) { rs += data[i]; gs += data[i + 1]; bs += data[i + 2]; }
  }
  if (lo === null || hi - lo < 3) return null;
  const m = Math.max(1, Math.ceil(cnt / 4));
  return { c, n, lo, hi, avg: [rs / m * .9, gs / m * .9, bs / m * .9], occ: !!occ };
}
/** rowAt(src, v) -> {c, n, lim}. Returns {tex, rows (front scan rows)}. */
function projectTexture(front, back, rowAt, Wt, Ht, useOcc = false) {
  const cv = document.createElement('canvas'); cv.width = Wt; cv.height = Ht;
  const cx = cv.getContext('2d'), out = cx.createImageData(Wt, Ht), o = out.data;
  const rows = [];
  const px = (src, r, k) => { const x = Math.round(r.c.x + r.n.x * k), y = Math.round(r.c.y + r.n.y * k); return x < 0 || y < 0 || x >= src.w || y >= src.h ? -1 : y * src.w + x; };
  const sample = (src, r, f, k0) => {
    const k = r.lo + (.02 + f * .96) * (r.hi - r.lo);
    let q = px(src, r, k);
    if (q >= 0 && r.occ && src.occ[q]) {
      // arm in the way: garments are near-symmetric, so first borrow the mirror-image spot across the body's centre line
      const qm = -k >= r.lo && -k <= r.hi ? px(src, r, -k) : -1;
      if (qm >= 0 && !src.occ[qm] && src.data[qm * 4 + 3] > 70) { const i = qm * 4; o[k0] = src.data[i]; o[k0 + 1] = src.data[i + 1]; o[k0 + 2] = src.data[i + 2]; o[k0 + 3] = src.data[i + 3]; return; }
      q = -1; for (let d = 1; d < r.hi - r.lo; d++) { for (const kk of [k - d, k + d]) { if (kk < r.lo || kk > r.hi) continue; const qq = px(src, r, kk); if (qq >= 0 && !src.occ[qq] && src.data[qq * 4 + 3] > 70) { q = qq; break; } } if (q >= 0) break; }
    }
    if (q < 0) { o[k0] = r.avg[0]; o[k0 + 1] = r.avg[1]; o[k0 + 2] = r.avg[2]; o[k0 + 3] = 255; return; }
    const i = q * 4; o[k0] = src.data[i]; o[k0 + 1] = src.data[i + 1]; o[k0 + 2] = src.data[i + 2]; o[k0 + 3] = src.data[i + 3];
  };
  for (let y = 0; y < Ht; y++) {
    const v = (y + .5) / Ht, fq = rowAt(front, v), fr = fq && scanRow(front, fq.c, fq.n, fq.lim, useOcc);
    const bq = back && rowAt(back, v), br = bq && scanRow(back, bq.c, bq.n, bq.lim, useOcc);
    rows.push(fr);
    if (!fr && !br) continue;
    for (let j = 0; j < Wt; j++) {
      const u = (j + .5) / Wt, f = (1 + Math.cos(u * TAU)) / 2, k0 = (y * Wt + j) * 4;
      if (u < .5) { if (fr) sample(front, fr, f, k0); }
      else if (br) sample(back, br, f, k0);
      else if (fr) { o[k0] = fr.avg[0]; o[k0 + 1] = fr.avg[1]; o[k0 + 2] = fr.avg[2]; o[k0 + 3] = 255; }
    }
  }
  cx.putImageData(out, 0, 0);
  return { tex: toTex(cv), rows };
}
function ratioFn(rows, halfAt, lo = 1.03, hi = 2.8) {
  const n = rows.length, raw = rows.map((r, i) => r ? clamp((r.hi - r.lo) / 2 / halfAt((i + .5) / n), lo, hi) : null);
  let last = lo; const filled = raw.map(v => (v == null ? last : (last = v)));
  // median then mean over ~5% of the height: removes ridges from hands, pockets and folds in the photo
  const W = Math.max(3, Math.round(n * .025));
  const med = filled.map((_, i) => { const w = filled.slice(Math.max(0, i - W), i + W + 1).sort((a, b) => a - b); return w[w.length >> 1]; });
  const sm = med.map((_, i) => { let s = 0, c = 0; for (let k = -W; k <= W; k++) { const q = med[i + k]; if (q != null) { s += q; c++; } } return s / c; });
  return v => sm[clamp(Math.floor(v * n), 0, n - 1)];
}
const armS = t => t < .2 ? (t - .2) / .4 : t < .6 ? (t - .2) / .4 : 1 + (t - .6) / .4;

const BOTTOM_KINDS = new Set(['pants', 'skirt']);
function importedParts(G) {
  if (G._parts) return G._parts;
  const person = G.mode === 'person';
  const front = srcOf(G.canvas, G.srcLm, person), back = G.back ? srcOf(G.back.canvas, G.back.srcLm, G.back.mode === 'person') : null;
  const S = front.S, tOf = p => ((p.x - S.SC.x) * S.d.x + (p.y - S.SC.y) * S.d.y) / S.torsoPx;
  const tTop = clamp(tOf({ x: front.w / 2, y: 0 }), -.4, 1.2), tBot = clamp(tOf({ x: front.w / 2, y: front.h }), tTop + .2, 4);
  const k = G.kind, parts = { torso: null, limbs: [] };
  const clean = G.mode === 'clean'; // straightened view: sleeves stand clear of the torso, so don't scan out into them
  const torsoRow = (tA, tB, wide) => (src, v) => { const t = lerp(tA, tB, v); return { c: src.S.at(t, 0), n: src.S.uAt(t), lim: src.S.bodyHalf(t) * (t < .35 ? 1.3 : t > 1 ? wide : clean ? 1.4 : 1.9) }; };
  const torso = (tA, tB, wide) => { const p = projectTexture(front, back, torsoRow(tA, tB, wide), 1024, 1024, person); p.tex.userData.keep = true; return { tA, tB, tex: p.tex, ratio: ratioFn(p.rows, v => S.bodyHalf(lerp(tA, tB, v))) }; };
  const legs = () => { for (const side of [1, -1]) {
    const rowAt = (src, v) => { const s2 = lerp(-.04, 1.03, v) * 2, L = src.S.legs[side], o = src.S.legOut(side, L.dir(s2)); return { c: L.pt(s2), n: { x: o.x * side, y: o.y * side }, lim: src.S.legHalf * (s2 < .7 ? 1.2 : 1.6) }; };
    const p = projectTexture(front, back, rowAt, 512, 1024); p.tex.userData.keep = true;
    parts.limbs.push({ which: 'leg', side, t0: -.04, t1: 1.03, tex: p.tex, ratio: ratioFn(p.rows, () => S.legHalf, 1.02, 1.9) });
  } };
  const arms = t1 => { for (const side of [1, -1]) {
    const rowAt = (src, v) => { const s2 = armS(lerp(.12, t1, v)), A = src.S.arm[side], o = src.S.armOut(side, A.dir(s2)); return { c: A.pt(s2), n: { x: o.x * side, y: o.y * side }, lim: src.S.torsoPx * .17 }; };
    const p = projectTexture(front, back, rowAt, 512, 512); p.tex.userData.keep = true;
    parts.limbs.push({ which: 'arm', side, t0: .12, t1, tex: p.tex, ratio: ratioFn(p.rows, () => S.torsoPx * .085, 1.05, 2.2) });
  } };
  if (k === 'pants') { parts.torso = torso(Math.max(tTop, .55), 1.16, 1.4); legs(); }
  else if (k === 'skirt') parts.torso = torso(Math.max(tTop, .55), tBot, 2.9);
  else if (k === 'set') { parts.torso = torso(Math.max(tTop, -.3), tBot > 1.5 ? 1.16 : tBot, 1.4); arms(1.03); if (tBot > 1.5) legs(); }
  else { parts.torso = torso(Math.max(tTop, -.3), tBot, 2.9); if (['short', 'long', 'dress'].includes(k)) arms(k === 'long' ? 1.03 : .52); }
  return (G._parts = parts);
}

/** AI meshes can have small gaps (hem overlaps, thin folds). A thin liner in the garment's own colour sits just
 *  over the body under the covered area, so a gap reads as fabric instead of showing the body through it. */
function glbLiner(body, G) {
  const k = G.kind, g = new THREE.Group(), off = .7;
  const c = document.createElement('canvas'); c.width = c.height = 48; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(G.canvas, 0, 0, 48, 48);
  const d = x.getImageData(0, 0, 48, 48).data; let r = 0, gg = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
  const mat = new THREE.MeshStandardMaterial({ color: n ? new THREE.Color(`rgb(${r / n * .8 | 0},${gg / n * .8 | 0},${b / n * .8 | 0})`) : '#333', roughness: .95 });
  const add = geo => g.add(new THREE.Mesh(geo, mat));
  const top = !BOTTOM_KINDS.has(k), legs = k === 'pants' || k === 'set', arm = ['long', 'dress', 'set'].includes(k) ? .92 : k === 'short' ? .35 : 0;
  const y0 = top ? body.shY - 1 : body.zoneY.waist - 1, y1 = legs ? body.crotchY + 2 : k.startsWith('dress') || k === 'skirt' ? body.zoneY.hip : body.zoneY.waist - 3;
  add(loft(torsoSecs(y0, y1, y => { const w = body.torso(y); return { a: w.a + off, b: w.b + off, cz: w.cz }; }, 1), 40));
  for (const side of [1, -1]) {
    if (legs) { const L = body.legs[side]; add(loft(tubeSecs(L, Math.max(.02, L.crotchT || 0), .95, t => L.r(t) + off, 24), 24)); }
    if (arm) { const A = body.arms[side]; add(loft(tubeSecs(A, .1, arm, t => A.r(t) + off, 16), 20)); }
  }
  return g;
}
function buildImported(body, G, layer = 0) {
  if (G.glbAsset) { // AI-generated 3D garment, photo-sharp and bound to the skeleton
    const grp = new THREE.Group(), bg = new BoundGarment(G.glbAsset, G, body);
    bg.apply(studioPose(body)); grp.add(bg.mesh, glbLiner(body, G)); return grp;
  }
  const k = G.kind, grp = new THREE.Group(), P = importedParts(G), sc = G.scale || 1, pad = 1 + (BOTTOM_KINDS.has(k) || k === 'set' ? 0 : layer);
  const { tA, tB, ratio } = P.torso;
  let yTop = body.yOfT(tA), yBot = body.yOfT(tB);
  if (!BOTTOM_KINDS.has(k)) yTop = Math.min(yTop, body.shY + 6);
  const vOf = y => clamp((body.tOfY(y) - tA) / (tB - tA), 0, 1);
  const fn = y => { const w = body.torso(Math.max(y, body.zoneY.hip)), r = (y > body.shY + 3 ? Math.min(ratio(vOf(y)), 1.12) : ratio(vOf(y))) * sc; return { a: w.a * r + pad, b: w.b * Math.pow(r, .75) + pad, cz: w.cz }; };
  grp.add(garmentMesh(loft(torsoSecs(yTop, yBot, fn, 1, vOf), 56, [false, k === 'pants' || k === 'set']), P.torso.tex));
  for (const L of P.limbs) {
    const limb = L.which === 'arm' ? body.arms[L.side] : body.legs[L.side];
    const geo = loft(tubeSecs(limb, L.t0, L.t1, (t, v) => limb.r(t) * L.ratio(v) * sc + .8, 30), 28);
    grp.add(garmentMesh(geo, L.tex));
  }
  return grp;
}

function buildCatalog(body, it, rep, layer = 0, labG = null) {
  const g = it.spec, grp = new THREE.Group(), Zn = body.zoneY, rough = ROUGH[g.pattern] ?? .82;
  const heatCol = z => '#' + new THREE.Color(VERDICT_COLOR[z.verdict]).getHexString();
  const zoneTint = z => { const c = new THREE.Color(VERDICT_COLOR[z.verdict]); return `rgba(${c.r * 255 | 0},${c.g * 255 | 0},${c.b * 255 | 0},.6)`; };
  const lab = (z, p, a) => { if (!labG) return; const col = heatCol(z); const s = label(zoneText(z), col); s.position.set(a + 14, p.y, p.z); labG.add(s, leader(p, new THREE.Vector3(a + 14, p.y, p.z), col)); };
  if (it.cat === 'bottom' && g.type !== 'skirt') {
    const T = body.pr.torso, yW = body.hipY + .18 * T, pad = .8 + (g.gsm || 300) / 500;
    const fn = y => { const w = body.torso(Math.max(y, body.crotchY + 1)), e = y > Zn.hip ? lerp(g.ease.hip ?? .1, g.ease.waist ?? 0, (y - Zn.hip) / (yW - Zn.hip)) : g.ease.hip ?? .1; return { a: w.a * em(e) + pad, b: w.b * em(e) + pad, cz: w.cz }; };
    const zY = { waist: yW - 2, hip: Zn.hip };
    const heat = rep ? rep.zones.filter(z => zY[z.k]).map(z => [zY[z.k], zoneTint(z)]) : null;
    grp.add(garmentMesh(loft(torsoSecs(yW, body.crotchY, fn, 1), 52, [false, true]), pantsTexture(g, body, yW, body.crotchY, heat), { rough }));
    const shp = LEG_SHAPE[g.legShape] || LEG_SHAPE.straight;
    for (const side of [1, -1]) {
      const leg = body.legs[side], tc = leg.crotchT, r = (g.inseamCm || 78) / body.pr.inseam, tEnd = clamp(tc + r * (1 - tc), .2, 1.03);
      const eT = clamp(g.ease.thigh ?? .1, -.05, .6), thighG = leg.r(tc) * (1 + eT * .9) + pad;
      const rfn = t => { const rb = leg.r(t), base = rb * (1 + eT * .9) + pad; if (t < .3) return base; const target = thighG * (t < .5 ? lerp(1, shp[0], (t - .3) / .2) : lerp(shp[0], shp[1], (t - .5) / .5)); let rr = Math.max(rb + .8, lerp(base, target, smooth01((t - .3) / .2))); if (g.legShape === 'jogger' && t > tEnd - .06) rr = rb + .9; return rr; };
      const heatL = rep ? rep.zones.filter(z => z.k === 'thigh' || z.k === 'inseam').map(z => [z.k === 'thigh' ? (tc + .12 + .04) / (tEnd + .04) : .97, zoneTint(z)]) : [];
      grp.add(garmentMesh(loft(tubeSecs(leg, -.04, tEnd, rfn, 32), 28), legTexture(g, side, TAU * thighG, leg.len * (tEnd + .04), heatL), { rough }));
      if (rep && side > 0) for (const z of rep.zones.filter(z => z.k === 'thigh' || z.k === 'inseam')) { const t = z.k === 'thigh' ? tc + .12 : tEnd - .02, f = leg.frame(t); lab(z, f.c.clone().add(new THREE.Vector3(rfn(t), 0, 0)), f.c.x + rfn(t)); }
    }
    if (rep) for (const z of rep.zones.filter(z => zY[z.k])) { const w = fn(zY[z.k]); lab(z, new THREE.Vector3(w.a, zY[z.k], w.cz), w.a + 8); }
    return grp;
  }
  if (g.type === 'skirt') {
    const yW = Zn.waist, yH = yW - g.lengthCm, pad = .8;
    const fn = y => { const w = body.torso(Math.max(y, Zn.hip)), e = y > Zn.hip ? lerp(g.ease.hip ?? .1, g.ease.waist ?? 0, (y - Zn.hip) / (yW - Zn.hip)) : g.ease.hip ?? .1; let a = w.a * em(e) + pad, b = w.b * em(e) + pad; if (y < Zn.hip) { const k = (Zn.hip - y) / body.pr.torso * (g.flare ?? .5); a *= 1 + k; b *= 1 + k * .8; } return { a, b, cz: w.cz }; };
    const zY = { waist: yW - 2, hip: Zn.hip }, heat = rep ? rep.zones.filter(z => zY[z.k]).map(z => [zY[z.k], zoneTint(z)]) : null;
    grp.add(garmentMesh(loft(torsoSecs(yW, yH, fn, 1), 56), pantsTexture(g, body, yW, yH, heat), { rough }));
    if (rep) for (const z of rep.zones.filter(z => zY[z.k])) { const w = fn(zY[z.k]); lab(z, new THREE.Vector3(w.a, zY[z.k], w.cz), w.a + 8); }
    return grp;
  }
  // tops & dresses
  const fn = topShape(body, g, layer), yTop = body.shY + 5.6, yBot = body.shY + 5 - g.lengthCm, ov = ovOf(g);
  const zY = { shoulder: Zn.shoulder, chest: Zn.chest, waist: Zn.waist, hip: Math.max(Zn.hip, yBot + 4), length: yBot + 1.5 };
  const heat = rep ? rep.zones.map(z => [zY[z.k], zoneTint(z)]) : null;
  grp.add(garmentMesh(loft(torsoSecs(yTop, yBot, fn, 1), 56), topTexture(g, body, yTop, yBot, heat), { rough: g.style === 'bomber' ? .45 : rough }));
  if (g.sleeve !== 'none') for (const side of [1, -1]) {
    const arm = body.arms[side], t1 = SLEEVE_END[g.sleeve || 'short'](ov), rfn = sleeveR(body, side, g);
    const cuff = g.type === 'kurta' || (g.type === 'dress' && g.pattern === 'motif') ? [5, g.accent] : g.sleeve === 'long' ? [5, 'rgba(0,0,0,.16)'] : [2, 'rgba(0,0,0,.14)'];
    grp.add(garmentMesh(loft(tubeSecs(arm, .08, t1, rfn, 26), 24), limbTexture(g, TAU * rfn(.3), arm.len * (t1 - .08), cuff), { rough }));
  }
  if (['shirt', 'polo', 'kurta'].includes(g.type) || (g.type === 'jacket' && g.style !== 'bomber')) {
    const nk = y => { const w = body.torso(y); return { a: w.a + 1.6, b: w.b + 1.6, cz: w.cz }; };
    const col = { ...g, pattern: g.type === 'kurta' ? 'solid' : g.pattern, color: shade(g.color, g.type === 'polo' ? -.05 : .05) };
    grp.add(garmentMesh(loft(torsoSecs(body.shY + 9.5, body.shY + 4.5, nk, .5), 48), limbTexture(col, 40, 5, null), { rough }));
  }
  if (g.neck === 'hood') {
    // lowered hood: a thick cowl that rolls around the back of the neck (a body-bound surface, so it follows in live try-on)
    const cowl = y => { const w = body.torso(y), u = clamp((y - (body.shY + 2)) / 10, 0, 1), bulge = Math.sin(u * Math.PI); return { a: w.a + 2 + bulge * 4.5, b: w.b + 2.5 + bulge * 5, cz: w.cz - 1.5 - bulge * 2.5 }; };
    grp.add(garmentMesh(loft(torsoSecs(body.shY + 12.5, body.shY + 2.5, cowl, .5), 48), limbTexture({ ...g, color: shade(g.color, -.12), pattern: g.pattern === 'colorblock' ? 'solid' : g.pattern }, 70, 10, null), { rough }));
  }
  if (g.style === 'bomber') {
    const s = body.s, torus = new THREE.Mesh(new THREE.TorusGeometry(7.6 * s, 1.6 * s, 18, 48), new THREE.MeshStandardMaterial({ color: shade(g.color, -.12), roughness: .9 }));
    torus.rotation.x = Math.PI / 2; torus.position.set(0, body.shY + 5.5, -.6); torus.scale.set(1, 1, .8); torus.userData.rigid = true; grp.add(torus);
  }
  if (rep) for (const z of rep.zones) { const y = zY[z.k]; if (y == null) continue; const w = fn(y); lab(z, new THREE.Vector3(w.a, y, w.cz), w.a + 10); }
  return grp;
}

/** Builds every garment of an outfit in the neutral A-pose body space (cm). */
export function buildOutfitGroup(body, items, reports = {}, opts = {}, labG = null) {
  const grp = new THREE.Group(), order = { bottom: 0, dress: 1, top: 2 };
  // a top worn over bottoms sits one fabric layer further out so the waistband stays underneath
  const layer = items.some(it => it.cat === 'bottom') ? 2 : 0;
  for (const it of [...items].sort((a, b) => order[a.cat] - order[b.cat])) {
    try { grp.add(it.imported ? buildImported(body, it.imported, layer) : buildCatalog(body, it, opts.heatmap ? reports[it.cat] : null, layer, labG)); }
    catch (e) { console.error('3D garment failed', e); }
  }
  // let the fabric settle under gravity against the body (real drape, hem fall, folds)
  if (opts.drape !== false) {
    const seen = new Set(), t0 = performance.now();
    grp.traverse(o => { if (o.isMesh && o.geometry.userData.secs && !seen.has(o.geometry)) { seen.add(o.geometry); try { drapeGarment(o.geometry, body); } catch (e) { console.warn('drape failed', e); } } });
    grp.userData.drapeMs = Math.round(performance.now() - t0);
  }
  return grp;
}

// ---------------------------------------------------------------- labels
function label(text, col) {
  const c = document.createElement('canvas'), x = c.getContext('2d'); c.width = 512; c.height = 84;
  x.font = '500 32px Inter, sans-serif'; const w = Math.min(500, x.measureText(text).width + 56);
  x.fillStyle = 'rgba(11,10,9,.88)'; x.strokeStyle = 'rgba(242,237,228,.22)'; x.lineWidth = 2; x.beginPath(); x.rect(2, 2, w, 80); x.fill(); x.stroke();
  x.fillStyle = col; x.beginPath(); x.arc(30, 42, 8, 0, TAU); x.fill(); x.fillStyle = '#F2EDE4'; x.textBaseline = 'middle'; x.fillText(text, 48, 44);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.center.set(0, .5); s.scale.set(30, 30 * 84 / 512, 1); s.renderOrder = 10; return s;
}
function leader(a, b, col) { const g = new THREE.BufferGeometry().setFromPoints([a, b]); const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: '#F2EDE4', depthTest: false, transparent: true, opacity: .9 })); l.renderOrder = 9; return l; }
const zoneText = z => z.length ? `${z.label} ${z.diff > 0 ? '+' : ''}${Math.round(z.diff)}cm · ${z.verdict}` : `${z.label} ${z.ease > 0 ? '+' : ''}${Math.round(z.ease * 100)}% · ${z.verdict}`;

// ---------------------------------------------------------------- studio
export class Studio3D {
  constructor(el, opts = {}) {
    this.el = el;
    this.running = false; this.showBody = opts.showBody ?? true;
    // phones: high-DPI screens don't need MSAA, and 1x-1.25x pixel ratio keeps the GPU cool
    const mobile = matchMedia('(pointer:coarse)').matches;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: !mobile, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, mobile ? 1.25 : 1.5)); r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.05;
    el.appendChild(r.domElement);
    const sc = this.scene = new THREE.Scene(); sc.background = new THREE.Color('#0E0C0B'); sc.fog = new THREE.Fog('#0E0C0B', 5, 12);
    this.cam = new THREE.PerspectiveCamera(30, 3 / 4, .05, 60);
    this.root = new THREE.Group(); this.root.scale.setScalar(.01); sc.add(this.root);
    this.bodyG = new THREE.Group(); this.garG = new THREE.Group(); this.labG = new THREE.Group(); this.root.add(this.bodyG, this.garG, this.labG);
    sc.add(new THREE.HemisphereLight('#fff4e6', '#1a1612', .55)); // a single warm spot from above, a soft fill, a gold rim
    const key = new THREE.SpotLight('#ffe9cc', 60, 9, .55, .6, 1.6); key.position.set(.6, 4.2, 2.4); key.target.position.set(0, .9, 0); sc.add(key, key.target);
    const fill = new THREE.DirectionalLight('#f3eee6', .55); fill.position.set(-2.2, 1.4, 1.8); sc.add(fill);
    const backFill = new THREE.DirectionalLight('#f3eee6', .6); backFill.position.set(1.8, 1.4, -2.2); sc.add(backFill); // turn the garment round and the back still reads
    const rim1 = new THREE.DirectionalLight('#e4cc97', 1.4); rim1.position.set(-1.4, 2.2, -2.8); sc.add(rim1); const rim2 = new THREE.DirectionalLight('#e4cc97', .8); rim2.position.set(1.6, 1.8, -2.4); sc.add(rim2);

    // holographic floor
    const fc = document.createElement('canvas'); fc.width = fc.height = 256; const fx = fc.getContext('2d'); const fg = fx.createRadialGradient(128, 128, 2, 128, 128, 128); fg.addColorStop(0, 'rgba(255,226,180,.22)'); fg.addColorStop(.5, 'rgba(255,226,180,.06)'); fg.addColorStop(1, 'rgba(255,226,180,0)'); fx.fillStyle = fg; fx.fillRect(0, 0, 256, 256);
    const ft = new THREE.CanvasTexture(fc); ft.colorSpace = THREE.SRGBColorSpace;
    const floor = new THREE.Mesh(new THREE.CircleGeometry(1.5, 64), new THREE.MeshBasicMaterial({ map: ft, transparent: true, depthWrite: false })); floor.scale.setScalar(.9); floor.rotation.x = -Math.PI / 2; sc.add(floor);

    this.rings = [];
    const ctl = this.controls = new OrbitControls(this.cam, r.domElement);
    ctl.enableDamping = true; ctl.dampingFactor = .08; ctl.minDistance = .7; ctl.maxDistance = 7; ctl.maxPolarAngle = Math.PI * .9; ctl.autoRotateSpeed = 3.2; ctl.enablePan = true; ctl.screenSpacePanning = true;
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(el); this.resize();
    // render on demand: only when the camera moves, the scene changes, or it's auto-rotating, and never off-screen
    this.needs = true; this.visible = true; this.last = 0;
    ctl.addEventListener('change', () => { this.needs = true; });
    this.io = new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; if (this.visible) this.needs = true; }); this.io.observe(el);
    this.prKey = ''; this.outKey = '';
  }
  resize() { const w = this.el.clientWidth || 300, h = this.el.clientHeight || 400; this.renderer.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); this.needs = true; }
  resetView() { const H = (this.body?.H || 172) / 100; this.controls.target.set(0, H * .53, 0); this.cam.position.set(H * .55, H * .68, H * 2.05); this.controls.update(); this.needs = true; }
  /** Fit the camera to the garments alone (ghost-mannequin product view). */
  frameGarment() {
    this.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.garG); if (box.isEmpty()) return this.resetView();
    const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3()), r = Math.max(sz.x, sz.y, sz.z) * .62;
    const dist = r / Math.sin(THREE.MathUtils.degToRad(this.cam.fov / 2)) * 1.3;
    this.controls.target.copy(c); this.cam.position.copy(c).add(new THREE.Vector3(.35, .25, 1).normalize().multiplyScalar(dist)); this.controls.update(); this.needs = true;
  }
  setAutoRotate(v) { this.controls.autoRotate = v; }
  setShowBody(v) { this.showBody = v; this.bodyG.visible = v; this.needs = true; }
  setProfile(pr) {
    const k = JSON.stringify(pr); if (k === this.prKey) return; this.prKey = k; this.outKey = '';
    this.body = new BodyModel(pr); clear(this.bodyG); this.bodyG.add(buildBody(this.body)); this.bodyG.visible = this.showBody;
    if (!this.viewSet) { this.resetView(); this.viewSet = true; }
  }
  /** items: [{cat, spec}|{cat, imported:G}], reports by cat; opts {heatmap, hud} */
  setOutfit(items, reports = {}, opts = {}) {
    const key = JSON.stringify([this.prKey.length, this.prKey.slice(0, 80), items.map(it => it.imported ? ['i', it.imported.id, it.imported.scale, !!it.imported.back, !!it.imported.glbAsset] : ['c', it.spec.id, it.spec.color, it.spec.report.size]), !!opts.heatmap, !!opts.hud]);
    if (key === this.outKey || !this.body) return; this.outKey = key; this.needs = true;
    clear(this.garG); clear(this.labG);
    this.garG.add(buildOutfitGroup(this.body, items, reports, opts, this.labG));
    if (opts.hud) this.addHud();
  }
  addHud() {
    const b = this.body, pr = b.pr, Zn = b.zoneY;
    for (const [k, y, txt] of [['chest', Zn.chest, `CHEST ${Math.round(pr.chest)}`], ['waist', Zn.waist, `WAIST ${Math.round(pr.waist)}`], ['hip', Zn.hip, `HIP ${Math.round(pr.hip)}`]]) {
      const w = b.torso(y), pts = []; for (let i = 0; i <= 96; i++) { const th = i / 96 * TAU; pts.push(new THREE.Vector3(Math.cos(th) * (w.a + 4), y, w.cz + Math.sin(th) * (w.b + 4))); }
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#C9A86A', transparent: true, opacity: .85, depthTest: false })); l.renderOrder = 8; this.labG.add(l);
      const s = label(txt + ' cm', '#C9A86A'); s.center.set(1, .5); s.position.set(-(w.a + 6), y, w.cz); this.labG.add(s); void k;
    }
  }
  start() {
    if (this.running) return; this.running = true; this.needs = true;
    const loop = now => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      if (!this.visible || document.hidden) return;
      if (this.controls.autoRotate && now - this.last < 33) return; // 30fps is smooth enough for a turntable
      const moved = this.controls.update();
      if (!moved && !this.needs) return;                            // nothing changed: draw nothing
      this.needs = false; this.last = now;
      this.renderer.render(this.scene, this.cam);
    };
    this.raf = requestAnimationFrame(loop);
  }
  stop() { this.running = false; cancelAnimationFrame(this.raf); }
  snapshot() { this.renderer.render(this.scene, this.cam); return this.renderer.domElement.toDataURL('image/jpeg', .92); }
}
export function clear(g) { while (g.children.length) { const c = g.children.pop(); c.traverse(o => { o.geometry?.dispose(); const m = o.material; if (m) { (Array.isArray(m) ? m : [m]).forEach(mm => { if (mm.map && !mm.map.userData.keep) mm.map.dispose(); mm.dispose(); }); } }); } }

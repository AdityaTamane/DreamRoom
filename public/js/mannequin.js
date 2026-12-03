// Reference mannequin: our own 3D body rendered front and back in the standard A-pose, with the exact
// 2D position (and depth) of every joint known. Garment photos are "un-posed" onto these joints, so the
// clean front/back views are in a pose we control: straight-on, arms relaxed, legs straight. The clean views
// feed image-to-3D (cleaner input = cleaner mesh) and bind the 3D garment to an exactly known skeleton.
import * as THREE from 'three';
import { BodyModel, buildBody } from './studio3d.js';
import { DEFAULT_PROFILE } from './measure.js';
import { makeFrame, grid, drawMesh, limbFn } from './render.js';

export const MANNEQUIN_W = 768, MANNEQUIN_H = 1024;
let cache = null;

/** -> { front: {canvas, joints}, back: {canvas, joints}, pxPerCm } ; joints[i] = {x,y (px), depth (cm toward camera)} */
export function mannequinViews(pr = DEFAULT_PROFILE) {
  if (cache && cache.key === pr.height) return cache;
  const W = MANNEQUIN_W, H = MANNEQUIN_H, body = new BodyModel(pr);
  const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
  r.setSize(W, H, false); r.setPixelRatio(1); r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#ECEAE6');
  const root = new THREE.Group(); root.add(buildBody(body)); scene.add(root);
  // soft, even studio light: try-on models read a plain, well-lit figure best
  scene.add(new THREE.HemisphereLight('#ffffff', '#c9c2b8', 1.6));
  const key = new THREE.DirectionalLight('#ffffff', 1.4); key.position.set(80, 200, 300); scene.add(key);
  const key2 = new THREE.DirectionalLight('#ffffff', 1.4); key2.position.set(-80, 200, -300); scene.add(key2);
  root.traverse(o => { if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ color: '#D9D2C7', roughness: .75 }); });
  // orthographic camera framing the whole figure (cm units)
  const top = body.headC.y + 14, bottom = -4, span = top - bottom, half = span * W / H / 2;
  const cam = new THREE.OrthographicCamera(-half, half, top, bottom, 1, 2000);
  const pxPerCm = H / span;
  // body joints in 3D (cm), same parametrisation the fitting engine uses
  const J = {};
  for (const side of [1, -1]) {
    const a = body.arms[side], l = body.legs[side];
    J[side > 0 ? 11 : 12] = a.frame(.2).c; J[side > 0 ? 13 : 14] = a.frame(.6).c; J[side > 0 ? 15 : 16] = a.frame(1).c;
    J[side > 0 ? 23 : 24] = new THREE.Vector3(l.frame(0).c.x, body.hipY, -1);
    J[side > 0 ? 25 : 26] = l.frame(.5).c; J[side > 0 ? 27 : 28] = l.frame(1).c;
    J[side > 0 ? 29 : 30] = l.frame(1).c.clone().add(new THREE.Vector3(0, -3, -3)); J[side > 0 ? 31 : 32] = l.frame(1).c.clone().add(new THREE.Vector3(0, -4, 8));
    J[side > 0 ? 7 : 8] = body.headC.clone().add(new THREE.Vector3(side * 7, 0, 0));
    J[side > 0 ? 2 : 5] = body.headC.clone().add(new THREE.Vector3(side * 3, 3, 8));
    for (const [i, dx] of side > 0 ? [[1, 2], [3, 4.5], [17, 0], [19, 0], [21, 0], [9, 2]] : [[4, -2], [6, -4.5], [18, 0], [20, 0], [22, 0], [10, -2]])
      J[i] = i >= 17 ? a.hand.clone() : body.headC.clone().add(new THREE.Vector3(dx, i >= 9 ? -4 : 3, 8));
  }
  J[0] = body.headC.clone().add(new THREE.Vector3(0, 0, 9.5));
  const shoot = (fromBack) => {
    cam.position.set(0, 0, fromBack ? -1000 : 1000); cam.up.set(0, 1, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    r.render(scene, cam);
    const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').drawImage(r.domElement, 0, 0);
    const joints = Array.from({ length: 33 }, (_, i) => {
      const p = J[i] || J[0]; const v = p.clone().project(cam);
      return { x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H, depth: fromBack ? -p.z : p.z };
    });
    return { canvas: c, joints };
  };
  cache = { key: pr.height, front: shoot(false), back: shoot(true), pxPerCm };
  r.dispose();
  return cache;
}

const SLEEVE = { short: .52, long: 2.05, dress: 2.05, set: 2.05 };   // sleeve length on the arm (1 = elbow, 2 = wrist)

/** "Un-pose" a garment photo: straighten it onto the mannequin's A-pose with a skeleton mesh warp.
 *  Sleeves bent across the body (hands in pockets, arms folded) are pulled straight along the arm, trouser
 *  legs mid-stride are straightened, and torso fabric hidden behind an arm is filled from the mirror-image
 *  side. If one sleeve is mostly hidden, the visible sleeve is mirrored onto it.
 *  -> { canvas (cut-out), srcLm (exact joints, with depth), mode: 'clean' } */
export function unposeGarment(G, view = 'front') {
  const mq = mannequinViews(), MV = view === 'back' ? mq.back : mq.front;
  const img = G.canvas, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const S = makeFrame(G.srcLm, w, h, null);
  // output at the photo's own pixel density (up to 2.5x the reference size), so no detail is lost
  const D0 = makeFrame(MV.joints.map(j => ({ x: j.x / MANNEQUIN_W, y: j.y / MANNEQUIN_H, z: 0, visibility: 1 })), MANNEQUIN_W, MANNEQUIN_H, null);
  const f = Math.min(2.5, Math.max(1, S.torsoPx / D0.torsoPx)), W = Math.round(MANNEQUIN_W * f), H = Math.round(MANNEQUIN_H * f);
  const D = makeFrame(D0.lm, W, H, null);
  const k = G.kind, person = G.mode === 'person', armLen = SLEEVE[k] || 0, legs = k === 'set' || k === 'pants';
  const src = document.createElement('canvas'); src.width = w; src.height = h;
  const sx = src.getContext('2d', { willReadFrequently: true }); sx.drawImage(img, 0, 0, w, h);
  const orig = sx.getImageData(0, 0, w, h).data;
  // 1. torso source with the arms taken out
  const torsoSrc = document.createElement('canvas'); torsoSrc.width = w; torsoSrc.height = h;
  const tx = torsoSrc.getContext('2d', { willReadFrequently: true }); tx.drawImage(src, 0, 0);
  if (person) clearArms(tx, S, w, h, Math.max(armLen, .6));
  // 2. warp: torso, legs, sleeves (in that order, so sleeves sit on top)
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const ox = out.getContext('2d');
  const tOf = p => ((p.x - S.SC.x) * S.d.x + (p.y - S.SC.y) * S.d.y) / S.torsoPx;
  const tTop = Math.max(-.6, Math.min(1, tOf({ x: w / 2, y: 0 }))), tBot = Math.max(tTop + .2, Math.min(4, tOf({ x: w / 2, y: h })));
  // arms are handled separately, so a worn torso only needs body width + ease; narrow above the shoulder line (collar)
  const K0 = k === 'skirt' ? 2.4 : person ? 1.3 : k.startsWith('dress') ? 1.7 : 1.3;
  const Kt = t => armLen && t < -.02 ? Math.max(.7, K0 * (1 + (t + .02) * 1.6)) : K0; // keeps the shoulder caps, narrows to the collar
  const tFn = F => (u, v) => { const t = tTop + ((legs ? 1.06 : tBot) - tTop) * u, K = Kt(t); return F.at(t, (-K + 2 * K * v) * F.bodyHalf(t)); };
  drawMesh(ox, torsoSrc, grid(18, 14, tFn(S)), grid(18, 14, tFn(D)));
  if (legs) for (const side of [1, -1]) drawMesh(ox, src, grid(14, 4, limbFn(S, 'leg', side, .04, 2.12, S.legHalf * 1.55)), grid(14, 4, limbFn(D, 'leg', side, .04, 2.12, D.legHalf * 1.55)));
  let sleeveVis = null;
  if (armLen) {
    // how much of each sleeve is actually visible beside the body
    const vis = side => { let ok = 0, n = 0; for (let s = .45; s <= armLen; s += .08) { const p = S.arm[side].pt(s), x = p.x | 0, y = p.y | 0; n++; if (x < 0 || y < 0 || x >= w || y >= h || orig[(y * w + x) * 4 + 3] < 70) continue; const t = tOf(p), a = Math.abs((p.x - S.at(t, 0).x) * S.uAt(t).x + (p.y - S.at(t, 0).y) * S.uAt(t).y); if (!person || t < 0 || t > 1.1 || a > S.bodyHalf(t) * .92) ok++; } return n ? ok / n : 0; };
    // a sharply bent elbow (hand in pocket, arms folded) hides the forearm: count that sleeve as mostly hidden
    const bend = side => { const A = S.arm[side], u1 = A.dir(.5), u2 = A.dir(1.6); return Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y))) * 180 / Math.PI; };
    const v = sleeveVis = { 1: vis(1) * (bend(1) > 55 ? .3 : 1), '-1': vis(-1) * (bend(-1) > 55 ? .3 : 1) };
    // real sleeve width per row: from the arm axis out to the sleeve's outer edge (the inner edge is lost against the torso)
    const ROWS = 14, half = {};
    for (const side of [1, -1]) {
      const A = S.arm[side], raw = [];
      for (let i = 0; i <= ROWS; i++) {
        const s2 = .3 + (armLen - .3) * i / ROWS, p = A.pt(s2), n = S.armOut(side, A.dir(s2)); let edge = 0, gap = 0;
        for (let r = 0; r < S.torsoPx * .3; r++) { const x = Math.round(p.x + n.x * r), y = Math.round(p.y + n.y * r); const on = x >= 0 && y >= 0 && x < w && y < h && orig[(y * w + x) * 4 + 3] > 70; if (on) { edge = r; gap = 0; } else if (++gap > 4) break; }
        raw.push(Math.max(S.torsoPx * .07, Math.min(S.torsoPx * .16, edge + 2)));
      }
      half[side] = raw.map((_, i) => { const win = raw.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b); return win[win.length >> 1]; });
    }
    // mesh runs from the shoulder joint; above s = .3 the measured width is held (there the scan would hit the torso)
    const S0 = .05, armFn = (F, side, hs, sc) => (u, vv) => { const s2 = S0 + (armLen - S0) * u, A = F.arm[side], p = A.pt(s2), n = F.armOut(side, A.dir(s2)), hh = hs[Math.max(0, Math.round((s2 - .3) / (armLen - .3) * ROWS))] * sc * (-1 + 2 * vv); return { x: p.x + n.x * hh, y: p.y + n.y * hh }; };
    for (const side of [1, -1]) {
      const from = v[side] < .55 * v[-side] && v[-side] > .3 ? -side : side;
      drawMesh(ox, src, grid(ROWS + 2, 4, armFn(S, from, half[from], 1)), grid(ROWS + 2, 4, armFn(D, side, half[from], D.torsoPx / S.torsoPx)));
    }
  }
  // 3. crop + exact joints (depth in cut-out widths, nearer = smaller z, as the GLB binder expects)
  const od = ox.getImageData(0, 0, W, H).data; let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (od[(y * W + x) * 4 + 3] > 40) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) throw new Error('Could not straighten this garment');
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1, c = document.createElement('canvas'); c.width = cw; c.height = ch;
  c.getContext('2d').drawImage(out, x0, y0, cw, ch, 0, 0, cw, ch);
  const srcLm = MV.joints.map(j => ({ x: (j.x * f - x0) / cw, y: (j.y * f - y0) / ch, z: -j.depth * mq.pxPerCm * f / cw, visibility: 1, zcut: true }));
  return { canvas: c, srcLm, mode: 'clean', view, sleeveVis };
}

/** Remove arm pixels from a worn-garment cut-out; torso fabric they covered comes from the mirror-image spot. */
function clearArms(x, S, w, h, armLen) {
  const m = document.createElement('canvas'); m.width = w; m.height = h; const mx = m.getContext('2d', { willReadFrequently: true });
  mx.strokeStyle = '#000'; mx.lineCap = mx.lineJoin = 'round'; mx.lineWidth = S.torsoPx * .34;
  for (const side of [1, -1]) { const A = S.arm[side], p0 = A.pt(.35), p1 = A.pt(1), p2 = A.pt(armLen + .08); mx.beginPath(); mx.moveTo(p0.x, p0.y); mx.lineTo(p1.x, p1.y); mx.lineTo(p2.x, p2.y); mx.stroke(); }
  const md = mx.getImageData(0, 0, w, h).data, img = x.getImageData(0, 0, w, h), d = img.data, src = d.slice();
  const occ = q => md[q * 4 + 3] > 100, ok = q => !occ(q) && src[q * 4 + 3] > 70;
  const holes = [];
  for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
    const q = y * w + xx; if (!occ(q)) continue;
    const p = { x: xx, y }, t = ((p.x - S.SC.x) * S.d.x + (p.y - S.SC.y) * S.d.y) / S.torsoPx, c = S.at(t, 0), u = S.uAt(t);
    const a = (p.x - c.x) * u.x + (p.y - c.y) * u.y, mp = S.at(t, -a), mxx = Math.round(mp.x), myy = Math.round(mp.y), mq = myy * w + mxx;
    const inBody = t > -.05 && t < 1.15 && Math.abs(a) < S.bodyHalf(t) * 1.12;
    // keep only fabric: arm pixels beside the body go; a hand inside the body outline (in a pocket) becomes fabric
    if (!inBody || (src[q * 4 + 3] < 70 && !(t > .15 && t < 1.1 && Math.abs(a) < S.bodyHalf(t) * .95))) { d[q * 4 + 3] = 0; continue; }   // beside the body: arm only
    if (mxx >= 0 && myy >= 0 && mxx < w && myy < h && ok(mq)) { d[q * 4] = src[mq * 4]; d[q * 4 + 1] = src[mq * 4 + 1]; d[q * 4 + 2] = src[mq * 4 + 2]; d[q * 4 + 3] = src[mq * 4 + 3]; continue; }
    holes.push(q);
  }
  // both sides hidden (e.g. arms folded): the row's dominant fabric colour (median brightness of the visible
  // fabric across that row), with a little grain so it reads as fabric, not a flat patch
  const rowCol = new Map(), lum = q => src[q * 4] * .3 + src[q * 4 + 1] * .59 + src[q * 4 + 2] * .11;
  const colourOf = y => {
    for (let dy = 0; dy < 40; dy++) for (const yy of dy ? [y - dy, y + dy] : [y]) {
      if (yy < 0 || yy >= h) continue; if (rowCol.has(yy)) return rowCol.get(yy);
      const qs = []; for (let x = 0; x < w; x += 2) { const q = yy * w + x; if (ok(q)) qs.push(q); }
      if (qs.length < 6) continue;
      qs.sort((a, b) => lum(a) - lum(b)); const m = qs[qs.length >> 1], c = [src[m * 4], src[m * 4 + 1], src[m * 4 + 2]];
      rowCol.set(yy, c); return c;
    }
    return null;
  };
  for (const q of holes) {
    const c = colourOf((q / w) | 0); if (!c) { d[q * 4 + 3] = 0; continue; }
    const n = (Math.random() - .5) * 6; d[q * 4] = c[0] + n; d[q * 4 + 1] = c[1] + n; d[q * 4 + 2] = c[2] + n; d[q * 4 + 3] = 255;
  }
  x.putImageData(img, 0, 0);
}

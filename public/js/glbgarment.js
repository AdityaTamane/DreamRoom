// AI-generated 3D garments (GLB from TRELLIS or any image-to-3D model).
// 1. load + merge the mesh,
// 2. restore photo detail: the original front/back photos are re-projected onto the mesh, so prints and logos
//    stay as sharp as the source (the AI texture only fills the sides),
// 3. bind every vertex to the body skeleton (torso / arms / legs) so the same 3D garment fits the studio body
//    and follows a moving person in the live try-on.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Limb } from './studio3d.js';
import { delight } from './texture.js';

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const CLEAR = 1.6; // cm kept between the body and the garment's inner surface
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** ArrayBuffer (GLB) -> { geometry (merged, mesh space), map } */
export async function loadGlbAsset(buf) {
  const gltf = await new GLTFLoader().parseAsync(buf.slice(0), '');
  const pos = [], nor = [], uv = []; let map = null;
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(o => {
    if (!o.isMesh) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld); if (!g.attributes.normal) g.computeVertexNormals();
    // (no spread: big meshes overflow the call stack)
    pos.push(g.attributes.position.array); nor.push(g.attributes.normal.array);
    uv.push(g.attributes.uv ? g.attributes.uv.array : new Float32Array(g.attributes.position.count * 2));
    map = map || o.material?.map || null;
  });
  if (!pos.length) throw new Error('The 3D file contains no mesh');
  const cat = list => { const out = new Float32Array(list.reduce((n, a) => n + a.length, 0)); let o = 0; for (const a of list) { out.set(a, o); o += a.length; } return out; };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(cat(pos), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(cat(nor), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(cat(uv), 2));
  if (map) map.colorSpace = THREE.SRGBColorSpace;
  return { geometry, map };
}

/** AI 3D models have no fixed "front". Try the four facings about the vertical axis and keep the one whose
 *  camera-facing colours best match the front photo; returns the rotation (radians) that was applied. */
export function autoOrient(geo, map, front) {
  if (!map || !map.image || !front) return 0;
  const tc = document.createElement('canvas'), ti = map.image; tc.width = Math.min(512, ti.width); tc.height = Math.min(512, ti.height);
  const tx = tc.getContext('2d', { willReadFrequently: true }); tx.drawImage(ti, 0, 0, tc.width, tc.height); const td = tx.getImageData(0, 0, tc.width, tc.height).data;
  const fc = document.createElement('canvas'); fc.width = 128; fc.height = Math.round(128 * front.height / front.width);
  const fx = fc.getContext('2d', { willReadFrequently: true }); fx.drawImage(front, 0, 0, fc.width, fc.height); const fd = fx.getImageData(0, 0, fc.width, fc.height).data;
  const P = geo.attributes.position, N = geo.attributes.normal, U = geo.attributes.uv, n = P.count, step = Math.max(1, Math.floor(n / 6000));
  const flipY = map.flipY;
  let best = 0, bestScore = Infinity; const scores = {};
  for (const rot of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const c = Math.cos(rot), s = Math.sin(rot);
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (let i = 0; i < n; i += step) { const x = P.getX(i) * c + P.getZ(i) * s, y = P.getY(i); if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    let err = 0, cnt = 0;
    for (let i = 0; i < n; i += step) {
      const nz = -N.getX(i) * s + N.getZ(i) * c; if (nz < .45) continue;          // faces the camera
      const x = P.getX(i) * c + P.getZ(i) * s, u = (x - minX) / (maxX - minX), v = 1 - (P.getY(i) - minY) / (maxY - minY);
      const fi = (Math.min(fc.height - 1, v * fc.height | 0) * fc.width + Math.min(fc.width - 1, u * fc.width | 0)) * 4;
      if (fd[fi + 3] < 128) continue;
      const tu = U.getX(i), tv = flipY ? 1 - U.getY(i) : U.getY(i);
      const ti2 = (Math.min(tc.height - 1, Math.max(0, tv * tc.height | 0)) * tc.width + Math.min(tc.width - 1, Math.max(0, tu * tc.width | 0))) * 4;
      err += Math.abs(td[ti2] - fd[fi]) + Math.abs(td[ti2 + 1] - fd[fi + 1]) + Math.abs(td[ti2 + 2] - fd[fi + 2]); cnt++;
    }
    const score = cnt > 50 ? err / cnt : Infinity; scores[Math.round(rot * 180 / Math.PI)] = Math.round(score);
    if (score < bestScore) { bestScore = score; best = rot; }
  }
  if (best) geo.applyMatrix4(new THREE.Matrix4().makeRotationY(best)); // same rotation that was scored
  autoOrient.lastScores = scores;
  return best;
}

/** Skeleton frames shared by the studio (A-pose body model) and the live engine. */
export function studioPose(body) {
  const pr = body.pr, Z = V3(0, 0, 1);
  return {
    k: 1, up: V3(0, 1, 0),
    torso: t => ({ c: V3(0, body.shY - t * pr.torso, 0), l: V3(1, 0, 0), f: V3(0, 0, 1) }),
    limb: (which, side, t) => { const L = which === 'arm' ? body.arms[side] : body.legs[side], { c, d } = L.frame(t); const x = V3().crossVectors(Z, d).normalize(); return { c, x, z: V3().crossVectors(d, x).normalize(), d }; },
  };
}

/** Source skeleton in the mesh's own space, from the garment photo's landmarks (cut-out normalised). */
function sourcePose(lm, box, torsoCm, shift = null) {
  // joints in 3D: MediaPipe depth (smaller z = nearer the camera = +Z here) keeps turned poses turned
  const zs = lm[0].zcut ? box.w : 0, hz = ((lm[23].z || 0) + (lm[24].z || 0)) / 2;
  const P = i => { const v = V3(box.min.x + lm[i].x * box.w, box.max.y - lm[i].y * box.h, box.cz - ((lm[i].z || 0) - hz) * zs); return shift ? v.add(shift) : v; };
  const SC = P(11).add(P(12)).multiplyScalar(.5), HC = P(23).add(P(24)).multiplyScalar(.5);
  const d = V3().subVectors(HC, SC), up = d.clone().normalize().negate(), k = d.length() / torsoCm;
  const ortho = v => v.sub(up.clone().multiplyScalar(v.dot(up))).normalize();
  const lS = ortho(V3().subVectors(P(11), P(12))), lH = ortho(V3().subVectors(P(23), P(24))); if (lH.dot(lS) < 0) lH.negate();
  const torso = t => { const l = ortho(lS.clone().lerp(lH, clamp(t, 0, 1))); return { c: SC.clone().addScaledVector(d, t), l, f: V3().crossVectors(l, up).normalize() }; };
  const limbs = {};
  for (const [which, side, a, b, c] of [['arm', 1, 11, 13, 15], ['arm', -1, 12, 14, 16], ['leg', 1, 23, 25, 27], ['leg', -1, 24, 26, 28]]) {
    const A = P(a), B = P(b), C = P(c);
    limbs[which + side] = which === 'arm' ? new Limb([A.clone().addScaledVector(V3().subVectors(B, A).normalize(), -4 * k), A, A.clone().lerp(B, .5), B, B.clone().lerp(C, .5), C], [1, 1])
      : new Limb([A.clone().addScaledVector(up, 4 * k), A.clone().lerp(B, .5), B, B.clone().lerp(C, .45), C], [1, 1]);
  }
  const fA = torso(.15).f, fL = torso(1).f;
  const limb = (which, side, t) => { const L = limbs[which + side], { c, d: dir } = L.frame(t), x = V3().crossVectors(which === 'arm' ? fA : fL, dir).normalize(); return { c, x, z: V3().crossVectors(dir, x).normalize(), d: dir, L }; };
  return { k, up, d, SC, torso, limb, limbs, shHalf: P(11).distanceTo(P(12)) / 2, torsoLen: d.length() };
}

/** Outline fitting. The AI mesh is close to the photo but never exact: its outline drifts by a few percent,
 *  so re-projected photo pixels land beside the edges they belong to (doubled piping, smeared hems).
 *  Rasterise the mesh as seen from the front, compare it with the photo cut-out row by row, and return
 *  map(u, v) -> [u', v'] (normalised, v = 0 at the top) carrying every mesh column onto the photo's column. */
function silhouetteMap(geo, box, photo, mirror = false) {
  const R = 360, iw = photo.naturalWidth || photo.width, ih = photo.naturalHeight || photo.height, C = Math.max(40, Math.round(R * iw / ih));
  const P = geo.attributes.position, n = P.count;
  const uv = i => { let u = (P.getX(i) - box.min.x) / box.w; if (mirror) u = 1 - u; return [u * C, (1 - (P.getY(i) - box.min.y) / box.h) * R]; };
  const mc = document.createElement('canvas'); mc.width = C; mc.height = R; const mx = mc.getContext('2d', { willReadFrequently: true });
  mx.fillStyle = '#000'; mx.beginPath();
  for (let i = 0; i + 2 < n; i += 3) {      // same winding for every triangle, so one nonzero fill never cancels
    let a = uv(i), b = uv(i + 1); const c = uv(i + 2);
    if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0) [a, b] = [b, a];
    mx.moveTo(a[0], a[1]); mx.lineTo(b[0], b[1]); mx.lineTo(c[0], c[1]); mx.closePath();
  }
  mx.fill();
  const pc = document.createElement('canvas'); pc.width = C; pc.height = R; const px = pc.getContext('2d', { willReadFrequently: true }); px.drawImage(photo, 0, 0, C, R);
  const md = mx.getImageData(0, 0, C, R).data, pd = px.getImageData(0, 0, C, R).data;
  const runs = (d, r) => { const out = []; let a = -1, gap = 0;
    for (let x = 0; x <= C; x++) { const on = x < C && d[(r * C + x) * 4 + 3] > 110;
      if (on) { if (a < 0) a = x; gap = 0; } else if (a >= 0 && ++gap > 1) { const b = x - gap + 1; if (b - a >= 2) out.push([a, b]); a = -1; gap = 0; } }
    return out; };
  const occ = d => { let lo = -1, hi = -1; for (let r = 0; r < R; r++) if (runs(d, r).length) { if (lo < 0) lo = r; hi = r; } return [lo, hi]; };
  const [m0, m1] = occ(md), [p0, p1] = occ(pd);
  if (m0 < 0 || p0 < 0 || m1 - m0 < 10) return null;
  const vmap = r => p0 + (r - m0) * (p1 - p0) / (m1 - m0);
  const rows = [];
  for (let r = 0; r < R; r++) {
    const M = runs(md, r), Pr = runs(pd, Math.max(0, Math.min(R - 1, Math.round(vmap(r)))));
    if (!M.length || !Pr.length) { rows.push(null); continue; }
    // pair each mesh run with the photo run it overlaps most (or the nearest); runs sharing a partner merge
    const groups = new Map();
    for (const m of M) {
      let best = -1, bo = -1e9;
      Pr.forEach((q, j) => { const o = Math.min(m[1], q[1]) - Math.max(m[0], q[0]); const sc = o > 0 ? o : -Math.abs((m[0] + m[1]) / 2 - (q[0] + q[1]) / 2); if (sc > bo) { bo = sc; best = j; } });
      if (bo < -C * .08) continue;
      const g = groups.get(best); if (g) { g[0] = Math.min(g[0], m[0]); g[1] = Math.max(g[1], m[1]); } else groups.set(best, [m[0], m[1]]);
    }
    rows.push([...groups].map(([j, [a, b]]) => [a, b, Pr[j][0], Pr[j][1]]));
  }
  const at = (r, x) => {
    const segs = rows[r]; if (!segs || !segs.length) return x;
    let s = segs[0], bd = 1e9; for (const g of segs) { const d = x < g[0] ? g[0] - x : x > g[1] ? x - g[1] : 0; if (d < bd) { bd = d; s = g; } }
    const y = s[2] + (x - s[0]) * (s[3] - s[2]) / Math.max(1, s[1] - s[0]);
    return Math.abs(y - x) > C * .15 ? x : y;          // never trust a jump larger than 15% of the width
  };
  // the row-by-row correction, as a smooth field: per-row matching jumps between rows (a sleeve run merging
  // with the torso run on one row and not the next), so blur the shift over ~2% of the height (mask-aware)
  const dx = new Float32Array(R * C), wt = new Float32Array(R * C);
  for (let r = 0; r < R; r++) if (rows[r]) for (let x = 0; x < C; x++) if (md[(r * C + x) * 4 + 3] > 110) { dx[r * C + x] = at(r, x + .5) - (x + .5); wt[r * C + x] = 1; }
  const blur = (a, rad) => { const t = new Float32Array(R * C), o = new Float32Array(R * C);
    for (let r = 0; r < R; r++) { let acc = 0; for (let x = -rad; x <= rad; x++) acc += a[r * C + Math.min(C - 1, Math.max(0, x))]; for (let x = 0; x < C; x++) { t[r * C + x] = acc; acc += a[r * C + Math.min(C - 1, x + rad + 1)] - a[r * C + Math.max(0, x - rad)]; } }
    for (let x = 0; x < C; x++) { let acc = 0; for (let r = -rad; r <= rad; r++) acc += t[Math.min(R - 1, Math.max(0, r)) * C + x]; for (let r = 0; r < R; r++) { o[r * C + x] = acc; acc += t[Math.min(R - 1, r + rad + 1) * C + x] - t[Math.max(0, r - rad) * C + x]; } }
    return o; };
  const rad = Math.max(2, Math.round(R * .012)), bx = blur(blur(dx, rad), rad), bw = blur(blur(wt, rad), rad);
  const field = (r, x) => { r = Math.max(0, Math.min(R - 1, r)); x = Math.max(0, Math.min(C - 1, x)); const q = r * C + x; return bw[q] > 1e-3 ? bx[q] / bw[q] : 0; };
  return (u, v) => {
    const x = (mirror ? 1 - u : u) * C - .5, y = v * R - .5, x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
    const d = (field(y0, x0) * (1 - tx) + field(y0, x0 + 1) * tx) * (1 - ty) + (field(y0 + 1, x0) * (1 - tx) + field(y0 + 1, x0 + 1) * tx) * ty;
    let ux = (x + .5 + d) / C; if (mirror) ux = 1 - ux;
    return [ux, vmap(v * R) / R];
  };
}

/** Photo re-projection: front/back photos onto the mesh by its own (source-space) position and normal. */
function photoMaterial(asset, front, back, box) {
  const tex = c => { if (!c) return null; const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
  const mat = new THREE.MeshStandardMaterial({ map: asset.map, color: asset.map ? '#ffffff' : '#9a9a9a', roughness: .85, side: THREE.DoubleSide });
  const fT = tex(delight(front)), bT = tex(back && delight(back)); // photo lighting removed: the scene relights it
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { uFront: { value: fT }, uBack: { value: bT }, uHasBack: { value: bT ? 1 : 0 }, uBox: { value: new THREE.Vector4(box.min.x, box.min.y, box.w, box.h) } });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 srcPos; attribute vec3 srcPosB; attribute vec3 srcNormal; varying vec3 vSrcPos; varying vec3 vSrcPosB; varying vec3 vSrcN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSrcPos = srcPos; vSrcPosB = srcPosB; vSrcN = srcNormal;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uFront; uniform sampler2D uBack; uniform float uHasBack; uniform vec4 uBox; varying vec3 vSrcPos; varying vec3 vSrcPosB; varying vec3 vSrcN;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec2 uvF = vec2((vSrcPos.x - uBox.x) / uBox.z, (vSrcPos.y - uBox.y) / uBox.w); // flipY texture: v = 1 is the photo's top
        vec4 fc = texture2D(uFront, uvF);
        float wF = smoothstep(0.02, 0.35, normalize(vSrcN).z) * fc.a;
        diffuseColor.rgb = mix(diffuseColor.rgb, fc.rgb, wF);
        if (uHasBack > 0.5) { vec2 uvB = vec2((vSrcPosB.x - uBox.x) / uBox.z, (vSrcPosB.y - uBox.y) / uBox.w); vec4 bc = texture2D(uBack, vec2(1.0 - uvB.x, uvB.y)); float wB = smoothstep(0.02, 0.35, -normalize(vSrcN).z) * bc.a; diffuseColor.rgb = mix(diffuseColor.rgb, bc.rgb, wB); }`)
      // part of the photo colour as base light: the fabric reads its true colour even in the dim studio
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.3;');
  };
  return mat;
}

/** A GLB garment bound to the body skeleton. Call apply(pose, body) to fit it (studio once, live every frame). */
export class BoundGarment {
  constructor(asset, G, body) {
    const geo = asset.geometry.clone();
    this.facing = autoOrient(geo, asset.map, G.canvas);
    const P = geo.attributes.position, n = P.count;
    geo.computeBoundingBox(); const bb = geo.boundingBox;
    const box = { min: bb.min.clone(), max: bb.max.clone(), w: bb.max.x - bb.min.x, h: bb.max.y - bb.min.y, cz: (bb.min.z + bb.max.z) / 2 };
    // 1. reshape the mesh so its front outline is exactly the photo's outline (depth stays the AI's)
    const fit = silhouetteMap(geo, box, G.canvas);
    if (fit) for (let i = 0; i < n; i++) {
      const [u, v] = fit((P.getX(i) - box.min.x) / box.w, 1 - (P.getY(i) - box.min.y) / box.h);
      P.setXY(i, box.min.x + u * box.w, box.min.y + (1 - v) * box.h);
    }
    // 2. the back photo gets its own alignment (its outline differs a little from the front's)
    const posB = P.clone(), fitB = G.back && silhouetteMap(geo, box, G.back.canvas, true);
    if (fitB) for (let i = 0; i < n; i++) {
      const [u, v] = fitB((P.getX(i) - box.min.x) / box.w, 1 - (P.getY(i) - box.min.y) / box.h);
      posB.setXY(i, box.min.x + u * box.w, box.min.y + (1 - v) * box.h);
    }
    this.fitted = { front: !!fit, back: !!fitB };
    geo.setAttribute('srcPos', P.clone()); geo.setAttribute('srcPosB', posB); geo.setAttribute('srcNormal', geo.attributes.normal.clone());
    this.geo = geo; this.n = n; this.kind = G.kind; this.body = body;
    this.mesh = new THREE.Mesh(geo, photoMaterial(asset, G.canvas, G.back && G.back.canvas, box));
    this.mesh.frustumCulled = false; this.mesh.userData.bound = this;
    // bind
    // place the skeleton inside the garment's own torso: average the surface around chest / waist / hip
    // (the bounding box is pulled off-centre by striding legs, turned shoulders, open fronts...)
    let S = sourcePose(G.srcLm, box, body.pr.torso);
    { const sum = V3(), q = V3(); let c = 0;
      for (let i = 0; i < n; i += 3) {
        q.fromBufferAttribute(P, i); const t = V3().subVectors(q, S.SC).dot(S.d) / (S.torsoLen * S.torsoLen);
        if (t < .2 || t > .9) continue; const fr = S.torso(t), o = V3().subVectors(q, fr.c);
        if (Math.abs(o.dot(fr.l)) > S.shHalf * 1.15) continue;          // skip sleeves / arms
        sum.add(o.sub(S.up.clone().multiplyScalar(o.dot(S.up)))); c++;  // horizontal offset only
      }
      if (c > 50) S = sourcePose(G.srcLm, box, body.pr.torso, sum.multiplyScalar(1 / c)); }
    const k = S.k, p = V3();
    const legs = ['pants', 'set', 'skirt'].includes(G.kind) && G.kind !== 'skirt', arms = !['pants', 'skirt', 'sleeveless', 'dress-sleeveless'].includes(G.kind);
    this.tb = new Float32Array(n * 4); this.lb = new Float32Array(n * 5); this.lw = new Float32Array(n); this.li = new Int8Array(n);
    const limbKeys = [...(arms ? [['arm', 1], ['arm', -1]] : []), ...(legs ? [['leg', 1], ['leg', -1]] : [])];
    const samples = limbKeys.map(([which, side]) => Array.from({ length: 41 }, (_, i) => { const t = -.05 + i * 1.1 / 40; return { t, ...S.limb(which, side, t) }; }));
    for (let i = 0; i < n; i++) {
      p.fromBufferAttribute(P, i);
      const t = V3().subVectors(p, S.SC).dot(S.d) / (S.torsoLen * S.torsoLen), fr = S.torso(t), o = V3().subVectors(p, fr.c);
      const dl = o.dot(fr.l) / k, df = o.dot(fr.f) / k, du = o.dot(S.up) / k;
      this.tb[i * 4] = t; this.tb[i * 4 + 1] = dl; this.tb[i * 4 + 2] = df; this.tb[i * 4 + 3] = du;
      // nearest limb, and how strongly this vertex belongs to it rather than the torso
      let best = -1, bd = 1e9, bs = null;
      samples.forEach((arr, li) => { for (const s of arr) { const d = s.c.distanceTo(p); if (d < bd) { bd = d; best = li; bs = s; } } });
      if (best >= 0) {
        const which = limbKeys[best][0], reach = S.torsoLen * (which === 'arm' ? .24 : .32);
        const lateral = Math.abs(dl) * k / S.shHalf;
        // sleeves: close to the arm and outside the chest band; trouser legs: below the crotch and near the leg
        const w = which === 'arm' ? smooth(.45, .8, lateral) * smooth(reach, reach * .55, bd) : smooth(.95, 1.15, t) * smooth(reach, reach * .6, bd);
        const ol = V3().subVectors(p, bs.c);
        this.li[i] = best; this.lw[i] = w;
        this.lb[i * 5] = bs.t; this.lb[i * 5 + 1] = ol.dot(bs.x) / k; this.lb[i * 5 + 2] = ol.dot(bs.z) / k; this.lb[i * 5 + 3] = ol.dot(bs.d) / k;
      } else this.li[i] = -1;
    }
    this.limbKeys = limbKeys;
  }
  /** pose: {k, up, torso(t), limb(which,side,t)}; scaleAt(y) optional silhouette calibration (live). */
  apply(pose, scaleAt = null) {
    const P = this.geo.attributes.position, body = this.body, pr = body.pr, k = pose.k, q = V3(), r = V3();
    for (let i = 0; i < this.n; i++) {
      const t = this.tb[i * 4], y = body.shY - t * pr.torso, fr = pose.torso(t), s = scaleAt ? scaleAt(y) : 1;
      let dl = this.tb[i * 4 + 1] * s, df = this.tb[i * 4 + 2] * s;
      // never inside the body: push out to the body surface + CLEAR
      if (y > body.crotchY && y < body.neckTop) { const bt = body.torso(y), a = bt.a * s + CLEAR, b = bt.b * s + CLEAR, e = (dl / a) ** 2 + ((df - bt.cz) / b) ** 2; if (e < 1) { const m = 1 / Math.sqrt(e || 1e-6); dl *= m; df = bt.cz + (df - bt.cz) * m; } }
      q.copy(fr.c).addScaledVector(fr.l, dl * k).addScaledVector(fr.f, df * k).addScaledVector(pose.up, this.tb[i * 4 + 3] * k);
      const w = this.lw[i];
      if (w > .001 && this.li[i] >= 0) {
        const [which, side] = this.limbKeys[this.li[i]], lf = pose.limb(which, side, this.lb[i * 5]);
        const dir = lf.d || V3().crossVectors(lf.x, lf.z); // tube frames: z = d × x, so x × z = d
        // around the limb, never inside it: radial offset at least the limb radius + 0.6 cm
        let ox = this.lb[i * 5 + 1], oz = this.lb[i * 5 + 2];
        const L = which === 'arm' ? body.arms[side] : body.legs[side], rad = L.r(this.lb[i * 5]) * (scaleAt ? scaleAt(body.zoneY.hip) : 1) + CLEAR, rr = Math.hypot(ox, oz);
        if (rr < rad && rr > 1e-4) { ox *= rad / rr; oz *= rad / rr; }
        r.copy(lf.c).addScaledVector(lf.x, ox * k).addScaledVector(lf.z, oz * k).addScaledVector(dir, this.lb[i * 5 + 3] * k);
        q.lerp(r, w);
      }
      if (this.li[i] >= 0 && (w > .001 || this.limbKeys[this.li[i]][0] === 'leg')) {
        // final guard after blending torso/limb: nothing inside the limb (stops the body showing through at thighs and elbows)
        const [which, side] = this.limbKeys[this.li[i]], tt = this.lb[i * 5];
        if (tt > 0 && tt < 1.02) {
          const lf = pose.limb(which, side, tt), dir = lf.d || V3().crossVectors(lf.x, lf.z), L = which === 'arm' ? body.arms[side] : body.legs[side];
          const rad = (L.r(tt) * (scaleAt ? scaleAt(body.zoneY.hip) : 1) + CLEAR) * k;
          r.subVectors(q, lf.c); r.addScaledVector(dir, -r.dot(dir)); const rr = r.length();
          if (rr < rad && rr > 1e-4) q.addScaledVector(r, rad / rr - 1);
        }
      }
      P.setXYZ(i, q.x, q.y, q.z);
    }
    P.needsUpdate = true; this.geo.computeVertexNormals();
    this.geo.boundingBox = this.geo.boundingSphere = null; // stale (source space): recomputed on demand for framing
  }
}

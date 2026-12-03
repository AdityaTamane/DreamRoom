// Live 3D try-on ("AR mirror").
// Every camera frame: 33 tracked body points (2D + depth) -> body frame (position, lean, which way
// the person faces) -> the full 3D garment is re-posed onto that frame: torso rings turn with the
// body (side view shows the side, back view shows the back), sleeves and legs follow the real limbs.
// An invisible copy of the body writes depth first, so anything behind the person (or behind an arm)
// is hidden. The person's silhouette (AI segmentation) auto-scales the garment to their real size.
import * as THREE from 'three';
import { BodyModel, Limb, buildBody, buildOutfitGroup, clear } from './studio3d.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
export const IS_MOBILE = matchMedia('(pointer:coarse)').matches || Math.min(screen.width, screen.height) < 600;

// ---------------------------------------------------------------- jitter-free tracking (One Euro filter)
class OneEuro {
  constructor(minCutoff, beta, dCutoff = 1) { this.mc = minCutoff; this.beta = beta; this.dc = dCutoff; this.x = null; this.dx = 0; this.t = 0; }
  static a(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  f(x, t) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(1e-3, t - this.t); this.t = t;
    const dx = (x - this.x) / dt; this.dx = lerp(this.dx, dx, OneEuro.a(this.dc, dt));
    const cutoff = this.mc + this.beta * Math.abs(this.dx);
    this.x = lerp(this.x, x, OneEuro.a(cutoff, dt)); return this.x;
  }
}
class PoseFilter {
  constructor() { this.reset(); }
  reset() { this.fs = null; }
  run(lm, world, t) {
    if (!this.fs) this.fs = Array.from({ length: 33 * 5 }, (_, i) => (i % 5 < 2 ? new OneEuro(1.6, 8) : new OneEuro(1.2, 4)));
    const L = [], Wd = [];
    for (let i = 0; i < 33; i++) {
      const f = this.fs, k = i * 5;
      L.push({ x: f[k].f(lm[i].x, t), y: f[k + 1].f(lm[i].y, t), z: lm[i].z, visibility: lm[i].visibility ?? 1 });
      Wd.push({ x: f[k + 2].f(world[i].x, t), y: f[k + 3].f(world[i].y, t), z: f[k + 4].f(world[i].z, t) });
    }
    return { lm: L, world: Wd };
  }
}

// ---------------------------------------------------------------- engine
export class LiveFit {
  constructor(el) {
    this.el = el;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: !IS_MOBILE, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    r.setPixelRatio(1); r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1;
    r.domElement.className = 'ar-canvas'; el.appendChild(r.domElement);
    this.scene = new THREE.Scene();
    this.cam = new THREE.OrthographicCamera(0, 1, 0, -1, .1, 40000); this.cam.position.set(0, 0, 20000);
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#3a3f55', 1.25));
    const key = new THREE.DirectionalLight('#ffffff', 1.5); key.position.set(.3, .6, 1); this.scene.add(key);
    const side = new THREE.DirectionalLight('#cfe0ff', .45); side.position.set(-1, .2, .4); this.scene.add(side);
    this.occG = new THREE.Group(); this.garG = new THREE.Group(); this.scene.add(this.occG, this.garG);
    this.occMat = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.filter = new PoseFilter();
    this.cal = { shoulder: 1, chest: 1, waist: 1, hip: 1, n: 0 }; this.limbCal = {};
    this.geos = []; this.occGeos = []; this.pose = null; this.frames = 0;
  }
  /** media: <video> or <img>; W,H its pixel size. */
  setSource(media, W, H) {
    this.W = W; this.H = H;
    if (this.bg) this.bg.dispose();
    this.bg = media.tagName === 'VIDEO' ? new THREE.VideoTexture(media) : new THREE.Texture(media);
    this.bg.colorSpace = THREE.SRGBColorSpace; this.bg.needsUpdate = true; this.scene.background = this.bg;
    // render at most ~960px on the long side: plenty for a mirror, light on phones
    const s = Math.min(1, (IS_MOBILE ? 720 : 1080) / Math.max(W, H));
    this.renderer.setSize(Math.round(W * s), Math.round(H * s), false);
    Object.assign(this.cam, { left: 0, right: W, top: 0, bottom: -H }); this.cam.updateProjectionMatrix();
    this.filter.reset(); this.cal = { shoulder: 1, chest: 1, waist: 1, hip: 1, n: 0 }; this.limbCal = {}; this.pose = null;
  }
  /** Body HUD: show the tracked 3D body as a cyan wireframe. */
  setHud(v) {
    Object.assign(this.occMat, { colorWrite: v, wireframe: v, transparent: v, opacity: .35 }); this.occMat.color.set('#C9A86A'); this.occMat.needsUpdate = true;
    if (this.pose) this.render();
  }
  setMirrored(v) { this.renderer.domElement.style.transform = v ? 'scaleX(-1)' : ''; }
  setProfile(pr) {
    const k = JSON.stringify(pr); if (k === this.prKey) return; this.prKey = k; this.outKey = '';
    this.body = new BodyModel(pr); clear(this.occG);
    // invisible depth-only body: hides garment parts that are behind the wearer
    const b = buildBody(this.body); const keep = [];
    b.traverse(o => { if (o.isMesh && o.geometry.userData.secs) keep.push(o); });
    this.occGeos = [];
    for (const m of keep) { const geo = m.geometry.clone(); geo.userData = m.geometry.userData; const mesh = new THREE.Mesh(geo, this.occMat); mesh.renderOrder = -1; mesh.frustumCulled = false; this.occG.add(mesh); this.occGeos.push(geo); }
  }
  setOutfit(items, reports = {}, opts = {}) {
    const key = JSON.stringify([this.prKey?.length, items.map(it => it.imported ? ['i', it.imported.id, it.imported.scale, !!it.imported.back, !!it.imported.glbAsset] : ['c', it.spec.id, it.spec.color, it.spec.report.size]), !!opts.heatmap]);
    if (key === this.outKey || !this.body) return; this.outKey = key;
    clear(this.garG); this.geos = [];
    const g = buildOutfitGroup(this.body, items, reports, opts, null); this.garG.add(g);
    const seen = new Set();
    this.bounds = [];
    g.traverse(o => {
      if (!o.isMesh) return;
      if (o.userData.bound) { this.bounds.push(o.userData.bound); o.frustumCulled = false; return; } // AI 3D garment
      if (o.userData.rigid || !o.geometry.userData.secs) { o.visible = false; return; }
      o.frustumCulled = false;
      if (!seen.has(o.geometry)) { seen.add(o.geometry); this.geos.push(o.geometry); }
    });
    if (this.pose) { this.embedAll(); this.render(); }
  }

  /** det: {lm, world, mask?} from MediaPipe (un-mirrored image coordinates). Returns tracking info. */
  update(det, tSec) {
    if (!det || !this.body) { this.garG.visible = false; this.render(); return null; }
    const { lm, world } = this.filter.run(det.lm, det.world, tSec);
    const pose = this.solve(lm, world);
    if (!pose) { this.garG.visible = false; this.render(); return null; }
    this.pose = pose;
    if (det.mask) this.calibrate(det.mask, lm);
    this.garG.visible = true;
    this.embedAll(); this.render();
    return { yaw: pose.yaw, facing: pose.facing, scale: (this.cal.chest + this.cal.waist + this.cal.hip) / 3 };
  }

  solve(lm, world) {
    const { W, H } = this, body = this.body, pr = body.pr;
    const vis = i => lm[i].visibility ?? 1;
    if ([11, 12, 23, 24].some(i => vis(i) < .35)) return null;
    const P2 = i => V3(lm[i].x * W, -lm[i].y * H, 0);
    // pixels per metre from the same segment measured in the image and in world space
    const sw = V3().addVectors(world[11], world[12]).multiplyScalar(.5), hw = V3().addVectors(world[23], world[24]).multiplyScalar(.5);
    const s2 = V3().addVectors(P2(11), P2(12)).multiplyScalar(.5), h2 = V3().addVectors(P2(23), P2(24)).multiplyScalar(.5);
    const pxPerM = s2.distanceTo(h2) / Math.max(.05, Math.hypot(sw.x - hw.x, sw.y - hw.y));
    const Q = i => { const p = P2(i); p.z = -world[i].z * pxPerM; return p; };
    const LS = Q(11), RS = Q(12), LH = Q(23), RH = Q(24);
    const SC = V3().addVectors(LS, RS).multiplyScalar(.5), HC = V3().addVectors(LH, RH).multiplyScalar(.5);
    const d = V3().subVectors(HC, SC), up = d.clone().normalize().negate();
    const k = d.length() / pr.torso; // px per body-cm
    const ortho = v => v.sub(up.clone().multiplyScalar(v.dot(up))).normalize();
    const lS = ortho(V3().subVectors(LS, RS)), lH = ortho(V3().subVectors(LH, RH));
    if (lH.dot(lS) < 0) lH.negate();
    const fS = V3().crossVectors(lS, up).normalize();
    const yaw = Math.atan2(fS.x, fS.z) * 180 / Math.PI; // 0 = facing the camera, ±180 = back to camera
    const torso = (t) => {
      const c = SC.clone().addScaledVector(d, t);
      const l = ortho(lS.clone().lerp(lH, clamp(t, 0, 1)));
      return { c, l, f: V3().crossVectors(l, up).normalize() };
    };
    // limbs: same parametrisation as the A-pose body model, built on the live joints
    const arms = {}, legs = {}, armLen = pr.arm * .54 * k, foreLen = pr.arm * .46 * k;
    for (const side of [1, -1]) {
      const [s, e, w] = side > 0 ? [11, 13, 15] : [12, 14, 16];
      const S = Q(s);
      let E = vis(e) > .3 ? Q(e) : S.clone().addScaledVector(up, -armLen);
      if (E.distanceTo(S) < armLen * .3) E = S.clone().addScaledVector(up, -armLen);
      let Wr = vis(w) > .3 ? Q(w) : E.clone().add(V3().subVectors(E, S).setLength(foreLen));
      const d1 = V3().subVectors(E, S).normalize();
      arms[side] = new Limb([S.clone().addScaledVector(d1, -4 * k), S, S.clone().lerp(E, .5), E, E.clone().lerp(Wr, .5), Wr], [1, 1]);
      const [h, kn, an] = side > 0 ? [23, 25, 27] : [24, 26, 28];
      const Hj = Q(h), thigh = (pr.inseam * .55 + 6) * k, shin = pr.inseam * .5 * k;
      const K = vis(kn) > .3 ? Q(kn) : Hj.clone().addScaledVector(up, -thigh);
      const A = vis(an) > .3 ? Q(an) : K.clone().add(V3().subVectors(K, Hj).setLength(shin));
      const P0 = Hj.clone().addScaledVector(up, 4 * k);
      legs[side] = new Limb([P0, P0.clone().lerp(K, .5), K, K.clone().lerp(A, .45), A], [1, 1]);
    }
    const fArm = torso(.15).f, fLeg = torso(1).f;
    const limb = (which, side, t) => {
      const L = which === 'arm' ? arms[side] : legs[side], { c, d: dir } = L.frame(t);
      const x = V3().crossVectors(which === 'arm' ? fArm : fLeg, dir).normalize(), z = V3().crossVectors(dir, x).normalize();
      return { c, x, z };
    };
    const faceVis = (vis(0) + vis(2) + vis(5)) / 3;
    return { k, torso, limb, yaw, facing: Math.abs(yaw) < 60 ? 'front' : Math.abs(yaw) > 120 ? 'back' : 'side', faceVis, SC, HC, d, up, lS, fS };
  }

  /** Measure the person's silhouette at chest / waist / hip and scale the body (and garment) to it. */
  calibrate(mask, lm) {
    const p = this.pose, { W, H } = this, body = this.body, pr = body.pr, k = p.k;
    const { data, w: mw, h: mh } = mask;
    const at = (x, y) => { const mx = Math.round(x / W * (mw - 1)), my = Math.round(-y / H * (mh - 1)); return mx < 0 || my < 0 || mx >= mw || my >= mh ? 0 : data[my * mw + mx]; };
    // arm segments in image space (arms touching the body must not count as torso width)
    const seg = (a, b) => [V3(lm[a].x * W, -lm[a].y * H), V3(lm[b].x * W, -lm[b].y * H)];
    const arms = [seg(11, 13), seg(13, 15), seg(12, 14), seg(14, 16)];
    const armR = pr.chest * .05 * k * 1.25;
    const nearArm = q => arms.some(([a, b]) => { const ab = V3().subVectors(b, a), t = clamp(V3().subVectors(q, a).dot(ab) / (ab.lengthSq() || 1), 0, 1); return a.clone().addScaledVector(ab, t).distanceTo(q) < armR; });
    const d2 = V3(p.d.x, p.d.y, 0).normalize(), h = V3(-d2.y, d2.x, 0);
    for (const [zone, t] of [['shoulder', .04], ['chest', .3], ['waist', .7], ['hip', 1]]) {
      const fr = p.torso(t), y = body.shY - t * pr.torso, b = body.torso(y);
      const c2 = V3(fr.c.x, fr.c.y, 0);
      const half = Math.sqrt((b.a * fr.l.dot(h)) ** 2 + (b.b * fr.f.dot(h)) ** 2) * k; // predicted projected half-width
      // walk out from the centre line to the silhouette edge on each side; a side that runs into an arm is not a body edge
      const sides = [];
      for (const sgn of [1, -1]) {
        let s = 0, byArm = false; const max = half * 2.2;
        for (; s < max; s += 2) { const q = c2.clone().addScaledVector(h, sgn * s); if (at(q.x, q.y) < .5) break; if (s > half * .5 && nearArm(q)) { byArm = true; break; } }
        if (!byArm && s < max) sides.push(s);
      }
      if (half < 4 || !sides.length) continue;
      const ext = sides.length === 2 ? sides[0] + sides[1] : sides[0] * 2;
      const ratio = clamp(ext / (2 * half), .88, 1.35);
      this.cal[zone] = this.cal.n < 3 ? ratio : lerp(this.cal[zone], ratio, .15);
    }
    // arms and legs: measure each limb across its own direction; garments must cover what the person is wearing
    for (const [which, side, ts] of [['leg', 1, [.25, .5, .8]], ['leg', -1, [.25, .5, .8]], ['arm', 1, [.35, .75]], ['arm', -1, [.35, .75]]]) {
      const L = which === 'leg' ? body.legs[side] : body.arms[side], key = which + side;
      const vals = [];
      for (const t of ts) {
        const fr = p.limb(which, side, t), dir2 = V3(fr.x.x, fr.x.y, 0); if (dir2.length() < .3) continue; dir2.normalize();
        const c2 = V3(fr.c.x, fr.c.y, 0), half = L.r(t) * k * Math.max(.4, Math.hypot(fr.x.x, fr.x.y));
        // only the OUTER edge is trustworthy: inward, a thigh touches the other thigh and an arm touches the torso
        const out2 = V3(p.lS.x * side, p.lS.y * side, 0); const sgnOut = dir2.dot(out2) >= 0 ? 1 : -1;
        let sOut = 0; for (; sOut < half * 2.2; sOut += 1.5) { const q = c2.clone().addScaledVector(dir2, sgnOut * sOut); if (at(q.x, q.y) < .5) break; }
        if (half > 2 && sOut > 2) vals.push([t, clamp(sOut / half, .88, which === 'leg' ? 1.3 : 1.25)]);
      }
      if (!vals.length) continue;
      const prev = this.limbCal[key];
      this.limbCal[key] = vals.map(([t, r]) => { const old = prev && prev.find(q => q[0] === t); return [t, old && this.cal.n > 3 ? lerp(old[1], r, .2) : r]; });
    }
    this.cal.n++;
  }
  limbCalAt(which, side, t) {
    const v = this.limbCal[which + side]; if (!v || !v.length) return 1;
    // near the hip/shoulder the limb sits under the torso garment: fade the adjustment in so bottoms never poke over tops
    const ramp = clamp((t - (which === 'leg' ? .1 : .25)) / .15, 0, 1);
    return lerp(1, this.limbCalRaw(v, t), ramp);
  }
  limbCalRaw(v, t) {
    if (t <= v[0][0]) return v[0][1];
    for (let i = 0; i < v.length - 1; i++) if (t <= v[i + 1][0]) return lerp(v[i][1], v[i + 1][1], (t - v[i][0]) / (v[i + 1][0] - v[i][0]));
    return v[v.length - 1][1];
  }
  calAt(y) {
    const Z = this.body.zoneY, c = this.cal;
    if (y >= Z.shoulder) return c.shoulder;
    if (y >= Z.chest) return lerp(c.chest, c.shoulder, (y - Z.chest) / (Z.shoulder - Z.chest));
    if (y >= Z.waist) return lerp(c.waist, c.chest, (y - Z.waist) / (Z.chest - Z.waist));
    if (y >= Z.hip) return lerp(c.hip, c.waist, (y - Z.hip) / (Z.waist - Z.hip));
    return c.hip;
  }

  embed(geo) {
    const { secs, seg, caps } = geo.userData, p = this.pose, body = this.body, pr = body.pr, k = p.k;
    if (!geo.userData.cs) { geo.userData.cs = Array.from({ length: seg + 1 }, (_, j) => [Math.cos(j / seg * Math.PI * 2), Math.sin(j / seg * Math.PI * 2)]); }
    const cs = geo.userData.cs, pos = geo.attributes.position.array;
    const centers = []; let o = 0;
    for (const s of secs) {
      let c, x, z, sc;
      if (s.bind.k === 't') { const t = (body.shY - s.bind.y) / pr.torso, fr = p.torso(t); c = fr.c.addScaledVector(fr.f, s.bind.cz * k); x = fr.l; z = fr.f; sc = k * this.calAt(s.bind.y); }
      else { const fr = p.limb(s.bind.which, s.bind.side, s.bind.t); c = fr.c; x = fr.x; z = fr.z; sc = k * this.limbCalAt(s.bind.which, s.bind.side, s.bind.t); }
      const a = s.a * sc, b = s.b * sc; centers.push(c);
      const dr = geo.userData.drape, D = dr ? V3().crossVectors(z, x) : null;
      for (let j = 0; j <= seg; j++) {
        const ca = cs[j][0] * a, sb = cs[j][1] * b;
        let px = c.x + x.x * ca + z.x * sb, py = c.y + x.y * ca + z.y * sb, pz = c.z + x.z * ca + z.z * sb;
        if (dr) { // keep the simulated drape: offsets are stored in the garment's local frame, in cm
          const dx = dr[o] * k, dy = dr[o + 1] * k, dz = dr[o + 2] * k;
          px += x.x * dx + D.x * dy + z.x * dz; py += x.y * dx + D.y * dy + z.y * dz; pz += x.z * dx + D.z * dy + z.z * dz;
        }
        pos[o++] = px; pos[o++] = py; pos[o++] = pz;
      }
    }
    for (const [i, on] of [[0, caps[0]], [secs.length - 1, caps[1]]]) if (on) { const c = centers[i]; pos[o++] = c.x; pos[o++] = c.y; pos[o++] = c.z; }
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
  }
  embedAll() { for (const g of this.occGeos) this.embed(g); for (const g of this.geos) this.embed(g); for (const b of this.bounds || []) b.apply(this.pose, y => this.calAt(y)); }
  render() { if (this.bg && this.bg.isVideoTexture === false) this.bg.needsUpdate = false; this.renderer.render(this.scene, this.cam); }
  /** Mirrored JPEG of what the user sees. */
  snapshot(mirrored = true) {
    this.render();
    const src = this.renderer.domElement, c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
    const x = c.getContext('2d'); if (mirrored) { x.translate(c.width, 0); x.scale(-1, 1); } x.drawImage(src, 0, 0);
    return c.toDataURL('image/jpeg', .92);
  }
  dispose() { this.renderer.dispose(); this.bg?.dispose(); }
}

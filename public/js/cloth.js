// Cloth drape: XPBD (extended position-based dynamics) on the garment surfaces.
// Each garment loft becomes a particle grid with stretch, shear and bend constraints. It hangs from its
// shoulders / waistband under gravity, collides with the body and limbs, and settles into a real drape.
// The settled shape is stored as per-vertex offsets in the garment's local frames, so the live try-on
// keeps the same folds while re-posing the garment onto a moving person.
import * as THREE from 'three';

const MOBILE = matchMedia('(pointer:coarse)').matches;

export function drapeGarment(geo, body, opts = {}) {
  const ud = geo.userData, secs = ud.secs, seg = ud.seg;
  if (!secs || secs.length < 3) return;
  const R = seg + 1, nr = secs.length, n = nr * seg;
  const pos = geo.attributes.position.array;
  const x = new Float32Array(n * 3), prev = new Float32Array(n * 3), x0 = new Float32Array(n * 3), w = new Float32Array(n).fill(1);
  for (let i = 0; i < nr; i++) for (let j = 0; j < seg; j++) {
    const p = i * seg + j, v = (i * R + j) * 3;
    x[p * 3] = x0[p * 3] = prev[p * 3] = pos[v]; x[p * 3 + 1] = x0[p * 3 + 1] = prev[p * 3 + 1] = pos[v + 1]; x[p * 3 + 2] = x0[p * 3 + 2] = prev[p * 3 + 2] = pos[v + 2];
  }
  // pins: the first rings (neckline / waistband / sleeve head) and everything resting on the shoulders
  for (let i = 0; i < nr; i++) {
    const b = secs[i].bind, pin = i < 2 || (b.k === 't' && b.y > body.shY - 3) || (b.k === 'l' && b.which === 'arm' && b.t < .22);
    if (pin) for (let j = 0; j < seg; j++) w[i * seg + j] = 0;
  }
  // only test the body parts this garment can actually touch: a sleeve its own arm, a trouser leg its own leg,
  // a torso piece the torso ellipse (plus the legs, for hems that fall below the hips)
  const b0 = secs[0].bind, own = b0.k === 'l' ? [[b0.which === 'arm' ? 'arms' : 'legs', b0.side]] : [['legs', 1], ['legs', -1]];
  const caps = [];
  for (const [which, side] of own) {
    const limb = body[which][side], seg = [];
    for (let t = 0; t <= 1.001; t += .1) { const { c } = limb.frame(t); seg.push([c.x, c.y, c.z, limb.r(t)]); }
    caps.push(seg);
  }
  const isTorso = b0.k === 't';
  const thick = opts.thickness ?? .55, G = -980, frames = MOBILE ? 36 : 48, subs = 5, dt = 1 / 60 / subs, damp = .98;
  const torsoTop = body.neckTop, torsoBot = body.crotchY;
  const collide = p => {
    const k = p * 3; let px = x[k], py = x[k + 1], pz = x[k + 2];
    if (isTorso && py < torsoTop && py > torsoBot) {
      const t = body.torso(py), a = t.a + thick, b = t.b + thick, dz = pz - t.cz, r = (px / a) ** 2 + (dz / b) ** 2;
      if (r < 1) { const s = 1 / Math.sqrt(r || 1e-6); px *= s; pz = t.cz + dz * s; }
    }
    if (isTorso && py > torsoBot + 4) { /* above the legs: torso only */ } else for (const cs of caps) for (let q = 0; q < cs.length - 1; q++) {
      const [ax, ay, az, ar] = cs[q], [bx, by, bz, br] = cs[q + 1];
      if (Math.abs(py - (ay + by) / 2) > Math.abs(ay - by) / 2 + ar + 3) continue;
      const ex = bx - ax, ey = by - ay, ez = bz - az, l2 = ex * ex + ey * ey + ez * ez || 1;
      let u = ((px - ax) * ex + (py - ay) * ey + (pz - az) * ez) / l2; u = u < 0 ? 0 : u > 1 ? 1 : u;
      const cx = ax + ex * u, cy = ay + ey * u, cz = az + ez * u, rr = ar + (br - ar) * u + thick;
      const dx = px - cx, dy = py - cy, dz = pz - cz, d = Math.hypot(dx, dy, dz);
      if (d < rr && d > 1e-4) { const s = rr / d; px = cx + dx * s; py = cy + dy * s; pz = cz + dz * s; }
    }
    if (px !== x[k] || py !== x[k + 1] || pz !== x[k + 2]) {
      // friction: kill most tangential sliding on contact
      prev[k] += (px - x[k]) + (x[k] - prev[k]) * .6; prev[k + 1] += (py - x[k + 1]) + (x[k + 1] - prev[k + 1]) * .6; prev[k + 2] += (pz - x[k + 2]) + (x[k + 2] - prev[k + 2]) * .6;
      x[k] = px; x[k + 1] = py; x[k + 2] = pz;
    }
  };
  // the cloth must start outside the body, and its rest shape is measured from that collision-free state;
  // otherwise collision and stiffness fight every step and pump energy into the cloth
  for (let p = 0; p < n; p++) collide(p);
  for (let p = 0; p < n * 3; p++) prev[p] = x[p]; // x0 keeps the un-draped shape: offsets are measured from it
  // constraints
  const A = [], B = [], L = [], K = [];
  const id = (i, j) => i * seg + ((j + seg) % seg);
  const add = (a, b, comp) => { const dx = x[a * 3] - x[b * 3], dy = x[a * 3 + 1] - x[b * 3 + 1], dz = x[a * 3 + 2] - x[b * 3 + 2]; A.push(a); B.push(b); L.push(Math.hypot(dx, dy, dz)); K.push(comp); };
  for (let i = 0; i < nr; i++) for (let j = 0; j < seg; j++) {
    add(id(i, j), id(i, j + 1), 0);                       // weft
    if (i + 1 < nr) { add(id(i, j), id(i + 1, j), 0);   // warp
      add(id(i, j), id(i + 1, j + 1), 1e-6); add(id(i, j + 1), id(i + 1, j), 1e-6); } // shear
    if (i + 2 < nr) add(id(i, j), id(i + 2, j), opts.bend ?? 4e-4);                   // bending (soft)
    add(id(i, j), id(i, j + 2), opts.bend ?? 4e-4);
  }
  const m = A.length, cA = Int32Array.from(A), cB = Int32Array.from(B), cL = Float32Array.from(L), cK = Float32Array.from(K);
  // colliders: torso ellipses by height, limb capsules sampled along each limb
  for (let f = 0; f < frames; f++) for (let s = 0; s < subs; s++) {
    for (let p = 0; p < n; p++) {
      if (!w[p]) continue; const k = p * 3;
      let vx = (x[k] - prev[k]) * damp, vy = (x[k + 1] - prev[k + 1]) * damp, vz = (x[k + 2] - prev[k + 2]) * damp;
      const sp = Math.hypot(vx, vy, vz); if (sp > .8) { const r = .8 / sp; vx *= r; vy *= r; vz *= r; } // speed limit: no step can explode
      prev[k] = x[k]; prev[k + 1] = x[k + 1]; prev[k + 2] = x[k + 2];
      x[k] += vx; x[k + 1] += vy + G * dt * dt; x[k + 2] += vz;
    }
    const inv = 1 / (dt * dt);
    for (let c = 0; c < m; c++) {
      const a = cA[c], b = cB[c], wa = w[a], wb = w[b], ws = wa + wb; if (!ws) continue;
      const ka = a * 3, kb = b * 3, dx = x[ka] - x[kb], dy = x[ka + 1] - x[kb + 1], dz = x[ka + 2] - x[kb + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6, C = d - cL[c];
      const lam = -C / (ws + cK[c] * inv), nx = dx / d, ny = dy / d, nz = dz / d;
      x[ka] += wa * lam * nx; x[ka + 1] += wa * lam * ny; x[ka + 2] += wa * lam * nz;
      x[kb] -= wb * lam * nx; x[kb + 1] -= wb * lam * ny; x[kb + 2] -= wb * lam * nz;
    }
    for (let p = 0; p < n; p++) if (w[p]) collide(p);
    if (opts.debug && s === subs - 1) { let mx = 0, at = -1; for (let p = 0; p < n; p++) { const v = Math.abs(x[p * 3]) + Math.abs(x[p * 3 + 1]) + Math.abs(x[p * 3 + 2]); if (v > mx) { mx = v; at = p; } } opts.debug.push([f, Math.round(mx), at, Math.floor(at / seg), secs[Math.floor(at / seg)]?.bind?.y | 0]); }
  }
  // write back + store local offsets for the live engine
  const drape = new Float32Array(pos.length);
  const D = new THREE.Vector3();
  for (let i = 0; i < nr; i++) {
    const sc = secs[i]; D.crossVectors(sc.z, sc.x);
    for (let j = 0; j <= seg; j++) {
      const p = i * seg + (j % seg), v = (i * R + j) * 3;
      const ddx = x[p * 3] - x0[p * 3], ddy = x[p * 3 + 1] - x0[p * 3 + 1], ddz = x[p * 3 + 2] - x0[p * 3 + 2];
      pos[v] = x[p * 3]; pos[v + 1] = x[p * 3 + 1]; pos[v + 2] = x[p * 3 + 2];
      drape[v] = ddx * sc.x.x + ddy * sc.x.y + ddz * sc.x.z;
      drape[v + 1] = ddx * D.x + ddy * D.y + ddz * D.z;
      drape[v + 2] = ddx * sc.z.x + ddy * sc.z.y + ddz * sc.z.z;
    }
  }
  // cap centres follow their rings
  let o = nr * R * 3;
  for (const [i, on] of [[0, ud.caps[0]], [nr - 1, ud.caps[1]]]) if (on) {
    let cx = 0, cy = 0, cz = 0; for (let j = 0; j < seg; j++) { const p = (i * seg + j) * 3; cx += x[p]; cy += x[p + 1]; cz += x[p + 2]; }
    pos[o] = cx / seg; pos[o + 1] = cy / seg; pos[o + 2] = cz / seg; o += 3;
  }
  ud.drape = drape;
  geo.attributes.position.needsUpdate = true;
  geo.computeVertexNormals();
}

// Body shape from silhouettes: the front view gives your width and the side view your depth,
// measured every 3 cm from the crotch to the shoulders. The 3D body, the fit engine and the
// live try-on all use this real outline instead of an average shape.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** One view -> per-height half-extent in cm. view: {mask:{data,w,h}, lm, W, H}; height in cm. */
function profileFromView(view, height, side) {
  const { mask, lm, W, H } = view;
  const at = (x, y) => { const mx = Math.round(x / W * (mask.w - 1)), my = Math.round(y / H * (mask.h - 1)); return mx < 0 || my < 0 || mx >= mask.w || my >= mask.h ? 0 : mask.data[my * mask.w + mx]; };
  const P = i => ({ x: lm[i].x * W, y: lm[i].y * H });
  const eyeY = (P(2).y + P(5).y) / 2, heelY = (P(29).y + P(30).y) / 2;
  const pxPerCm = Math.abs(heelY - eyeY) / .936 / height;
  if (!(pxPerCm > 0)) return null;
  const sc = { x: (P(11).x + P(12).x) / 2, y: (P(11).y + P(12).y) / 2 }, hc = { x: (P(23).x + P(24).x) / 2, y: (P(23).y + P(24).y) / 2 };
  // arm segments: in the front view an arm touching the body must not count as body width
  const arms = side ? [] : [[P(11), P(13)], [P(13), P(15)], [P(12), P(14)], [P(14), P(16)]];
  const armR = Math.abs(P(11).x - P(12).x) * .16;
  const nearArm = (x, y) => arms.some(([a, b]) => { const ex = b.x - a.x, ey = b.y - a.y, t = clamp(((x - a.x) * ex + (y - a.y) * ey) / ((ex * ex + ey * ey) || 1), 0, 1); return Math.hypot(a.x + ex * t - x, a.y + ey * t - y) < armR; });
  const out = [], shoulderCm = (heelY - sc.y) / pxPerCm, crotchCm = (heelY - hc.y) / pxPerCm - 7;
  for (let yCm = crotchCm; yCm <= shoulderCm - 1; yCm += 3) {
    const y = heelY - yCm * pxPerCm, u = clamp((y - sc.y) / ((hc.y - sc.y) || 1), 0, 1.2), cx = sc.x + (hc.x - sc.x) * u;
    const ext = [];
    for (const dir of [1, -1]) {
      let s = 0, blocked = false; const max = W * .35;
      for (; s < max; s += 1) { const x = cx + dir * s; if (at(x, y) < .5) break; if (!side && s > 6 && nearArm(x, y)) { blocked = true; break; } }
      if (!blocked && s < max) ext.push(s);
    }
    if (!ext.length) continue;
    const full = ext.length === 2 ? ext[0] + ext[1] : ext[0] * 2;
    out.push({ y: yCm, half: full / 2 / pxPerCm });
  }
  return out.length >= 5 ? out : null;
}

const median3 = arr => arr.map((v, i) => { const w = [arr[i - 1], v, arr[i + 1]].filter(q => q != null).sort((a, b) => a - b); return w[w.length >> 1]; });

/** front (required) and side (optional) views -> {samples:[{y,a,b}], chest, waist, hip}. */
export function shapeFromSilhouettes(front, side, height) {
  const F = profileFromView(front, height, false);
  if (!F) return null;
  const Sd = side ? profileFromView(side, height, true) : null;
  const fa = median3(F.map(s => s.half));
  const samples = F.map((s, i) => {
    let b = null;
    if (Sd) { const near = Sd.reduce((best, q) => (Math.abs(q.y - s.y) < Math.abs(best.y - s.y) ? q : best), Sd[0]); if (Math.abs(near.y - s.y) < 4) b = near.half; }
    return { y: s.y, a: fa[i], b };
  });
  // depth unknown without a side view: use typical depth/width ratios by height
  const yMin = samples[0].y, yMax = samples[samples.length - 1].y;
  for (const s of samples) if (s.b == null) { const u = (s.y - yMin) / ((yMax - yMin) || 1); s.b = s.a * (u > .75 ? .68 : u > .45 ? .74 : .76); }
  const circ = (a, b) => Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))); // Ramanujan
  const band = (lo, hi, pick) => { const v = samples.filter(s => (s.y - yMin) / (yMax - yMin) >= lo && (s.y - yMin) / (yMax - yMin) <= hi).map(s => circ(s.a, s.b)); return v.length ? pick(...v) : null; };
  const r1 = v => (v == null ? null : Math.round(v * 10) / 10);
  return {
    samples: samples.map(s => ({ y: r1(s.y), a: r1(s.a), b: r1(s.b) })),
    hip: r1(band(0, .3, Math.max)), waist: r1(band(.35, .65, Math.min)), chest: r1(band(.7, .95, Math.max)),
    hasSide: !!Sd,
  };
}

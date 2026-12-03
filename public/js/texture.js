// Texture prep for 3D: remove the photo's own lighting so the 3D renderer can light the garment itself.
// Product photos carry soft studio shading (darker sides, shadowed folds). Baked into a 3D texture it
// doubles up with the renderer's lighting and makes the garment look dirty. We divide out the
// low-frequency light (a wide, alpha-aware blur of brightness) and keep every high-frequency detail:
// prints, logos, stitching, piping and the fabric's weave stay exactly as in the photo.

const cache = new WeakMap();

/** canvas|img -> new canvas with lighting flattened (same size). strength 0..1. Cached per source. */
export function delight(src, strength = .75) {
  if (!src) return src;
  const hit = cache.get(src); if (hit) return hit;
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const ox = out.getContext('2d', { willReadFrequently: true }); ox.drawImage(src, 0, 0, w, h);
  const img = ox.getImageData(0, 0, w, h), d = img.data;
  // low-res light map: alpha-weighted brightness, blurred over ~1/8 of the garment
  const s = Math.max(1, Math.round(Math.max(w, h) / 96)), lw = Math.ceil(w / s), lh = Math.ceil(h / s);
  const L = new Float32Array(lw * lh), A = new Float32Array(lw * lh);
  let sumL = 0, sumA = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, a = d[i + 3] / 255; if (a < .3) continue;
    const l = .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2], q = ((y / s) | 0) * lw + ((x / s) | 0);
    L[q] += l * a; A[q] += a; sumL += l * a; sumA += a;
  }
  if (sumA < 10) { cache.set(src, out); return out; }
  const mean = sumL / sumA, R = Math.max(2, Math.round(Math.max(lw, lh) / 10));
  const blur = (v, W, H, r) => { // separable box blur, run twice (close to gaussian)
    const t = new Float32Array(W * H), o = new Float32Array(W * H);
    for (let pass = 0; pass < 2; pass++) {
      const inp = pass ? o.slice() : v;
      for (let y = 0; y < H; y++) { let acc = 0; for (let x = -r; x <= r; x++) acc += inp[y * W + Math.min(W - 1, Math.max(0, x))]; for (let x = 0; x < W; x++) { t[y * W + x] = acc / (2 * r + 1); acc += inp[y * W + Math.min(W - 1, x + r + 1)] - inp[y * W + Math.max(0, x - r)]; } }
      for (let x = 0; x < W; x++) { let acc = 0; for (let y = -r; y <= r; y++) acc += t[Math.min(H - 1, Math.max(0, y)) * W + x]; for (let y = 0; y < H; y++) { o[y * W + x] = acc / (2 * r + 1); acc += t[Math.min(H - 1, y + r + 1) * W + x] - t[Math.max(0, y - r) * W + x]; } }
    }
    return o;
  };
  const bL = blur(L, lw, lh, R), bA = blur(A, lw, lh, R);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4; if (d[i + 3] < 8) continue;
    // bilinear lookup in the light map
    const fx = Math.min(lw - 1.001, Math.max(0, x / s - .5)), fy = Math.min(lh - 1.001, Math.max(0, y / s - .5)), x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0;
    const at = (xx, yy) => { const q = yy * lw + xx; return bA[q] > 1e-4 ? bL[q] / bA[q] : mean; };
    const local = (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
    const g = Math.min(1.7, Math.max(.6, Math.pow(mean / Math.max(4, local), strength)));
    d[i] = Math.min(255, d[i] * g); d[i + 1] = Math.min(255, d[i + 1] * g); d[i + 2] = Math.min(255, d[i + 2] * g);
  }
  ox.putImageData(img, 0, 0);
  cache.set(src, out);
  return out;
}

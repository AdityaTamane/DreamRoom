// Garment import: person photos -> AI clothes segmentation; product shots / flat-lays -> background removal.
import { detectImage, segmentImage } from './vision.js';
import { makeFrame, flatTemplate } from './render.js';

export function loadImage(src) {
  return new Promise((res, rej) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.onerror = () => rej(new Error('Could not load that image')); im.src = src; });
}
export const fileToDataUrl = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });

export function guessKind(text = '') {
  const t = text.toLowerCase();
  if (/track ?suit|co-?ord|\bset\b|jumpsuit|dungaree|overall|night ?suit|pyjama set|kurta set/.test(t)) return 'set';
  if (/anarkali|gown|dress|maxi|frock|lehenga/.test(t)) return /sleeveless|strap|slip/.test(t) ? 'dress-sleeveless' : 'dress';
  if (/skirt|shorts/.test(t)) return 'skirt';
  if (/jean|trouser|pant|jogger|chino|cargo|legging|palazzo|pyjama|track/.test(t)) return 'pants';
  if (/sleeveless|tank|vest|camisole|crop top/.test(t)) return 'sleeveless';
  if (/t-shirt|tshirt|tee|polo/.test(t)) return 'short';
  if (/shirt|kurta|kurti|jacket|hoodie|sweat|blazer|coat|cardigan|full sleeve|long sleeve/.test(t)) return 'long';
  return 'short';
}
export const KIND_LABEL = { short: 'Top · short sleeve', long: 'Top · long sleeve', sleeveless: 'Top · sleeveless', dress: 'Dress · with sleeves', 'dress-sleeveless': 'Dress · sleeveless', pants: 'Pants / jeans', skirt: 'Skirt / shorts', set: 'Full set · top + bottom (tracksuit, co-ord)' };
export const catOfKind = k => k === 'pants' || k === 'skirt' ? 'bottom' : k.startsWith('dress') || k === 'set' ? 'dress' : 'top';

function floodRemove(d, W, H) {
  const n = W * H, alpha = new Uint8ClampedArray(n).fill(255);
  // already transparent PNG?
  let tb = 0, bc = 0;
  for (let x = 0; x < W; x += 2) for (const y of [0, H - 1]) { bc++; if (d[(y * W + x) * 4 + 3] < 20) tb++; }
  if (tb / bc > .5) { for (let i = 0; i < n; i++) alpha[i] = d[i * 4 + 3]; return alpha; }
  const border = [];
  for (let x = 0; x < W; x++) border.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) border.push(y * W, y * W + W - 1);
  const med = ch => { const v = border.filter((_, i) => i % 3 === 0).map(i => d[i * 4 + ch]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const bg = [med(0), med(1), med(2)];
  const dist = (i, c) => Math.hypot(d[i * 4] - c[0], d[i * 4 + 1] - c[1], d[i * 4 + 2] - c[2]);
  const TOL = 40, seen = new Uint8Array(n), q = new Int32Array(n); let qh = 0, qt = 0;
  for (const i of border) if (!seen[i] && dist(i, bg) < TOL * 1.3) { seen[i] = 1; q[qt++] = i; }
  while (qh < qt) {
    const i = q[qh++]; alpha[i] = 0;
    const x = i % W, y = (i / W) | 0;
    const nb = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1];
    for (const j of nb) {
      if (j < 0 || seen[j]) continue;
      const dj = dist(j, bg), local = Math.hypot(d[j * 4] - d[i * 4], d[j * 4 + 1] - d[i * 4 + 1], d[j * 4 + 2] - d[i * 4 + 2]);
      if (dj < TOL || (local < 9 && dj < TOL * 1.9)) { seen[j] = 1; q[qt++] = j; }
    }
  }
  return alpha;
}

function blurAlpha(a, W, H) {
  const o = new Uint8ClampedArray(a.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0, c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) { s += a[yy * W + xx]; c++; } }
    o[y * W + x] = s / c;
  }
  return o;
}

/** Returns {canvas, srcLm, mode, kind, color, coverage}. */
export async function extractGarment(img, kind, onStatus = () => {}, opts = {}) {
  const MAX = 2048, sc = Math.min(1, MAX / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
  const W = Math.round((img.naturalWidth || img.width) * sc), H = Math.round((img.naturalHeight || img.height) * sc);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, W, H);
  const id = x.getImageData(0, 0, W, H);

  onStatus('Looking for a person in the photo…');
  let pose = null;
  try { pose = await detectImage(c); } catch (e) { console.warn('pose failed', e); }
  const person = pose && [11, 12, 23, 24].every(i => (pose.lm[i].visibility ?? 1) > .5);
  let alpha;
  if (person) {
    onStatus('Person found. Extracting the garment with AI segmentation…');
    const m = await segmentImage(c);
    alpha = new Uint8ClampedArray(W * H);
    const F = makeFrame(pose.lm, W, H, null);
    const cat = catOfKind(kind);
    for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
      const mi = Math.min(m.h - 1, (y * m.h / H) | 0) * m.w + Math.min(m.w - 1, (xx * m.w / W) | 0);
      if (m.data[mi] !== 4) continue;
      const t = ((xx - F.SC.x) * F.d.x + (y - F.SC.y) * F.d.y) / F.torsoPx;
      if (cat === 'top' && t > 1.32) continue;
      if (cat === 'bottom' && t < .78) continue;
      alpha[y * W + xx] = 255;
    }
  } else {
    onStatus('Product shot or flat-lay. Removing the background…');
    await new Promise(r => setTimeout(r, 20));
    alpha = floodRemove(id.data, W, H);
  }
  alpha = blurAlpha(alpha, W, H);
  let x0 = W, y0 = H, x1 = -1, y1 = -1, cnt = 0, rs = 0, gs = 0, bs = 0;
  for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
    const i = y * W + xx; if (alpha[i] < 60) continue;
    cnt++; if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y;
    if ((i & 7) === 0) { rs += id.data[i * 4]; gs += id.data[i * 4 + 1]; bs += id.data[i * 4 + 2]; }
  }
  if (cnt < W * H * .01) throw new Error(person ? 'Could not find clothing in that photo.' : 'Could not separate the garment from the background. Try a photo on a plain background, or a photo of someone wearing it.');
  for (let i = 0; i < W * H; i++) id.data[i * 4 + 3] = Math.min(id.data[i * 4 + 3], alpha[i]);
  x.putImageData(id, 0, 0);
  const pad = 2; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const out = document.createElement('canvas'); out.width = cw; out.height = ch;
  out.getContext('2d').drawImage(c, x0, y0, cw, ch, 0, 0, cw, ch);
  // a back-view flat-lay shows the wearer's left on the image left, so mirror the template
  // depth from the metric world landmarks (image-space z is too noisy), converted to cut-out widths,
  // so a turned pose stays turned when the garment is rebuilt in 3D
  let zOf = () => 0;
  if (person && pose.world) {
    const w = pose.world, mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const s2 = mid(pose.lm[11], pose.lm[12]), h2 = mid(pose.lm[23], pose.lm[24]), sw = mid(w[11], w[12]), hw = mid(w[23], w[24]);
    const pxPerM = Math.hypot((s2.x - h2.x) * W, (s2.y - h2.y) * H) / Math.max(.05, Math.hypot(sw.x - hw.x, sw.y - hw.y));
    zOf = i => Math.max(-.6, Math.min(.6, w[i].z * pxPerM / cw));
  }
  const srcLm = person ? pose.lm.map((p, i) => ({ ...p, x: (p.x * W - x0) / cw, y: (p.y * H - y0) / ch, z: zOf(i), zcut: true }))
    : flatTemplate(kind).map(p => (opts.back ? { ...p, x: 1 - p.x } : p));
  const n = Math.max(1, cnt >> 3);
  const hex = '#' + [rs / n, gs / n, bs / n].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  return { canvas: out, srcLm, mode: person ? 'person' : 'flat', kind, color: hex, coverage: cnt / (W * H) };
}

export async function fetchLink(url) {
  let r;
  try { r = await fetch('/api/import?url=' + encodeURIComponent(url)); }
  catch { throw new Error('Link import needs the DreamRoom server. Start it with: python3 server.py'); }
  const j = await r.json().catch(() => ({ ok: false, error: 'Link import needs the DreamRoom server (python3 server.py).' }));
  if (!j.ok) throw new Error(j.error || 'Could not read that link');
  return j;
}
export const proxied = u => '/api/img?url=' + encodeURIComponent(u);

/** Which way is the photo facing, and how usable is it for 3D? -> {view, score}
 *  view: 'front' | 'back' | 'side' | 'flat' (no person). Higher score = more of the body visible,
 *  arms clear of the torso, facing the camera squarely. */
export async function analyzeView(img) {
  let det = null;
  try { det = await detectImage(img); } catch { return { view: 'flat', score: 0 }; }
  if (!det) return { view: 'flat', score: 0 };
  const lm = det.lm, vis = i => (lm[i].visibility ?? 1) > .5 && lm[i].y > 0 && lm[i].y < 1 && lm[i].x > 0 && lm[i].x < 1;
  if (!vis(11) || !vis(12)) return { view: 'flat', score: 0 };
  const dx = lm[11].x - lm[12].x, torso = Math.abs((lm[23].y + lm[24].y) / 2 - (lm[11].y + lm[12].y) / 2) || .3;
  let view = 'front';
  if (Math.abs(dx) < torso * .28) view = 'side';
  else if (dx < 0 || ((lm[0].visibility ?? 1) < .25 && (lm[2].visibility ?? 1) < .25 && (lm[5].visibility ?? 1) < .25)) view = 'back';
  let score = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].filter(vis).length;
  if (vis(27) && vis(28)) score += 3;                              // full length: shows the whole garment
  score += Math.min(1, Math.abs(dx) / (torso * .75)) * 3;          // squarely facing the camera
  const minX = Math.min(lm[11].x, lm[12].x, lm[23].x, lm[24].x), maxX = Math.max(lm[11].x, lm[12].x, lm[23].x, lm[24].x);
  // an arm across the body hides the garment: worst over the chest, mild at the hips / pockets
  const shY = (lm[11].y + lm[12].y) / 2, hipY = (lm[23].y + lm[24].y) / 2;
  for (const i of [13, 14, 15, 16]) if (vis(i) && lm[i].x > minX + .01 && lm[i].x < maxX - .01) score -= 1 + 3 * (1 - Math.max(0, Math.min(1, (lm[i].y - shY) / ((hipY - shY) || .3))));
  return { view, score };
}
export async function classifyView(img) { return (await analyzeView(img)).view; }

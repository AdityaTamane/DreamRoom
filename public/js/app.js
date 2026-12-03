import { BRANDS, CATEGORIES, PRODUCTS, CAT_OF, TYPE_DEFAULTS, productById, brandName, inr } from './data.js';
import { DEFAULT_PROFILE, BUILDS, MEASURES, priorProfile, computeFromScan, bodyShape, sizesFor, sizeChart, fitReport, recommend, easeForRender, verdictText } from './measure.js';
import { makeFrame, avatarLandmarks, drawOutfit, drawStudio, drawFitMap, drawHUD, drawScanBeam, swatchCanvas, shade, VERDICT_COLOR } from './render.js';
import { poseLandmarker, detectImage, startCamera, stopCamera, cameraOn, detectVideo, mirrorLm, smoothLm } from './vision.js';
import { loadImage, fileToDataUrl, extractGarment, guessKind, KIND_LABEL, catOfKind, fetchLink, proxied, analyzeView } from './importer.js';
import { getPref, setPref, wardrobeAll, wardrobePut, wardrobeDel } from './store.js';
import { runGpuJob, toDataUrl, garmentOnWhite, gpuStatus } from './gpu.js';
import { shapeFromSilhouettes } from './bodyshape.js';

// ---------------------------------------------------------------- state & helpers
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = {
  profile: getPref('profile', null) || { ...DEFAULT_PROFILE },
  outfit: getPref('outfit', { top: { type: 'cat', id: 'kt-flux', color: 0 }, bottom: { type: 'cat', id: 'od-apollo', color: 0 } }),
  wardrobe: [], runtime: {}, filters: { brand: null, cat: null, q: '' },
  mirrorMode: 'avatar', fitmap: getPref('fitmap', true), hud: getPref('hud', false), looks: [],
};
let toastT;
function toast(msg, ms = 3200) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }
const saveOutfit = () => setPref('outfit', S.outfit);

function specFor(p, colorIdx = 0, size, pr = S.profile) {
  const rep = fitReport(p, size || recommend(p, pr).size, pr);
  const col = p.colors[colorIdx] || p.colors[0];
  return { ...(TYPE_DEFAULTS[p.type] || {}), ...p, cat: CAT_OF[p.type], color: col.hex, accent: col.accent || shade(col.hex, -.35), ease: easeForRender(rep, pr), lengthCm: rep.row.length, inseamCm: rep.row.inseam, report: rep };
}

// ---------------------------------------------------------------- routing
let loops = {};
function stopLoops() { for (const k in loops) cancelAnimationFrame(loops[k]); loops = {}; m3?.stop(); lab3?.stop(); }
function show(view, arg) {
  stopLoops();
  if (view !== 'scan' && view !== 'mirror') stopCamera();
  else if (view === 'scan' && S.mirrorMode === 'live') stopCamera();
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'view-' + view));
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view || (view === 'product' && b.dataset.view === 'catalog')));
  scanCam.active = false;
  if (view === 'home') startHero();
  if (view === 'catalog') renderCatalog();
  if (view === 'product') renderProduct(arg);
  if (view === 'scan') enterScan();
  if (view === 'mirror') enterMirror();
  if (view === 'import') { renderWardrobe(); if (lab.res) lab3?.start(); }
  window.scrollTo(0, 0);
}
function route() { const [v, a] = (location.hash.slice(1) || 'home').split('/'); show(['home', 'catalog', 'product', 'scan', 'mirror', 'import'].includes(v) ? v : 'home', a && decodeURIComponent(a)); }
const go = (v, a) => { const h = '#' + v + (a ? '/' + encodeURIComponent(a) : ''); if (location.hash === h) route(); else location.hash = h; };
document.addEventListener('click', e => { const b = e.target.closest('[data-view]'); if (b) { e.preventDefault(); go(b.dataset.view); } });
window.addEventListener('hashchange', route);

function renderProfileChip() {
  const p = S.profile;
  $('#profileChip').innerHTML = p.source === 'estimate' ? 'Not measured' : `${Math.round(p.height)} cm · C${Math.round(p.chest)} · W${Math.round(p.waist)}`;
}

// ---------------------------------------------------------------- thumbnails
const thumbCache = new Map();
function drawProductOn(canvas, p, colorIdx = 0, pr = DEFAULT_PROFILE, size) {
  const W = canvas.width, H = canvas.height, ctx = canvas.getContext('2d');
  const cat = CAT_OF[p.type], long = p.type === 'dress' || p.type === 'kurta';
  const lm = avatarLandmarks(pr, W, H, cat === 'bottom' ? { zoom: 1.45, focus: .63 } : long ? { zoom: 1.25, focus: .47 } : { zoom: 1.85, focus: .36 });
  const F = makeFrame(lm, W, H, pr);
  ctx.clearRect(0, 0, W, H);
  drawOutfit(ctx, F, [{ cat, spec: specFor(p, colorIdx, size, pr) }], { avatar: true });
}
function thumbUrl(p, colorIdx = 0) {
  const k = p.id + ':' + colorIdx;
  if (!thumbCache.has(k)) { const c = document.createElement('canvas'); c.width = 300; c.height = 370; drawProductOn(c, p, colorIdx); thumbCache.set(k, c.toDataURL('image/webp', .85)); }
  return thumbCache.get(k);
}
// Thumbnails are drawn a few at a time while the browser is idle, so opening the catalogue never freezes.
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const thumbQueue = [];
const idle = cb => (window.requestIdleCallback ? requestIdleCallback(cb, { timeout: 300 }) : setTimeout(() => cb({ timeRemaining: () => 8 }), 16));
function pumpThumbs(dl) {
  while (thumbQueue.length && dl.timeRemaining() > 4) {
    const p = thumbQueue.shift(), url = thumbUrl(p), k = p.id + ':0';
    document.querySelectorAll(`img[data-thumb="${k}"]`).forEach(im => { im.src = url; });
  }
  if (thumbQueue.length) idle(pumpThumbs);
}
function lazyThumb(p) {
  const k = p.id + ':0';
  if (thumbCache.has(k)) return thumbCache.get(k);
  if (!thumbQueue.includes(p)) { thumbQueue.push(p); if (thumbQueue.length === 1) idle(pumpThumbs); }
  return BLANK;
}

// ---------------------------------------------------------------- HOME hero
function heroLooks() {
  return [
    [['kt-flux', 0], ['od-apollo', 0]], [['nv-vela', 0]], [['vs-hyperloop', 1], ['vs-cargo', 0]], [['sl-noor', 0], ['ll-drift', 0]],
    [['nv-monolith', 0], ['od-gravity', 1]], [['sl-rangoli', 0]], [['od-ranger', 0], ['kt-stride', 0]], [['ll-coast', 1], ['ll-meadow', 0]],
  ].map(look => look.map(([id, c]) => { const p = productById(id); return { cat: CAT_OF[p.type], spec: specFor(p, c), p }; }));
}
let heroIO = null;
function startHero() {
  const cv = $('#heroCanvas'), ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
  const looks = heroLooks(); let i = 0, t0 = performance.now();
  const tag = $('#heroTag'), n = looks.length, pad = v => String(v).padStart(2, '0');
  const setTag = idx => { const look = looks[idx]; tag.innerHTML = `<span class="count">${pad(idx + 1)} <small>/ ${pad(n)}</small></span><span>${look.map(x => `${esc(brandName(x.p.brand))} — ${esc(x.p.name)}`).join('<br>')}</span><b>${look.map(x => x.spec.report.size).join(' / ')}</b>`; };
  setTag(0);
  let visible = true, lastKey = '', lastDraw = 0;
  heroIO?.disconnect(); heroIO = new IntersectionObserver(([e]) => { visible = e.isIntersecting; }); heroIO.observe(cv);
  const pr = () => (S.profile.source === 'estimate' ? DEFAULT_PROFILE : S.profile);
  const floor = () => { const g = ctx.createRadialGradient(W / 2, H * .965, 2, W / 2, H * .965, W * .32); g.addColorStop(0, 'rgba(0,0,0,.55)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.save(); ctx.translate(W / 2, H * .965); ctx.scale(1, .14); ctx.translate(-W / 2, -H * .965); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(W / 2, H * .965, W * .32, 0, 7); ctx.fill(); ctx.restore(); };
  // a slow campaign slideshow: each look holds, then cross-dissolves into the next
  const frame = now => {
    loops.hero = requestAnimationFrame(frame);
    if (!visible) return;
    const t = (now - t0) / 1000, cycle = 4.6, k = t % cycle, idx = Math.floor(t / cycle) % n;
    if (idx !== i) { i = idx; setTag(i); }
    const fade = Math.min(1, k / 1.4), key = fade < 1 ? 'fade' : `hold${i}`;
    if (key === lastKey) return;
    if (key === 'fade' && now - lastDraw < 33) return;
    lastKey = key; lastDraw = now;
    const P = pr(), F = makeFrame(avatarLandmarks(P, W, H, { zoom: 1.02, focus: .5 }), W, H, P);
    ctx.clearRect(0, 0, W, H); floor();
    const e = fade * fade * (3 - 2 * fade);
    if (fade < 1) { ctx.globalAlpha = 1 - e; drawOutfit(ctx, F, looks[(i - 1 + n) % n], { avatar: true }); }
    ctx.globalAlpha = fade < 1 ? e : 1; drawOutfit(ctx, F, looks[i], { avatar: true }); ctx.globalAlpha = 1;
  };
  loops.hero = requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- CATALOG
function renderChips() {
  const bc = $('#brandChips'); bc.innerHTML = '';
  [{ id: null, name: 'All brands' }, ...BRANDS].forEach(b => { const el = document.createElement('button'); el.className = 'chip' + (S.filters.brand === b.id ? ' on' : ''); el.textContent = b.name; el.onclick = () => { S.filters.brand = b.id; renderCatalog(); }; bc.appendChild(el); });
  const cc = $('#catChips'); cc.innerHTML = '';
  [{ id: null, name: 'Everything' }, ...CATEGORIES].forEach(c => { const el = document.createElement('button'); el.className = 'chip' + (S.filters.cat === c.id ? ' on' : ''); el.textContent = c.name; el.onclick = () => { S.filters.cat = c.id; renderCatalog(); }; cc.appendChild(el); });
}
function productCard(p, small = false) {
  const rec = recommend(p, S.profile);
  const off = Math.round((1 - p.price / p.mrp) * 100);
  const el = document.createElement('article'); el.className = 'card';
  el.innerHTML = `<div class="thumb"><img alt="${esc(p.name)}" data-thumb="${p.id}:0" src="${lazyThumb(p)}">${small ? '' : `<span class="badge">-${off}%</span><span class="badge r">${rec.size} · ${rec.match}%</span>`}</div>
    <div class="card-body"><div class="brand">${esc(brandName(p.brand))}</div><div class="name">${esc(p.name)}</div>${small ? '' : `<div class="price">${inr(p.price)}<s>${inr(p.mrp)}</s></div>
    <div class="swatches">${p.colors.map(c => `<span class="sw" style="background:${c.hex}" title="${esc(c.name)}"></span>`).join('')}</div>
    <div class="fitchip">${S.profile.source === 'estimate' ? 'Size' : 'Your size'} <b>${rec.size}</b> · ${rec.match}% match</div>`}</div>`;
  return el;
}
function renderCatalog() {
  renderChips();
  const q = S.filters.q.toLowerCase();
  const list = PRODUCTS.filter(p => (!S.filters.brand || p.brand === S.filters.brand)
    && (!S.filters.cat || CATEGORIES.find(c => c.id === S.filters.cat).types.includes(p.type))
    && (!q || [p.name, brandName(p.brand), p.type, p.fabric, p.composition, p.fit, ...p.colors.map(c => c.name)].join(' ').toLowerCase().includes(q)));
  const g = $('#productGrid'); g.innerHTML = '';
  if (!list.length) g.innerHTML = '<p class="hint">Nothing matches. Try another search, or import it from a link.</p>';
  list.forEach(p => { const el = productCard(p); el.onclick = () => go('product', p.id); g.appendChild(el); });
}
$('#search').addEventListener('input', e => { S.filters.q = e.target.value; renderCatalog(); });

// ---------------------------------------------------------------- PRODUCT
const PD = { color: 0, size: null, tab: 'overview', fitmap: true };
function renderProduct(id) {
  const p = productById(id); if (!p) return go('catalog');
  if (PD.id !== id) { PD.id = id; PD.color = 0; PD.size = recommend(p, S.profile).size; PD.tab = 'overview'; }
  const rec = recommend(p, S.profile), rep = fitReport(p, PD.size, S.profile), col = p.colors[PD.color];
  const chart = sizeChart(p), cat = CAT_OF[p.type];
  const cols = Object.keys(chart[0]).filter(k => !['size', 'target'].includes(k));
  const off = Math.round((1 - p.price / p.mrp) * 100);
  $('#productDetail').innerHTML = `
  <button class="back-link back" data-view="catalog">← Collection</button>
  <div class="pd">
    <div class="pd-stage"><canvas id="pdCanvas" width="640" height="820"></canvas>
      <div class="bar"><span class="badge r" style="position:static">${S.profile.source === 'estimate' ? 'Average body' : 'Your measurements'}</span>
      <label class="toggle on-stage"><input type="checkbox" id="pdFit" ${PD.fitmap ? 'checked' : ''}><span></span>Fit map</label></div></div>
    <div>
      <div class="brand">${esc(brandName(p.brand))}</div>
      <h1>${esc(p.name)}</h1>
      <div class="rating">${'★'.repeat(Math.round(p.rating))}${'☆'.repeat(5 - Math.round(p.rating))} ${p.rating} <span>· ${p.reviews.toLocaleString('en-IN')} reviews</span></div>
      <div class="price">${inr(p.price)}<s>${inr(p.mrp)}</s><em>${off}% off</em></div>
      <div class="opt-label"><span>Colour · ${esc(col.name)}</span></div>
      <div class="colors">${p.colors.map((c, i) => `<button class="color ${i === PD.color ? 'on' : ''}" data-c="${i}"><i style="background:${c.hex}"></i>${esc(c.name)}</button>`).join('')}</div>
      <div class="opt-label"><span>Size</span><span>${cat === 'bottom' && p.type !== 'skirt' ? 'Waist (inches)' : 'International'}</span></div>
      <div class="sizes">${sizesFor(p).map(s => { const r = fitReport(p, s, S.profile); const worst = r.zones.reduce((w, z) => (['tight', 'short', 'long'].includes(z.verdict) ? z.verdict : w === 'ideal' ? z.verdict : w), 'ideal'); return `<button class="size ${s === PD.size ? 'on' : ''} ${s === rec.size ? 'rec' : ''}" data-s="${s}"><b>${s}</b><small><span class="vd v-${worst}"></span>${r.match}%</small></button>`; }).join('')}</div>
      <div class="match"><b>${rep.match}%</b><p>${PD.size === rec.size ? `Size <strong>${rep.size}</strong> is your best match.` : `Size <strong>${rep.size}</strong>: ${rep.zones.filter(z => z.verdict !== 'ideal').map(z => `${z.label.toLowerCase()} ${verdictText(z.verdict).toLowerCase()}`).join(', ') || 'good fit'}. Best match is <strong>${rec.size}</strong> (${rec.match}%).`} ${S.profile.source === 'estimate' ? '<br><small>Based on an average body. <a href="#scan" style="color:var(--cyan)">Scan yourself</a> for your real fit.</small>' : ''}</p></div>
      <div class="btn-row"><button class="btn primary" id="pdTry">Try it on</button><button class="btn" id="pdTry3d">View in 3D</button><button class="btn ghost" id="pdTryLive">Try on live</button></div>
      <div class="tabs2">${['overview', 'fit', 'fabric', 'impact'].map(t => `<button data-t="${t}" class="${PD.tab === t ? 'on' : ''}">${{ overview: 'Overview', fit: 'Size & fit', fabric: 'Fabric & care', impact: 'Impact' }[t]}</button>`).join('')}</div>
      <div class="tabpane" id="pdPane"></div>
    </div>
  </div>`;
  const pane = $('#pdPane');
  const fitRows = rep.zones.map(z => `<tr><td>${z.label}</td><td>${z.body}</td><td>${z.garment}</td><td>${z.length ? (z.diff > 0 ? '+' : '') + Math.round(z.diff) + 'cm' : (z.ease > 0 ? '+' : '') + Math.round(z.ease * 100) + '%'}</td><td><span class="vd v-${z.verdict}"></span>${verdictText(z.verdict)}</td></tr>`).join('');
  pane.innerHTML = {
    overview: `<p>${esc(p.desc)}</p><ul>${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul><div class="kv"><span>Fit</span><b>${p.fit[0].toUpperCase() + p.fit.slice(1)}</b><span>Category</span><b>${p.type}</b><span>Brand</span><b>${esc(brandName(p.brand))}</b></div>`,
    fit: `<p>Garment measurements in cm, compared with your body. Your selected size is highlighted.</p>
      <table><tr><th>Size</th>${cols.map(c => `<th>${c}</th>`).join('')}</tr>${chart.map(r => `<tr class="${r.size === PD.size ? 'hl' : ''}"><td>${r.size}</td>${cols.map(c => `<td>${r[c]}</td>`).join('')}</tr>`).join('')}</table>
      <h3>Size ${rep.size} on you</h3><table><tr><th>Zone</th><th>Body</th><th>Garment</th><th>Ease</th><th>Feel</th></tr>${fitRows}</table>`,
    fabric: `<div class="fabric"><canvas id="pdSwatch" width="240" height="240"></canvas><div><b>${esc(p.fabric)}</b><br><span class="hint">${esc(p.composition)}</span>
      <div class="opt-label"><span>Weight</span><span>${p.gsm} GSM</span></div><div class="meter"><i style="width:${Math.min(100, p.gsm / 4.5)}%"></i></div>
      <div class="opt-label" style="margin-top:4px"><span>Stretch</span><span>${p.stretch}%</span></div><div class="meter"><i style="width:${Math.min(100, p.stretch * 3)}%"></i></div></div></div>
      <h3>Care</h3><ul>${p.care.map(c => `<li>${esc(c)}</li>`).join('')}</ul>`,
    impact: `<div class="opt-label"><span>Sustainability score</span><span>${p.sustain}/100</span></div><div class="meter"><i style="width:${p.sustain}%"></i></div>
      <p>Trying on virtually before you buy is the single biggest way to cut returns: fewer wrong sizes means less shipping and less waste.</p>`,
  }[PD.tab];
  if (PD.tab === 'fabric') { const sw = swatchCanvas({ color: col.hex, accent: col.accent || shade(col.hex, -.35), pattern: p.pattern }, 240); $('#pdSwatch').getContext('2d').drawImage(sw, 0, 0); }
  // stage
  const cv = $('#pdCanvas'), ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
  const pr = S.profile, long = p.type === 'dress' || p.type === 'kurta';
  const it = { cat, spec: specFor(p, PD.color, PD.size, pr) };
  const lm = avatarLandmarks(pr, W, H, cat === 'bottom' ? { zoom: 1.2, focus: .6 } : long ? { zoom: 1.08, focus: .5 } : { zoom: 1.45, focus: .38 });
  const F = makeFrame(lm, W, H, pr);
  drawStudio(ctx, W, H);
  const drawn = drawOutfit(ctx, F, [it], { avatar: true, reports: PD.fitmap ? { [cat]: it.spec.report } : null });
  drawFitMap(ctx, F, drawn);
  // events
  document.querySelectorAll('#productDetail .color').forEach(b => b.onclick = () => { PD.color = +b.dataset.c; renderProduct(id); });
  document.querySelectorAll('#productDetail .size').forEach(b => b.onclick = () => { PD.size = b.dataset.s; renderProduct(id); });
  document.querySelectorAll('#productDetail .tabs2 button').forEach(b => b.onclick = () => { PD.tab = b.dataset.t; renderProduct(id); });
  $('#pdFit').onchange = e => { PD.fitmap = e.target.checked; renderProduct(id); };
  const tryOn = mode => { putOn({ type: 'cat', id: p.id, color: PD.color, size: PD.size }); S.mirrorMode = mode; go('mirror'); };
  $('#pdTry').onclick = () => tryOn('avatar');
  $('#pdTryLive').onclick = () => tryOn('live');
  $('#pdTry3d').onclick = () => tryOn('3d');
}

// ---------------------------------------------------------------- outfit model
function slotCat(slot) {
  if (!slot) return null;
  if (slot.type === 'cat') { const p = productById(slot.id); return p ? CAT_OF[p.type] : null; }
  const w = S.wardrobe.find(x => x.id === slot.id); return w ? catOfKind(w.kind) : null;
}
function putOn(slot) {
  const cat = slotCat(slot);
  if (cat === 'bottom') { S.outfit.bottom = slot; if (slotCat(S.outfit.top) === 'dress') S.outfit.top = null; }
  else { S.outfit.top = slot; if (cat === 'dress') S.outfit.bottom = null; }
  saveOutfit();
}
function outfitItems(pr = S.profile) {
  const items = [], reports = {};
  for (const key of ['bottom', 'top']) {
    const slot = S.outfit[key]; if (!slot) continue;
    if (slot.type === 'cat') {
      const p = productById(slot.id); if (!p) continue;
      const spec = specFor(p, slot.color || 0, slot.size, pr);
      slot.size = spec.report.size;
      items.push({ cat: spec.cat, spec, slot }); reports[spec.cat] = spec.report;
    } else {
      const w = S.wardrobe.find(x => x.id === slot.id), G = S.runtime[slot.id];
      if (!w || !G) continue;
      G.scale = slot.scale || 1;
      items.push({ cat: catOfKind(w.kind), imported: G, slot, w });
    }
  }
  return { items, reports };
}

// ---------------------------------------------------------------- SCAN
const scanCam = { active: false, pl: null, samples: [], good: 0, phase: 'idle', lm: null };
let draft = { ...S.profile };
function fillScanForm() {
  $('#inHeight').value = Math.round(draft.height);
  $('#inBuild').innerHTML = Object.entries(BUILDS).map(([k, b]) => `<option value="${k}" ${k === draft.build ? 'selected' : ''}>${b.label}</option>`).join('');
  $('#measureForm').innerHTML = MEASURES.map(m => `<label class="field">${m.label}<input type="number" step="0.5" data-k="${m.k}" value="${draft[m.k]}"></label>`).join('');
  $('#profileSource').textContent = { estimate: '· estimated from height', scan: '· from body scan', photo: '· from photo scan', manual: '· edited by you' }[draft.source] || '';
  document.querySelectorAll('#measureForm input').forEach(inp => inp.oninput = () => { draft[inp.dataset.k] = +inp.value || draft[inp.dataset.k]; draft.source = 'manual'; $('#profileSource').textContent = '· edited by you'; });
  renderSizeSummary(draft);
}
function renderInsights(res) {
  if (!res) { $('#scanInsights').innerHTML = ''; return; }
  const tilt = Math.abs(res.shoulderTilt) < .8 ? 'level' : `${Math.abs(res.shoulderTilt).toFixed(1)}° ${res.shoulderTilt > 0 ? 'left' : 'right'} low`;
  $('#scanInsights').innerHTML = `<span>Scan quality <b>${res.quality}%</b></span><span>Frames <b>${res.frames}</b></span><span>Body shape <b>${bodyShape(res)}</b></span><span>Shoulders <b>${tilt}</b></span><span>Leg ratio <b>${res.legRatio ?? '–'}%</b></span>${draft.shape ? `<span>Shape <b>${draft.shape.hasSide ? 'front + side' : 'front only'}</b></span>` : ''}`;
}
function renderSizeSummary(pr) {
  const picks = [['Tops', 'kt-flux'], ['Jeans', 'od-gravity'], ['Dresses', 'nv-vela']];
  $('#sizeSummary').innerHTML = picks.map(([l, id]) => { const r = recommend(productById(id), pr); return `<div><b>${r.size}</b><span>${l} · ${r.match}%</span></div>`; }).join('');
}
function onCalibChange() {
  const h = clampN(+$('#inHeight').value || 172, 120, 220), b = $('#inBuild').value;
  if (draft.source === 'estimate' || !draft.source) draft = { ...priorProfile(h, b), source: 'estimate' };
  else { const k = h / draft.height; for (const m of MEASURES) draft[m.k] = Math.round(draft[m.k] * k * 10) / 10; draft.height = h; draft.build = b; }
  fillScanForm();
}
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
$('#inHeight').addEventListener('change', onCalibChange);
$('#inBuild').addEventListener('change', onCalibChange);
$('#btnSaveProfile').onclick = () => {
  S.profile = { ...draft }; setPref('profile', S.profile); thumbCache.clear(); renderProfileChip();
  toast('Saved. Every size in the collection now checks against your measurements.');
  renderSizeSummary(S.profile);
};
function setRing(pct, label) { const c = 2 * Math.PI * 52; $('#scanRing').style.strokeDashoffset = c * (1 - pct); $('#scanPct').textContent = label ?? Math.round(pct * 100) + '%'; }
const scanMsg = m => { $('#scanMsg').textContent = m; };

function enterScan() {
  draft = { ...S.profile }; fillScanForm(); renderInsights(S.profile.quality ? S.profile : null);
  const cv = $('#scanCanvas'), ctx = cv.getContext('2d');
  if (!cameraOn()) { cv.width = 720; cv.height = 960; scanMsg('Camera is off. Start a scan, or type your measurements.'); setRing(0, '--'); }
  const t0 = performance.now(); let idleDrawn = '', lastVT = -1;
  const frame = now => {
    loops.scan = requestAnimationFrame(frame);
    const t = (now - t0) / 1000;
    if (scanCam.active && cameraOn()) {
      const v = scanCam.video; if (!v || v.currentTime === lastVT) return; // process each camera frame once
      lastVT = v.currentTime; idleDrawn = ''; scanFrame(ctx, cv, t);
    } else {
      const key = JSON.stringify(draft) + cv.width; if (key === idleDrawn) return; idleDrawn = key;
      const W = cv.width, H = cv.height, F = makeFrame(avatarLandmarks(draft, W, H), W, H, draft);
      drawStudio(ctx, W, H); drawOutfit(ctx, F, [], { avatar: true }); drawHUD(ctx, F, draft);
    }
  };
  loops.scan = requestAnimationFrame(frame);
}

function scanFrame(ctx, cv, t) {
  const v = scanCam.video;
  if (cv.width !== v.videoWidth) { cv.width = v.videoWidth; cv.height = v.videoHeight; }
  const W = cv.width, H = cv.height;
  ctx.save(); ctx.translate(W, 0); ctx.scale(-1, 1); ctx.drawImage(v, 0, 0, W, H); ctx.restore();
  ctx.fillStyle = 'rgba(5,8,20,.25)'; ctx.fillRect(0, 0, W, H);
  if (!scanCam.pl) return;
  const wantMask = (scanCam.phase === 'capture' && scanCam.samples.length >= 58) || scanCam.phase === 'side';
  const det = detectVideo(scanCam.pl, v, wantMask);
  if (!det) { scanCam.good = 0; scanMsg('Step into the frame. Your whole body should be visible.'); return; }
  const lm = scanCam.lm = smoothLm(scanCam.lm, mirrorLm(det.lm), .6);
  const F = makeFrame(lm, W, H, null);
  const need = [0, 11, 12, 23, 24, 25, 26, 27, 28];
  const vis = need.every(i => (lm[i].visibility ?? 1) > .55 && lm[i].y > .01 && lm[i].y < .99 && lm[i].x > .02 && lm[i].x < .98);
  const span = Math.abs((lm[27].y + lm[28].y) / 2 - lm[0].y);
  const armsOut = Math.abs(lm[15].x - lm[23].x) > Math.abs(lm[11].x - lm[12].x) * .25 && Math.abs(lm[16].x - lm[24].x) > Math.abs(lm[11].x - lm[12].x) * .25;
  let msg = '', ok = false;
  if (!vis) msg = (lm[27].visibility ?? 1) < .55 || lm[27].y > .98 ? 'Step back until your feet are visible.' : 'Centre yourself so your whole body is in frame.';
  else if (span < .5) msg = 'Come a little closer to the camera.';
  else if (!armsOut) msg = 'Lift your arms slightly away from your body (A-pose).';
  else ok = true;
  drawHUD(ctx, F, null, { color: ok ? 'rgba(134,181,150,.95)' : 'rgba(201,168,106,.9)' });
  if (scanCam.phase === 'align') {
    scanCam.good = ok ? scanCam.good + 1 : 0;
    setRing(Math.min(1, scanCam.good / 25), ok ? 'HOLD' : '--');
    scanMsg(ok ? 'Perfect. Hold still…' : msg);
    if (scanCam.good >= 25) { scanCam.phase = 'capture'; scanCam.samples = []; }
  } else if (scanCam.phase === 'capture') {
    drawScanBeam(ctx, W, H, t * 2.2);
    if (ok && det.world) scanCam.samples.push({ world: det.world, lm });
    if (ok && det.mask) scanViews.front = { mask: mirrorMask(det.mask), lm, W, H };
    const pct = scanCam.samples.length / 60; setRing(pct); scanMsg(ok ? 'Scanning… hold the pose' : msg);
    if (scanCam.samples.length >= 60) { finishScan(scanCam.samples, 'scan'); scanCam.phase = 'side'; scanCam.good = 0; }
  } else if (scanCam.phase === 'side') {
    // second pass: turn 90° so the silhouette shows your depth (belly, chest, seat)
    const torso = Math.abs((lm[23].y + lm[24].y) / 2 - (lm[11].y + lm[12].y) / 2) || .3;
    const sideOn = vis && Math.abs(lm[11].x - lm[12].x) < torso * .3;
    scanCam.good = sideOn ? scanCam.good + 1 : 0;
    setRing(Math.min(1, scanCam.good / 20), sideOn ? 'HOLD' : 'TURN');
    scanMsg(sideOn ? 'Side view. Hold still…' : 'Now turn 90° to your side, arms relaxed, and hold. (Stop the camera to skip.)');
    if (scanCam.good >= 20 && det.mask) {
      scanViews.side = { mask: mirrorMask(det.mask), lm, W, H };
      applyShape(); scanCam.phase = 'done'; setRing(1, '✓');
      scanMsg('Front and side captured. Your exact shape is in. Save to keep it.');
    }
  }
}
// ---- Step 4: body shape from silhouettes
const scanViews = { front: null, side: null };
function mirrorMask(m) { const out = new Float32Array(m.data.length); for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) out[y * m.w + x] = m.data[y * m.w + (m.w - 1 - x)]; return { data: out, w: m.w, h: m.h }; }
function applyShape() {
  if (!scanViews.front) return;
  const h = +$('#inHeight').value || draft.height;
  const sh = shapeFromSilhouettes(scanViews.front, scanViews.side, h);
  if (!sh) { toast('Could not read your outline from that. Try a photo against a plain background.'); return; }
  draft.shape = { samples: sh.samples, hasSide: sh.hasSide };
  // measured circumferences replace the estimates (fully with a side view; blended without one)
  const k = sh.hasSide ? 1 : .5;
  for (const z of ['chest', 'waist', 'hip']) if (sh[z]) draft[z] = Math.round((draft[z] * (1 - k) + sh[z] * k) * 10) / 10;
  draft.thigh = Math.round(draft.hip * .58 * 10) / 10;
  fillScanForm(); renderInsights({ ...draft, quality: draft.quality || 80, frames: draft.frames || 1 });
  $('#scanSidePick').classList.remove('hidden');
  toast(sh.hasSide ? 'Body shape measured from front and side.' : 'Front outline measured. Add a side photo for your exact depth.');
}
function finishScan(samples, source) {
  const res = computeFromScan(samples, +$('#inHeight').value || draft.height, $('#inBuild').value);
  if (!res) { toast('Could not measure from that. Make sure your whole body, head to feet, is visible.'); scanCam.phase = 'align'; return; }
  draft = { ...draft, ...res, source };
  fillScanForm(); renderInsights(res);
  scanCam.phase = 'done'; setRing(1, '✓');
  scanMsg(`Scan complete · quality ${res.quality}%. Check the numbers, then save your fit profile.`);
  toast('Scan complete. Check the numbers, then save.');
}
$('#btnScanCam').onclick = async () => {
  try {
    scanMsg('Starting camera…'); setRing(0, '…');
    const v = await startCamera();
    scanCam.video = v; scanCam.active = true; scanCam.phase = 'align'; scanCam.good = 0; scanCam.lm = null;
    $('#btnScanStop').classList.remove('hidden');
    scanMsg('Loading on-device body tracking…');
    scanCam.pl = await poseLandmarker('VIDEO', false, true);
  } catch (e) { console.error(e); scanCam.active = false; scanMsg('Camera unavailable: ' + (e.message || e.name) + '. You can scan from a photo or type your numbers.'); }
};
$('#btnScanStop').onclick = () => { stopCamera(); scanCam.active = false; $('#btnScanStop').classList.add('hidden'); const cv = $('#scanCanvas'); cv.width = 720; cv.height = 960; scanMsg('Camera stopped.'); };
$('#scanSideFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    scanMsg('Reading your side photo…');
    const img = await loadImage(await fileToDataUrl(f));
    const det = await detectImage(img, { mask: true });
    if (!det || !det.mask) throw new Error('No person found in that photo.');
    scanViews.side = { mask: det.mask, lm: det.lm, W: img.naturalWidth, H: img.naturalHeight };
    applyShape(); scanMsg('Front and side captured. Your exact shape is in. Save to keep it.');
  } catch (err) { scanMsg(err.message); toast(err.message); }
};
$('#scanFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    scanMsg('Reading your photo with on-device pose AI…'); setRing(.3, '…');
    const img = await loadImage(await fileToDataUrl(f));
    const det = await detectImage(img, { mask: true });
    if (!det || !det.world) throw new Error('No full body found in that photo.');
    const need = [0, 11, 12, 23, 24, 27, 28];
    if (!need.every(i => (det.lm[i].visibility ?? 1) > .4)) throw new Error('Your whole body (head to feet) needs to be visible in the photo.');
    finishScan([{ world: det.world, lm: det.lm }], 'photo');
    if (det.mask) { scanViews.front = { mask: det.mask, lm: det.lm, W: img.naturalWidth, H: img.naturalHeight }; scanViews.side = null; applyShape(); }
  } catch (err) { setRing(0, '--'); scanMsg(err.message); toast(err.message); }
};

// ---------------------------------------------------------------- MIRROR
const mirror = { photo: null, photoLm: null, lm: null, pl: null, video: null, dirty: true, lastVT: -1 };
const markDirty = () => { mirror.dirty = true; };
let m3 = null, lab3 = null, lab3El = null;
async function ensureMirror3D() {
  if (!m3) {
    const { Studio3D } = await import('./studio3d.js');
    m3 = new Studio3D($('#mirror3d')); m3.setAutoRotate(false);
    const tg = (id, fn) => { const b = $(id); b.onclick = () => { b.classList.toggle('on'); fn(b.classList.contains('on')); }; };
    tg('#m3Rotate', v => m3.setAutoRotate(v)); tg('#m3Body', v => m3.setShowBody(v));
    $('#m3Reset').onclick = () => m3.resetView();
  }
  return m3;
}
function sync3D() {
  if (S.mirrorMode !== '3d' || !m3) return;
  m3.setProfile(S.profile);
  const { items, reports } = outfitItems();
  m3.setOutfit(items, reports, { heatmap: S.fitmap, hud: S.hud });
}
// ---- live 3D try-on engine (camera + photo). Falls back to the 2D mirror if WebGL is unavailable.
let ar = null, arFailed = false, arMod = null;
function downscale(img, max) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c;
}
// Release the camera when the app goes to the background (saves battery on phones) and resume on return.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (cameraOn()) { mirror.resume = S.mirrorMode === 'live' && $('#view-mirror').classList.contains('on'); stopCamera(); scanCam.active = false; } }
  else if (mirror.resume) { mirror.resume = false; startLive(); }
});
async function ensureAR() {
  if (ar || arFailed) return ar;
  try { arMod = await import('./ar.js'); ar = new arMod.LiveFit($('#mirrorAR')); }
  catch (e) { console.error('Live 3D unavailable, using 2D mirror', e); arFailed = true; }
  return ar;
}
const arMode = () => !arFailed && (S.mirrorMode === 'live' || S.mirrorMode === 'photo');
function syncAR() {
  if (!ar || !arMode()) return;
  ar.setProfile(S.profile);
  const { items, reports } = outfitItems();
  ar.setOutfit(items, reports, { heatmap: S.fitmap });
  ar.setHud?.(S.hud);
  if (S.mirrorMode === 'photo' && mirror.photoDet) { ar.update(mirror.photoDet, 0); arStatus(null); }
}
function arStatus(info) {
  const el = $('#arStatus'); if (!el) return;
  if (!info) { el.textContent = ''; el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const turn = Math.round(Math.abs(info.yaw));
  el.innerHTML = `<i></i>Tracking · ${info.facing === 'front' ? 'facing you' : info.facing === 'back' ? 'back view' : `turned ${turn}°`} · auto-fit ${info.scale.toFixed(2)}×`;
}
function setMode(m) {
  S.mirrorMode = m;
  document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  $('#photoPick').classList.toggle('hidden', m !== 'photo');
  const useAR = (m === 'live' || m === 'photo') && !arFailed;
  $('#mirrorCanvas').classList.toggle('hidden', m === '3d' || useAR);
  $('#mirrorAR').classList.toggle('hidden', !useAR);
  $('#mirror3d').classList.toggle('hidden', m !== '3d');
  arStatus(null);
  markDirty();
  if (m !== 'live') stopCamera();
  $('#mirrorMsg').textContent = '';
  if (m === '3d') {
    $('#mirrorMsg').textContent = 'Building your 3D fitting room…';
    ensureMirror3D().then(st => { if (S.mirrorMode !== '3d') return; st.start(); sync3D(); $('#mirrorMsg').textContent = ''; })
      .catch(e => { console.error(e); $('#mirrorMsg').textContent = '3D needs WebGL and an internet connection for the 3D engine: ' + e.message; });
  } else m3?.stop();
  if (m === 'live') startLive();
  if (m === 'photo') {
    if (!mirror.photo) $('#mirrorMsg').textContent = 'Upload a full-body photo of yourself, standing and facing the camera.';
    else if (mirror.photoDet) ensureAR().then(a => { if (!a || S.mirrorMode !== 'photo') return; a.setSource(mirror.photo, mirror.photo.width, mirror.photo.height); a.setMirrored(false); syncAR(); });
  }
}
document.querySelectorAll('#modeSeg button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
async function startLive() {
  try {
    $('#mirrorMsg').textContent = 'Starting camera…';
    mirror.video = await startCamera(); mirror.lm = null;
    $('#mirrorMsg').textContent = 'Loading on-device body tracking…';
    const a = await ensureAR();
    // live 3D uses the silhouette mask for auto-fit; phones get the lighter model
    mirror.pl = await poseLandmarker('VIDEO', a ? arMod.IS_MOBILE : true, !!a);
    if (a && S.mirrorMode === 'live') { a.setSource(mirror.video, mirror.video.videoWidth, mirror.video.videoHeight); a.setMirrored(true); syncAR(); }
    mirror.frameNo = 0;
    $('#mirrorMsg').textContent = '';
  } catch (e) { console.error(e); $('#mirrorMsg').textContent = 'Camera unavailable: ' + (e.message || e.name) + '. Try the Twin or Photo mode instead.'; }
}
$('#mirrorFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    $('#mirrorMsg').textContent = 'Finding your pose…';
    // phone photos can be 12+ megapixels: 1600px is plenty and saves a lot of memory
    const img = downscale(await loadImage(await fileToDataUrl(f)), 1600);
    const a = await ensureAR();
    const det = await detectImage(img, { mask: !!a });
    if (!det || ![11, 12, 23, 24].every(i => (det.lm[i].visibility ?? 1) > .45)) throw new Error('Could not find a person in that photo. Use a photo where your shoulders and hips are visible.');
    mirror.photo = img; mirror.photoLm = det.lm; mirror.photoDet = det; $('#mirrorMsg').textContent = ''; markDirty();
    if (a && S.mirrorMode === 'photo') { a.setSource(img, img.width, img.height); a.setMirrored(false); syncAR(); }
  } catch (err) { $('#mirrorMsg').textContent = err.message; }
};
$('#tgFit').onchange = e => { S.fitmap = e.target.checked; setPref('fitmap', S.fitmap); sync3D(); syncAR(); markDirty(); };
$('#tgHud').onchange = e => { S.hud = e.target.checked; setPref('hud', S.hud); sync3D(); syncAR(); markDirty(); };
$('#btnClear').onclick = () => { S.outfit = { top: null, bottom: null }; saveOutfit(); renderSlots(); };
$('#btnSnap').onclick = () => {
  const url = S.mirrorMode === '3d' && m3 ? m3.snapshot() : arMode() && ar ? ar.snapshot(S.mirrorMode === 'live') : $('#mirrorCanvas').toDataURL('image/jpeg', .9);
  S.looks.unshift(url);
  $('#looks').innerHTML = S.looks.map((u, i) => `<a href="${u}" download="dreamroom-look-${S.looks.length - i}.jpg" title="Download"><img src="${u}" alt="Captured look"></a>`).join('');
  toast('Look saved below. Tap it to download.');
};

// ---------------------------------------------------------------- Step 1: photoreal render (GPU)
const GARMENT_KIND = { top: 'upper_body', bottom: 'lower_body', dress: 'dresses' };
/** A clean garment-only image for catalogue items (they are procedural, not photos). */
function catalogGarmentImage(spec) {
  const W = 768, H = 1024, c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  const cat = spec.cat, long = spec.type === 'dress' || spec.type === 'kurta';
  const lm = avatarLandmarks(DEFAULT_PROFILE, W, H, cat === 'bottom' ? { zoom: 1.35, focus: .7 } : long ? { zoom: 1.15, focus: .5 } : { zoom: 1.75, focus: .37 });
  drawOutfit(x, makeFrame(lm, W, H, DEFAULT_PROFILE), [{ cat, spec }], { avatar: false });
  return c.toDataURL('image/png');
}
function personImage() {
  if (S.mirrorMode === 'photo' && mirror.photo) return toDataUrl(mirror.photo, 1024);
  if (S.mirrorMode === 'live' && mirror.video && cameraOn()) {
    const v = mirror.video, c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    const x = c.getContext('2d'); x.translate(c.width, 0); x.scale(-1, 1); x.drawImage(v, 0, 0); // what you see in the mirror
    return toDataUrl(c, 1024);
  }
  return null;
}
async function photorealRender() {
  const person = personImage();
  if (!person) { toast('Switch to Photo (upload a photo of you) or Live mode first. The render needs a real photo of you.'); return; }
  const { items } = outfitItems();
  if (!items.length) { toast('Put something on first.'); return; }
  if (!getPref('gpuConsent', false)) {
    const ok = confirm('Photoreal render sends this photo of you and the garment image to an AI model running on a third-party GPU (Hugging Face). They may keep temporary copies while processing. Continue?');
    if (!ok) return; setPref('gpuConsent', true);
  }
  const garments = items.map(it => ({
    image: it.imported ? garmentOnWhite(it.imported.canvas) : catalogGarmentImage(it.spec),
    type: GARMENT_KIND[it.cat] || 'upper_body',
  }));
  const M = $('#renderModal'), status = $('#rmStatus');
  setModalSpin(false);
  $('#rmBefore').src = person; $('#rmAfter').src = ''; $('#rmAfterWrap').style.clipPath = 'inset(0 0 0 100%)'; $('#rmHandle').style.left = '100%'; $('#rmSlider').value = 100;
  $('#rmTitle').textContent = 'Rendering your look'; $('#rmDownload').classList.add('hidden'); $('#rmSave').classList.add('hidden');
  M.classList.remove('hidden');
  gpuStatus().then(st => { $('#rmNote').textContent = st.token ? 'Running on your Hugging Face GPU quota. The first render can wait in a queue for a minute.' : 'Running on the shared anonymous GPU quota (a few minutes a day). Add a free Hugging Face token for your own daily quota: see README → Free GPU setup.'; });
  const setStatus = (msg, secs) => { status.innerHTML = `<span class="spinner"></span> ${esc(msg)}${secs != null ? ` · ${secs}s` : ''}`; };
  setStatus('Sending to the GPU');
  try {
    const blob = await runGpuJob('/api/gpu/tryon', { person, garments }, setStatus);
    const url = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
    $('#rmAfter').src = url; $('#rmTitle').innerHTML = 'Your look, <em>rendered</em>';
    status.textContent = 'Drag across the image to compare with your original photo.';
    const show = v => { $('#rmAfterWrap').style.clipPath = `inset(0 ${100 - v}% 0 0)`; $('#rmHandle').style.left = v + '%'; };
    show(0); let v = 0; const anim = () => { v = Math.min(100, v + 2.5); show(v); $('#rmSlider').value = v; if (v < 100) requestAnimationFrame(anim); }; requestAnimationFrame(anim);
    $('#rmSlider').oninput = e => show(+e.target.value);
    const dl = $('#rmDownload'); dl.href = url; dl.classList.remove('hidden');
    const sv = $('#rmSave'); sv.classList.remove('hidden'); sv.onclick = () => { S.looks.unshift(url); $('#looks').innerHTML = S.looks.map((u, i) => `<a href="${u}" download="dreamroom-look-${S.looks.length - i}.jpg"><img src="${u}" alt="Saved look"></a>`).join(''); toast('Saved to your looks.'); };
  } catch (e) {
    $('#rmTitle').textContent = 'Render unavailable';
    status.innerHTML = `<span class="err">${esc(e.message)}</span>`;
  }
}
$('#btnRender').onclick = photorealRender;

// ---------------------------------------------------------------- Step 5: 360° photoreal spin
// Front, both sides and back of you, each dressed by the GPU try-on model, then spun with a drag.
// Live: turn slowly in front of the camera and a frame is grabbed at each quarter turn. Photo: add photos
// of you from other angles. The back view uses the garment's back photo when the import has one.
const SPIN_SLOTS = [{ yaw: 0, label: 'Front' }, { yaw: 90, label: 'Side' }, { yaw: 180, label: 'Back' }, { yaw: 270, label: 'Side' }];
const spin = { views: [null, null, null, null], idx: 0, running: false, timer: 0 };
function setModalSpin(on) {
  for (const id of ['rmBefore', 'rmAfterWrap', 'rmHandle', 'rmSlider']) $('#' + id).classList.toggle('hidden', on);
  for (const id of ['rmSpin', 'rmViews', 'rmSpinCtl']) $('#' + id).classList.toggle('hidden', !on);
  if (!on) stopSpinCapture();
}
/** Body yaw in degrees: 0 facing the camera, 90 / 270 side-on, 180 back to the camera. */
function yawOf(det) {
  const w = det.world, lm = det.lm;
  let yaw = w ? Math.atan2(w[11].z - w[12].z, w[11].x - w[12].x) * 180 / Math.PI : (lm[11].x > lm[12].x ? 0 : 180);
  const faceHidden = [0, 2, 5].every(i => (lm[i].visibility ?? 1) < .3);
  if (faceHidden && Math.abs(yaw) < 60) yaw = 180 - yaw;   // pose models often read a back view as a front view
  return (yaw + 360) % 360;
}
const slotOf = yaw => Math.round(yaw / 90) % 4;
const yawGap = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
function spinGarments(slot) {
  return outfitItems().items.map(it => {
    const G = it.imported, back = SPIN_SLOTS[slot].yaw === 180 && G && G.back;
    return { image: G ? garmentOnWhite(back ? G.back.canvas : G.canvas) : catalogGarmentImage(it.spec), type: GARMENT_KIND[it.cat] || 'upper_body' };
  });
}
function drawSpinViews() {
  const el = $('#rmViews');
  el.innerHTML = SPIN_SLOTS.map((s, i) => { const v = spin.views[i]; return v ? `<button class="rm-view ${i === spin.idx ? 'on' : ''} ${v.busy ? 'busy' : ''}" data-i="${i}"><img src="${v.render || v.person}" alt=""><span>${s.label}${v.render ? '' : v.busy ? ' · rendering' : ' · photo'}</span></button>` : `<div class="rm-view empty">${s.label}</div>`; }).join('');
  el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => showSpin(+b.dataset.i));
  const have = spin.views.filter(Boolean);
  $('#rmSpinGo').disabled = spin.running || !have.some(v => !v.render);
  if (have.some(v => v.render)) {
    $('#rmDownload').classList.remove('hidden'); const sv = $('#rmSave'); sv.classList.remove('hidden');
    sv.onclick = () => { for (const v of have) if (v.render) S.looks.unshift(v.render); $('#looks').innerHTML = S.looks.map((u, i) => `<a href="${u}" download="dreamroom-look-${S.looks.length - i}.jpg"><img src="${u}" alt="Saved look"></a>`).join(''); toast('All rendered sides saved to your looks.'); };
  }
}
function showSpin(i) {
  const v = spin.views[i]; if (!v) return; spin.idx = i;
  $('#rmSpinImg').src = v.render || v.person; $('#rmSpinTag').textContent = SPIN_SLOTS[i].label + (v.render ? '' : ' · original photo');
  $('#rmDownload').href = v.render || v.person;
  $('#rmViews').querySelectorAll('.rm-view').forEach(b => b.classList.toggle('on', +b.dataset.i === i));
}
/** How usable a photo is for try-on: more of the body in frame (full length best), squarer to its side. */
function spinQuality(det, yaw) {
  const lm = det.lm, vis = i => (lm[i].visibility ?? 1) > .5 && lm[i].y > 0 && lm[i].y < 1;
  return [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].filter(vis).length + (vis(27) && vis(28) ? 4 : 0) - yawGap(yaw, SPIN_SLOTS[slotOf(yaw)].yaw) / 15;
}
function addSpinView(person, det) {
  const yaw = yawOf(det), slot = slotOf(yaw), q = spinQuality(det, yaw), had = spin.views[slot];
  if (had && (had.render || had.q >= q)) return;        // keep the better photo (and any finished render) for this side
  spin.views[slot] = { person, yaw, q, busy: false, render: null };
  drawSpinViews(); showSpin(slot);
}
function stopSpinCapture() { mirror.onDet = null; clearTimeout(spin.timer); $('#rmCapture').textContent = 'Start capture'; }
function startSpinCapture() {
  if (mirror.onDet) { stopSpinCapture(); return; }
  $('#rmCapture').textContent = 'Stop capture';
  $('#rmStatus').innerHTML = '<span class="spinner"></span> Turn slowly in a full circle, arms a little away from your body';
  const best = [99, 99, 99, 99]; let last = 0;
  mirror.onDet = (det, v) => {
    const now = performance.now(); if (now - last < 150) return; last = now;
    if (![11, 12, 23, 24].every(i => (det.lm[i].visibility ?? 1) > .45)) return;
    const yaw = yawOf(det), slot = slotOf(yaw), gap = yawGap(yaw, SPIN_SLOTS[slot].yaw);
    if (gap > 22 || gap >= best[slot] - 4) return;      // keep the squarest frame for each quarter turn
    best[slot] = gap;
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    const x = c.getContext('2d'); x.translate(c.width, 0); x.scale(-1, 1); x.drawImage(v, 0, 0);
    spin.views[slot] = { person: toDataUrl(c, 1024), yaw, busy: false, render: null };
    drawSpinViews(); showSpin(slot);
    if (spin.views.every(Boolean)) { stopSpinCapture(); $('#rmStatus').textContent = 'All four sides captured. Render when ready.'; }
  };
  spin.timer = setTimeout(() => { stopSpinCapture(); $('#rmStatus').textContent = spin.views.some(Boolean) ? 'Capture finished. Render what was caught, or capture again.' : 'No usable frames: step back so your shoulders and hips are in view.'; }, 40000);
}
async function renderSpin() {
  if (spin.running) return; spin.running = true; drawSpinViews();
  const status = $('#rmStatus'); let done = 0;
  for (let i = 0; i < 4; i++) {
    const v = spin.views[i]; if (!v || v.render) continue;
    v.busy = true; drawSpinViews(); showSpin(i);
    try {
      const blob = await runGpuJob('/api/gpu/tryon', { person: v.person, garments: spinGarments(i) }, (m, sec) => { status.innerHTML = `<span class="spinner"></span> ${esc(SPIN_SLOTS[i].label)}: ${esc(m)}${sec != null ? ` · ${sec}s` : ''}`; });
      v.render = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); }); done++;
    } catch (e) {
      v.busy = false; spin.running = false; drawSpinViews();
      status.innerHTML = `<span class="err">${esc(SPIN_SLOTS[i].label)}: ${esc(e.message)}</span>${done ? ' Finished views are kept; press Render again later to continue.' : ''}`;
      return;
    }
    v.busy = false; drawSpinViews(); showSpin(i);
  }
  spin.running = false; drawSpinViews();
  $('#rmTitle').innerHTML = 'Your look, <em>all the way round</em>';
  status.textContent = 'Drag across the image to turn around yourself.';
}
async function photorealSpin() {
  const { items } = outfitItems();
  if (!items.length) { toast('Put something on first.'); return; }
  if (S.mirrorMode !== 'photo' && S.mirrorMode !== 'live') { toast('Switch to Photo or Live mode first. The render needs real photos of you.'); return; }
  if (!getPref('gpuConsent', false)) {
    if (!confirm('360° photoreal sends photos of you and the garment images to an AI model on a third-party GPU (Hugging Face). They may keep temporary copies while processing. Continue?')) return;
    setPref('gpuConsent', true);
  }
  spin.views = [null, null, null, null]; spin.idx = 0;
  setModalSpin(true);
  $('#rmTitle').textContent = '360° photoreal'; $('#rmSpinImg').src = ''; $('#rmSpinTag').textContent = '';
  $('#rmDownload').classList.add('hidden'); $('#rmSave').classList.add('hidden');
  const live = S.mirrorMode === 'live';
  $('#rmCapture').classList.toggle('hidden', !live); $('#rmAddWrap').classList.toggle('hidden', live);
  $('#rmNote').textContent = (live ? 'Each side is one GPU render (about 20 s each). ' : 'Add photos of you from the side and from behind (full length, same outfit is not needed). ') + 'Your free daily GPU quota covers a few full spins.';
  $('#renderModal').classList.remove('hidden');
  drawSpinViews();
  if (live) { $('#rmStatus').textContent = 'Press Start capture, then turn slowly in a full circle.'; }
  else if (mirror.photo) {
    $('#rmStatus').innerHTML = '<span class="spinner"></span> Reading your photo';
    try { const det = await detectImage(mirror.photo); if (det) addSpinView(toDataUrl(mirror.photo, 1024), det); } catch (e) { console.warn(e); }
    $('#rmStatus').textContent = 'Add side and back photos, then render.';
  } else $('#rmStatus').textContent = 'Add photos of you: front, side and back.';
}
$('#btnSpin').onclick = photorealSpin;
$('#rmCapture').onclick = startSpinCapture;
$('#rmSpinGo').onclick = renderSpin;
$('#rmAddPhotos').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  for (const f of files) {
    $('#rmStatus').innerHTML = `<span class="spinner"></span> Reading ${esc(f.name)}`;
    try { const img = await loadImage(await fileToDataUrl(f)); const det = await detectImage(img); if (det) addSpinView(toDataUrl(img, 1024), det); else toast(`${f.name}: no person found.`); }
    catch (err) { toast(`${f.name}: ${err.message}`); }
  }
  $('#rmStatus').textContent = spin.views.filter(Boolean).length + ' of 4 sides ready.';
};
{ // drag to spin
  const el = $('#rmSpin'); let x0 = null, i0 = 0;
  el.addEventListener('pointerdown', e => { x0 = e.clientX; i0 = spin.idx; el.classList.add('drag'); el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => {
    if (x0 == null) return; const have = [0, 1, 2, 3].filter(i => spin.views[i]); if (have.length < 2) return;
    const step = Math.round((e.clientX - x0) / 60), k = have.indexOf(i0), next = have[((k - step) % have.length + have.length) % have.length];
    if (next !== spin.idx) showSpin(next);
  });
  const up = () => { x0 = null; el.classList.remove('drag'); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}
$('#rmClose').onclick = () => { $('#renderModal').classList.add('hidden'); stopSpinCapture(); };
document.addEventListener('keydown', e => { if (e.key === 'Escape') { $('#renderModal').classList.add('hidden'); stopSpinCapture(); } });

function renderSlots() {
  const box = $('#outfitSlots'); box.innerHTML = '';
  outfitItems(); // resolves auto sizes into the slots
  for (const key of ['top', 'bottom']) {
    const slot = S.outfit[key];
    if (!slot) { const e = document.createElement('div'); e.className = 'slot empty'; e.textContent = key === 'top' ? 'No top or dress. Pick one from the rack below.' : (slotCat(S.outfit.top) === 'dress' ? 'Covered by your full outfit (dress or set)' : 'No bottoms. Pick some from the rack below.'); box.appendChild(e); continue; }
    const e = document.createElement('div'); e.className = 'slot';
    if (slot.type === 'cat') {
      const p = productById(slot.id); if (!p) continue;
      e.innerHTML = `<img class="mini" src="${thumbUrl(p, slot.color || 0)}" alt=""><div><div class="t">${esc(p.name)}</div><div class="s">${esc(brandName(p.brand))} · ${inr(p.price)}</div>
        <div class="ctrl"><select data-k="color">${p.colors.map((c, i) => `<option value="${i}" ${i === (slot.color || 0) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
        <select data-k="size">${sizesFor(p).map(s => `<option ${s === slot.size ? 'selected' : ''}>${s}</option>`).join('')}</select></div></div><button class="x" title="Remove">✕</button>`;
      e.querySelector('[data-k=color]').onchange = ev => { slot.color = +ev.target.value; saveOutfit(); renderSlots(); };
      e.querySelector('[data-k=size]').onchange = ev => { slot.size = ev.target.value; saveOutfit(); renderSlots(); };
    } else {
      const w = S.wardrobe.find(x => x.id === slot.id); if (!w) continue;
      e.innerHTML = `<img class="mini" src="${w.dataUrl}" alt=""><div><div class="t">${esc(w.name)}</div><div class="s">${esc(w.brand || 'Imported')} ${w.price ? '· ' + esc(w.price) : ''}</div>
        <div class="ctrl"><label class="s">Fit <input type="range" min="0.85" max="1.25" step="0.01" value="${slot.scale || 1}"></label></div></div><button class="x" title="Remove">✕</button>`;
      e.querySelector('input[type=range]').oninput = ev => { slot.scale = +ev.target.value; saveOutfit(); renderFitReport(); sync3D(); syncAR(); markDirty(); };
    }
    e.querySelector('.x').onclick = () => { S.outfit[key] = null; saveOutfit(); renderSlots(); };
    box.appendChild(e);
  }
  renderFitReport();
  sync3D(); syncAR(); markDirty();
}
function renderFitReport() {
  const { items, reports } = outfitItems();
  const box = $('#fitReport');
  if (!items.length) { box.innerHTML = '<p class="hint">Put something on to see how it fits.</p>'; return; }
  const pos = z => z.length ? ({ short: .3, long: .84, ideal: .54 }[z.verdict]) : ({ tight: .1, snug: .3, loose: .85 }[z.verdict] ?? clampN(.54 + z.dev * 1.6, .4, .68));
  box.innerHTML = items.map(it => {
    if (it.imported) return `<div><b>${esc(it.w.name)}</b><div class="fit-note">Imported garment: mapped proportionally from its photo to your body. There's no size chart for it, so use the Fit slider to preview a size up or down (${Math.round((it.slot.scale || 1) * 100)}%).</div></div>`;
    const rep = reports[it.cat], p = it.spec, rec = recommend(productById(p.id), S.profile);
    return `<div><b>${esc(p.name)}</b> · size ${rep.size} · <span style="color:var(--lime)">${rep.match}% match</span>${rec.size !== rep.size ? ` <span class="fit-note">(best: ${rec.size})</span>` : ''}
      ${rep.zones.map(z => `<div class="fz"><span>${z.label}</span><div class="bar"><i style="left:calc(${pos(z) * 100}% - 2px)"></i></div><span class="v" style="color:${VERDICT_COLOR[z.verdict]}">${verdictText(z.verdict)} ${z.length ? (z.diff > 0 ? '+' : '') + Math.round(z.diff) + 'cm' : (z.ease > 0 ? '+' : '') + Math.round(z.ease * 100) + '%'}</span></div>`).join('')}</div>`;
  }).join('<hr style="border:0;border-top:1px solid var(--line);margin:10px 0">');
  if (S.profile.source === 'estimate') box.innerHTML += '<p class="fit-note">Fit is based on an average body. <a href="#scan" style="color:var(--cyan)">Scan yourself</a> for your real numbers.</p>';
}
function renderRack() {
  const r = $('#rack'); r.innerHTML = '';
  for (const w of S.wardrobe) {
    const el = document.createElement('article'); el.className = 'card';
    el.innerHTML = `<div class="thumb"><img src="${w.dataUrl}" alt=""><span class="badge">Yours</span></div><div class="card-body"><div class="brand">${esc(w.brand || 'Imported')}</div><div class="name">${esc(w.name)}</div></div>`;
    el.onclick = () => { putOn({ type: 'imp', id: w.id, scale: 1 }); renderSlots(); };
    r.appendChild(el);
  }
  for (const p of PRODUCTS) { const el = productCard(p, true); el.onclick = () => { putOn({ type: 'cat', id: p.id, color: 0 }); renderSlots(); }; r.appendChild(el); }
}
function enterMirror() {
  $('#tgFit').checked = S.fitmap; $('#tgHud').checked = S.hud;
  renderSlots(); renderRack(); setMode(S.mirrorMode); markDirty();
  const cv = $('#mirrorCanvas'), ctx = cv.getContext('2d'); const t0 = performance.now();
  const frame = now => {
    const t = (now - t0) / 1000, pr = S.profile, mode = S.mirrorMode;
    loops.mirror = requestAnimationFrame(frame);
    if (mode === '3d') return;
    if (arMode() && ar) {
      if (mode === 'live') {
        const v = mirror.video; if (!v || !cameraOn() || !mirror.pl || !v.videoWidth || v.currentTime === mirror.lastVT) return;
        mirror.lastVT = v.currentTime;
        const n = mirror.frameNo = (mirror.frameNo || 0) + 1;
        const det = detectVideo(mirror.pl, v, n % (arMod.IS_MOBILE ? 12 : 6) === 1); // silhouette re-measured a few times a second
        if (det && mirror.onDet) mirror.onDet(det, v);
        const info = ar.update(det, now / 1000);
        if (n % 8 === 1) { arStatus(info); $('#mirrorMsg').textContent = info ? '' : 'Step back so your shoulders and hips are in view.'; }
      }
      return;
    }
    // redraw only when something changed (or, in live mode, when the camera has a new frame)
    if (mode === 'live') { const v = mirror.video; const vt = v && cameraOn() ? v.currentTime : -2; if (vt === mirror.lastVT && !mirror.dirty) return; mirror.lastVT = vt; }
    else if (!mirror.dirty) return;
    mirror.dirty = false;
    let F = null;
    if (mode === 'avatar') {
      if (cv.width !== 720 || cv.height !== 960) { cv.width = 720; cv.height = 960; }
      const W = cv.width, H = cv.height;
      F = makeFrame(avatarLandmarks(pr, W, H), W, H, pr);
      drawStudio(ctx, W, H);
    } else if (mode === 'live') {
      const v = mirror.video;
      if (v && cameraOn() && v.videoWidth) {
        if (cv.width !== v.videoWidth) { cv.width = v.videoWidth; cv.height = v.videoHeight; }
        const W = cv.width, H = cv.height;
        ctx.save(); ctx.translate(W, 0); ctx.scale(-1, 1); ctx.drawImage(v, 0, 0, W, H); ctx.restore();
        if (mirror.pl) { const det = detectVideo(mirror.pl, v); if (det && mirror.onDet) mirror.onDet(det, v); if (det && [11, 12, 23, 24].every(i => (det.lm[i].visibility ?? 1) > .4)) { mirror.lm = smoothLm(mirror.lm, mirrorLm(det.lm), .5); F = makeFrame(mirror.lm, W, H, pr); $('#mirrorMsg').textContent = ''; } else if (mirror.pl) { mirror.lm = null; $('#mirrorMsg').textContent = 'Step back so your shoulders and hips are in view.'; } }
      } else { if (cv.width !== 720) { cv.width = 720; cv.height = 960; } drawStudio(ctx, cv.width, cv.height); mirror.dirty = true; }
    } else {
      if (mirror.photo) {
        const im = mirror.photo, sc = Math.min(1, 1200 / Math.max(im.width, im.height)), W = Math.round(im.width * sc), H = Math.round(im.height * sc);
        if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
        ctx.drawImage(im, 0, 0, W, H); F = makeFrame(mirror.photoLm, W, H, pr);
      } else { if (cv.width !== 720) { cv.width = 720; cv.height = 960; } drawStudio(ctx, cv.width, cv.height); }
    }
    if (F) {
      const { items, reports } = outfitItems(pr);
      const drawn = drawOutfit(ctx, F, items, { avatar: mode === 'avatar', reports: S.fitmap ? reports : null });
      drawFitMap(ctx, F, drawn);
      if (S.hud) drawHUD(ctx, F, pr);
    }
  };
  loops.mirror = requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- IMPORT
const lab = { img: null, res: null, meta: {}, backImg: null, backRes: null, rawRes: null, rawBackRes: null, straight: getPref('straighten', true), fitBody: false, seq: 0, glb: null, glbAsset: null };
/** Pixel-accurate path: straighten the garment onto the reference A-pose (sleeves, legs, hidden torso) before 3D. */
async function straighten(raw, view) {
  if (!raw || !lab.straight) return raw;
  try { const { unposeGarment } = await import('./mannequin.js'); return { ...raw, ...unposeGarment({ ...raw, kind: lab.meta.kind }, view), raw }; }
  catch (e) { console.warn('straighten', e); return raw; }
}
async function ensureLab3D() {
  if (!lab3) {
    lab3El = document.createElement('div'); lab3El.className = 'stage3d';
    lab3El.innerHTML = '<div class="s3d-ctrl"><button class="chip on" data-c="rot">Rotate</button><button class="chip" data-c="body">On my body</button><button class="chip" data-c="reset">Reset</button></div><div class="s3d-hint">Drag to turn · scroll to zoom</div>';
    const { Studio3D } = await import('./studio3d.js');
    lab3 = new Studio3D(lab3El, { showBody: false }); lab3.setAutoRotate(true);
    lab3El.querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
      if (b.dataset.c === 'reset') return lab.fitBody ? lab3.resetView() : lab3.frameGarment();
      b.classList.toggle('on'); const on = b.classList.contains('on');
      if (b.dataset.c === 'rot') lab3.setAutoRotate(on); else { lab.fitBody = on; lab3.setShowBody(on); on ? lab3.resetView() : lab3.frameGarment(); }
    });
  }
  return lab3;
}
async function build3DPreview() {
  const wrap = $('#lab3dWrap'); if (!wrap || !lab.res) return;
  try {
    const st = await ensureLab3D();
    if (lab3El.parentNode !== wrap) wrap.appendChild(lab3El);
    const r = lab.res, b = lab.backRes;
    const G = { id: 'lab-' + (++lab.seq), canvas: r.canvas, srcLm: r.srcLm, mode: r.mode, kind: lab.meta.kind, scale: 1, back: b ? { canvas: b.canvas, srcLm: b.srcLm, mode: b.mode } : null, glbAsset: lab.glbAsset };
    st.setShowBody(lab.fitBody); st.setProfile(S.profile);
    st.setOutfit([{ cat: catOfKind(lab.meta.kind), imported: G }], {}, {});
    st.resize(); lab.fitBody ? st.resetView() : st.frameGarment(); st.start();
  } catch (e) { console.error(e); wrap.innerHTML = `<p class="err">3D preview unavailable: ${esc(e.message)}</p>`; }
}
async function hydrateWardrobe() {
  S.wardrobe = (await wardrobeAll()).sort((a, b) => b.created - a.created);
  await Promise.all(S.wardrobe.map(async w => { try { const im = await loadImage(w.dataUrl); const back = w.backDataUrl ? { canvas: await loadImage(w.backDataUrl), srcLm: w.backSrcLm, mode: w.backMode } : null; const glbAsset = w.glb ? await import('./glbgarment.js').then(m => m.loadGlbAsset(w.glb)).catch(() => null) : null; S.runtime[w.id] = { id: w.id, canvas: im, srcLm: w.srcLm, mode: w.mode, kind: w.kind, scale: 1, back, glbAsset }; } catch (e) { console.warn(e); } }));
}
function renderWardrobe() {
  const g = $('#wardrobeGrid'); g.innerHTML = '';
  if (!S.wardrobe.length) { g.innerHTML = '<p class="hint">Your wardrobe is empty. Imported pieces appear here and in the Mirror rack. They are saved on this device only.</p>'; return; }
  for (const w of S.wardrobe) {
    const el = document.createElement('article'); el.className = 'card';
    el.innerHTML = `<div class="thumb"><img src="${w.dataUrl}" alt=""><span class="badge r">${esc(KIND_LABEL[w.kind] || w.kind)}</span></div><div class="card-body"><div class="brand">${esc(w.brand || (w.mode === 'person' ? 'From a worn photo' : 'From a product shot'))}</div><div class="name">${esc(w.name)}</div>${w.price ? `<div class="price">${esc(w.price)}</div>` : ''}<div class="btn-row"><button class="btn primary sm" data-a="try">Try on</button><button class="btn ghost sm" data-a="del">Delete</button></div></div>`;
    el.querySelector('[data-a=try]').onclick = ev => { ev.stopPropagation(); putOn({ type: 'imp', id: w.id, scale: 1 }); go('mirror'); };
    el.querySelector('[data-a=del]').onclick = async ev => { ev.stopPropagation(); await wardrobeDel(w.id); S.wardrobe = S.wardrobe.filter(x => x.id !== w.id); delete S.runtime[w.id]; for (const k of ['top', 'bottom']) if (S.outfit[k]?.id === w.id) S.outfit[k] = null; saveOutfit(); renderWardrobe(); };
    g.appendChild(el);
  }
}
function labStatus(msg) { $('#lab').classList.remove('empty'); const s = $('#labStatus'); if (s) s.innerHTML = msg ? `<span class="spinner"></span>${esc(msg)}` : ''; }
async function runLab(img, meta, backImg = null) {
  lab.img = img; lab.meta = meta; lab.res = null; lab.backImg = backImg; lab.backRes = null; lab.rawRes = lab.rawBackRes = null; lab.glb = null; lab.glbAsset = null;
  const kind = meta.kind || guessKind(meta.name || '');
  lab.meta.kind = kind;
  const box = $('#lab'); box.classList.remove('empty');
  box.innerHTML = `<div class="lab-views"><figure><img src="${img.src}" alt=""><figcaption>Original</figcaption></figure><figure class="checker"><canvas id="labOut" width="10" height="10"></canvas><figcaption id="labMode">Extracting…</figcaption></figure></div>
    <label class="lab-straight"><input type="checkbox" id="labStraight" ${lab.straight ? 'checked' : ''}> <span><b>Straighten pose</b> · un-bends sleeves and legs onto a standard pose and fills fabric hidden behind arms, so the 3D model and the fit come out true to the garment</span></label>
    <div class="lab-status" id="labStatus"></div>
    <div class="back-row" id="labBack"></div>
    <div class="lab3d-wrap" id="lab3dWrap"></div>
    <div class="lab-form"><label class="field full">Name<input id="labName" value="${esc(meta.name || 'My garment')}"></label>
    <label class="field">Type<select id="labKind">${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}" ${k === kind ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field">Brand<input id="labBrand" value="${esc(meta.brand || '')}" placeholder="optional"></label>
    <label class="field full">Price<input id="labPrice" value="${esc(meta.price || '')}" placeholder="optional"></label></div>
    <div class="btn-row"><button class="btn primary" id="labTry" disabled>Add & try on</button><button class="btn" id="labAdd" disabled>Add to wardrobe</button><button class="btn ghost" id="labAI3D" disabled>Generate AI 3D model</button></div><p class="hint" id="labAINote">AI 3D builds real geometry (collar, hood, pockets, folds) on a GPU from the front and back photos, then puts the original photo detail back on it. Takes about 1–3 minutes on the free GPU.</p>`;
  $('#labKind').onchange = () => { lab.meta.kind = $('#labKind').value; extract(); };
  $('#labStraight').onchange = async e => { lab.straight = e.target.checked; setPref('straighten', lab.straight); lab.glb = lab.glbAsset = null; await applyStraighten(); };
  renderBackRow();
  $('#labAdd').onclick = () => saveLab(false);
  $('#labTry').onclick = () => saveLab(true);
  $('#labAI3D').onclick = generateAI3D;
  await extract();
}
function renderBackRow() {
  const el = $('#labBack'); if (!el) return;
  const state = lab.backImg ? (lab.backRes ? '<b>Back view found</b>, wrapped onto the back of the 3D model' : lab.res ? '<span class="err">Back photo could not be used</span>' : 'Back view: processing…') : 'No back photo. The back is <b>inferred</b> from the front colours.';
  el.innerHTML = `${lab.backImg ? `<img src="${lab.backImg.src}" alt="" style="height:44px;border-radius:8px">` : ''}<span>${state}</span>
    <label class="btn sm">${lab.backImg ? 'Change' : 'Add'} back photo<input type="file" accept="image/*" id="labBackFile" hidden></label>${lab.backImg ? '<button class="btn ghost sm" id="labBackDel">Remove</button>' : ''}`;
  $('#labBackFile').onchange = async e => { const f = e.target.files[0]; if (!f) return; lab.backImg = await loadImage(await fileToDataUrl(f)); lab.backRes = null; renderBackRow(); extractBack(); };
  const del = $('#labBackDel'); if (del) del.onclick = () => { lab.backImg = null; lab.backRes = lab.rawBackRes = null; renderBackRow(); build3DPreview(); };
}
// ---- Step 2: AI 3D garment (GPU image-to-3D, front + back views)
async function generateAI3D() {
  if (!lab.res) return;
  if (!getPref('gpuConsent', false)) {
    if (!confirm('AI 3D sends the garment photos to an AI model on a third-party GPU (Hugging Face). Continue?')) return;
    setPref('gpuConsent', true);
  }
  const btn = $('#labAI3D'); btn.disabled = true;
  const views = [garmentOnWhite(lab.res.canvas, 768, 768)];
  if (lab.backRes) views.push(garmentOnWhite(lab.backRes.canvas, 768, 768));
  try {
    const blob = await runGpuJob('/api/gpu/garment3d', { views }, (m, sec) => labStatus(`AI 3D: ${m}${sec != null ? ` · ${sec}s` : ''}`));
    labStatus('Building the photo-sharp 3D garment…');
    lab.glb = await blob.arrayBuffer();
    const { loadGlbAsset } = await import('./glbgarment.js');
    lab.glbAsset = await loadGlbAsset(lab.glb);
    labStatus(''); $('#labAINote').innerHTML = '<b>AI 3D model ready.</b> Real geometry with your photos re-projected for full detail. It is used in the 3D studio and the live try-on once you add it to your wardrobe.';
    await build3DPreview();
  } catch (e) { labStatus(''); $('#labAINote').innerHTML = `<span class="err">AI 3D: ${esc(e.message)}</span>`; }
  btn.disabled = false;
}
async function extractBack() {
  if (!lab.backImg) return;
  try { labStatus('Extracting the back view…'); lab.rawBackRes = await extractGarment(lab.backImg, lab.meta.kind, labStatus, { back: true }); lab.backRes = await straighten(lab.rawBackRes, 'back'); }
  catch (e) { console.warn(e); lab.backRes = lab.rawBackRes = null; toast('Back photo: ' + e.message); }
  labStatus(''); renderBackRow(); build3DPreview();
}
async function extract() {
  const kind = lab.meta.kind;
  $('#labAdd').disabled = $('#labTry').disabled = true;
  try {
    labStatus('Loading on-device AI models (first time only)…');
    lab.rawRes = await extractGarment(lab.img, kind, labStatus);
    const res = lab.res = await straighten(lab.rawRes, 'front');
    showLabOut();
    labStatus(''); $('#labAdd').disabled = $('#labTry').disabled = $('#labAI3D').disabled = false;
    lab.backRes = lab.rawBackRes = null;
    if (lab.backImg) await extractBack(); else { renderBackRow(); labStatus('Building the 3D model…'); await build3DPreview(); labStatus(''); }
  } catch (e) {
    console.error(e); labStatus(''); $('#labMode').textContent = 'Failed';
    $('#labStatus').innerHTML = `<span class="err">${esc(e.message)}</span>`;
  }
}
function showLabOut() {
  const res = lab.res, out = $('#labOut'); if (!res || !out) return;
  out.width = res.canvas.width; out.height = res.canvas.height; out.getContext('2d').drawImage(res.canvas, 0, 0);
  const from = (res.raw || res).mode === 'person' ? 'AI-segmented from a worn photo' : 'Background removed';
  $('#labMode').textContent = res.mode === 'clean' ? `${from} · straightened` : from;
}
async function applyStraighten() {
  if (!lab.rawRes) return;
  lab.res = await straighten(lab.rawRes, 'front'); lab.backRes = await straighten(lab.rawBackRes, 'back');
  showLabOut(); renderBackRow(); build3DPreview();
}
async function saveLab(tryNow) {
  if (!lab.res) return;
  const r = lab.res, id = 'imp-' + Date.now().toString(36);
  const item = { id, name: $('#labName').value.trim() || 'My garment', brand: $('#labBrand').value.trim(), price: $('#labPrice').value.trim(), kind: lab.meta.kind, mode: r.mode, srcLm: r.srcLm, color: r.color, dataUrl: r.canvas.toDataURL('image/png'), source: lab.meta.source || 'upload', url: lab.meta.url || null, created: Date.now() };
  const b = lab.backRes;
  if (b) Object.assign(item, { backDataUrl: b.canvas.toDataURL('image/png'), backSrcLm: b.srcLm, backMode: b.mode });
  if (lab.glb) item.glb = lab.glb;
  await wardrobePut(item);
  S.wardrobe.unshift(item); S.runtime[id] = { id, canvas: r.canvas, srcLm: r.srcLm, mode: r.mode, kind: lab.meta.kind, scale: 1, back: b ? { canvas: b.canvas, srcLm: b.srcLm, mode: b.mode } : null, glbAsset: lab.glbAsset };
  renderWardrobe();
  toast(`${item.name} added to your wardrobe.`);
  if (tryNow) { putOn({ type: 'imp', id, scale: 1 }); go('mirror'); }
}
/** Best front = highest-scoring front-facing photo (full body, arms clear); best back likewise. */
function pickViews(views) {
  const best = want => { let bi = -1; views.forEach((v, i) => { if (v && v.view === want && (bi < 0 || v.score > views[bi].score)) bi = i; }); return bi; };
  let fi = best('front'); if (fi < 0) fi = best('flat'); if (fi < 0) fi = best('side'); if (fi < 0) fi = 0;
  const bi = best('back');
  return { fi, bi: bi >= 0 && bi !== fi ? bi : null };
}
async function importFiles(files) {
  const list = [...files].filter(f => f.type.startsWith('image/'));
  if (!list.length) return toast('Please choose image files.');
  const f = list[0];
  const imgs = await Promise.all(list.slice(0, 6).map(async x => loadImage(await fileToDataUrl(x))));
  const name = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\b(img|image|dsc|photo|screenshot)\s*\d*/gi, '').trim();
  let fi = 0, bi = null;
  if (imgs.length > 1) {
    $('#lab').classList.remove('empty'); $('#lab').innerHTML = '<div class="lab-status"><span class="spinner"></span>Working out which photo is the front and which is the back…</div>';
    const views = []; for (const im of imgs) views.push(await analyzeView(im));
    ({ fi, bi } = pickViews(views));
    if (bi == null && imgs.length === 2 && views.every(v => v.view === 'flat')) bi = 1 - fi;
    toast(bi != null ? 'Using one photo as the front and another as the back of the 3D model.' : `Using the front photo. Add a back photo in the lab for a full 360° model.`);
  }
  await runLab(imgs[fi], { name: name || 'My garment', source: 'upload' }, bi != null ? imgs[bi] : null);
}
const drop = $('#dropZone');
$('#importFile').onchange = e => { importFiles(e.target.files); e.target.value = ''; };
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => importFiles(e.dataTransfer.files));
document.addEventListener('paste', e => { if (!$('#view-import').classList.contains('on')) return; const f = [...(e.clipboardData?.files || [])]; if (f.length) importFiles(f); });

$('#btnImportUrl').onclick = async () => {
  const url = $('#importUrl').value.trim(); const box = $('#linkResult');
  if (!/^https?:\/\//i.test(url)) { box.innerHTML = '<p class="err">Paste a full link starting with http:// or https://</p>'; return; }
  box.innerHTML = '<div class="lab-status"><span class="spinner"></span>Reading the page…</div>';
  try {
    const j = await fetchLink(url);
    const price = j.price ? `${j.currency === 'INR' || !j.currency ? '₹' : j.currency + ' '}${Number(j.price).toLocaleString('en-IN')}` : '';
    const meta = { name: (j.title || 'Imported garment').replace(/\s*[|–-]\s*(Buy|Myntra|AJIO|Online).*$/i, '').slice(0, 80), brand: j.brand || '', price, source: 'link', url: j.url };
    box.innerHTML = `<div class="link-card"><b>${esc(meta.name)}</b><div class="hint">${esc(meta.brand)} ${price ? '· ' + esc(price) : ''} ${j.material ? '· ' + esc(j.material) : ''}</div>${j.description ? `<p class="hint">${esc(j.description.slice(0, 220))}…</p>` : ''}
      <div class="hint" id="viewHint"><span class="spinner" style="display:inline-block;vertical-align:middle"></span> Scanning all ${j.images.length} photos for front and back views…</div>
      <div class="imgs">${j.images.map((u, i) => `<div class="thumbpick" data-i="${i}"><img src="${proxied(u)}" alt="" loading="lazy"><span class="tag" id="vt${i}">…</span><div class="tb"><button data-f="${i}">Front</button><button data-b="${i}">Back</button></div></div>`).join('')}</div></div>`;
    const loaded = [], views = [];
    let fi = 0, bi = null;
    const mark = () => box.querySelectorAll('.thumbpick').forEach(tp => { const i = +tp.dataset.i; tp.querySelector('[data-f]').classList.toggle('on', i === fi); tp.querySelector('[data-b]').classList.toggle('on', i === bi); tp.querySelector('img').classList.toggle('sel', i === fi || i === bi); });
    const run = async () => { mark(); try { await runLab(loaded[fi] || await loadImage(proxied(j.images[fi])), { ...meta }, bi != null ? (loaded[bi] || await loadImage(proxied(j.images[bi]))) : null); } catch (e) { toast(e.message); } };
    for (let i = 0; i < Math.min(j.images.length, 10); i++) {
      try { loaded[i] = await loadImage(proxied(j.images[i])); views[i] = await analyzeView(loaded[i]); }
      catch { views[i] = { view: 'error', score: -99 }; box.querySelector(`.thumbpick[data-i="${i}"]`)?.remove(); continue; }
      const t = $('#vt' + i); if (t) { t.textContent = views[i].view.toUpperCase(); t.classList.toggle('back', views[i].view === 'back'); }
    }
    ({ fi, bi } = pickViews(views));
    { const t = $('#vt' + fi); if (t) t.textContent += ' · BEST'; }
    $('#viewHint').innerHTML = bi != null ? 'Found a <b>front</b> and a <b>back</b> view. Both are wrapped onto the 3D model. Tap Front / Back to change.' : 'Found the front view (no back view in this listing, so the back is inferred). Tap Front / Back to change.';
    box.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { fi = +b.dataset.f; if (bi === fi) bi = null; run(); });
    box.querySelectorAll('[data-b]').forEach(b => b.onclick = () => { const i = +b.dataset.b; bi = bi === i || i === fi ? null : i; run(); });
    run();
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
};
$('#importUrl').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btnImportUrl').click(); });

// ---------------------------------------------------------------- boot
// cinematic details: nav dissolves into the hero, sections fade up as they enter
const revealIO = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); revealIO.unobserve(e.target); } }), { threshold: .15, rootMargin: '0px 0px -6% 0px' });
document.querySelectorAll('.reveal').forEach(el => revealIO.observe(el));
const navState = () => $('.nav').classList.toggle('solid', !$('#view-home').classList.contains('on') || scrollY > 40);
addEventListener('scroll', navState, { passive: true });
window.addEventListener('hashchange', () => setTimeout(navState, 0));
$('#brandTrack').innerHTML = [...BRANDS, ...BRANDS].map(b => `<span>${esc(b.name)}</span>`).join('');
(async function init() {
  renderProfileChip();
  await hydrateWardrobe();
  route(); navState();
  // warm up models in the background so scans feel instant
  idle(() => setTimeout(() => poseLandmarker('IMAGE').catch(() => {}), 4000));
})();

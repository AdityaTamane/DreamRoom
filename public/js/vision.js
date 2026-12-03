// On-device vision (free, Apache-2.0 MediaPipe models, run in the browser via WebAssembly/WebGL).
const VER = '0.10.14';
const BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}`;
const POSE_MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
// a ~3x lighter model for live try-on, where speed matters more than millimetres
const POSE_LITE = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const SEG_MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite';

let lib;
function load() {
  if (!lib) lib = (async () => {
    const m = await import(`${BASE}/vision_bundle.mjs`);
    const files = await m.FilesetResolver.forVisionTasks(`${BASE}/wasm`);
    return { m, files };
  })().catch(e => { lib = null; throw e; });
  return lib;
}
const cache = {};
function once(key, factory) { if (!cache[key]) cache[key] = factory().catch(e => { delete cache[key]; throw e; }); return cache[key]; }
async function withDelegate(fn) { try { return await fn('GPU'); } catch (e) { console.warn('GPU delegate unavailable, using CPU', e); return fn('CPU'); } }

export function poseLandmarker(mode, lite = false, masks = false) {
  return once('pose-' + mode + (lite ? '-lite' : '') + (masks ? '-mask' : ''), async () => {
    const { m, files } = await load();
    return withDelegate(d => m.PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: lite ? POSE_LITE : POSE_MODEL, delegate: d }, runningMode: mode, numPoses: 1, outputSegmentationMasks: masks,
      minPoseDetectionConfidence: .5, minPosePresenceConfidence: .5, minTrackingConfidence: .5,
    }));
  });
}

export function segmenter() {
  return once('seg', async () => {
    const { m, files } = await load();
    return withDelegate(d => m.ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: SEG_MODEL, delegate: d }, runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: false,
    }));
  });
}

function unpack(r, wantMask) {
  const out = r.landmarks && r.landmarks[0] ? { lm: r.landmarks[0], world: r.worldLandmarks && r.worldLandmarks[0], mask: null } : null;
  const masks = r.segmentationMasks || [];
  if (out && wantMask && masks[0]) { const m = masks[0]; out.mask = { data: m.getAsFloat32Array().slice(), w: m.width, h: m.height }; }
  masks.forEach(m => m.close && m.close()); // free GPU memory every frame
  return out;
}
export async function detectImage(src, opts = {}) {
  const pl = await poseLandmarker('IMAGE', false, !!opts.mask);
  return unpack(pl.detect(src), !!opts.mask);
}

/** Multiclass selfie segmentation: 0 bg, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 accessories */
export async function segmentImage(src) {
  const s = await segmenter();
  return new Promise((resolve, reject) => {
    try {
      s.segment(src, r => {
        const mk = r.categoryMask;
        resolve({ data: mk.getAsUint8Array().slice(), w: mk.width, h: mk.height });
      });
    } catch (e) { reject(e); }
  });
}

// ---------------------------------------------------------------- camera
let stream = null, video = null;
export async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera needs a secure page (localhost or https) and a browser with camera support.');
  if (stream && video) return video;
  const mobile = matchMedia('(pointer:coarse)').matches;
  // phones: 640x480 is plenty for tracking and keeps the GPU/battery cool
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: mobile ? 640 : 1280 }, height: { ideal: mobile ? 480 : 720 }, frameRate: { ideal: 30, max: 30 } }, audio: false });
  video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.srcObject = stream;
  await video.play();
  await new Promise(r => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
  return video;
}
export function stopCamera() { if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; video = null; }
export const cameraOn = () => !!stream;

let lastTs = 0;
export function detectVideo(pl, v, wantMask = false) {
  const ts = Math.max(performance.now(), lastTs + 1); lastTs = ts;
  return unpack(pl.detectForVideo(v, ts), wantMask);
}

export function mirrorLm(lm) { return lm.map(p => ({ ...p, x: 1 - p.x })); }
export function smoothLm(prev, next, a = .55) {
  if (!prev) return next;
  return next.map((p, i) => ({ ...p, x: prev[i].x + (p.x - prev[i].x) * a, y: prev[i].y + (p.y - prev[i].y) * a, z: prev[i].z + (p.z - prev[i].z) * a }));
}

// Client side of the GPU bridge: submit a job, poll progress, fetch the result.
// The server decides which GPU runs it (free Hugging Face Spaces for testing, your own GPU later).

export async function gpuStatus() {
  try { const r = await fetch('/api/gpu/status'); return await r.json(); } catch { return { ok: false }; }
}

export async function runGpuJob(path, body, onProgress = () => {}) {
  let r;
  try { r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw new Error('The DreamRoom server is not running (python3 server.py).'); }
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'Could not start the GPU job');
  const id = j.job;
  for (;;) {
    await new Promise(res => setTimeout(res, 1500));
    const s = await (await fetch(`/api/gpu/job/${id}`)).json();
    if (!s.ok) throw new Error(s.error || 'GPU job lost');
    onProgress(s.progress, s.seconds);
    if (s.state === 'error') throw new Error(s.error);
    if (s.state === 'done') {
      const res = await fetch(`/api/gpu/job/${id}/result`);
      return await res.blob();
    }
  }
}

/** Canvas or image -> data URL, scaled to fit `max` px. */
export function toDataUrl(src, max = 1024, type = 'image/jpeg', bg = null) {
  const w = src.naturalWidth || src.videoWidth || src.width, h = src.naturalHeight || src.videoHeight || src.height;
  const s = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  const x = c.getContext('2d');
  if (bg) { x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height); }
  x.drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL(type, .92);
}

/** Garment cut-out centred on white with a margin: what try-on models expect. */
export function garmentOnWhite(src, W = 768, H = 1024) {
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height, s = Math.min(W * .86 / w, H * .86 / h);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  x.drawImage(src, (W - w * s) / 2, (H - h * s) / 2, w * s, h * s);
  return c.toDataURL('image/png');
}

"""GPU bridge: runs the heavy AI jobs (photoreal try-on, image-to-3D) on a GPU provider.

Testing:   free Hugging Face Spaces (ZeroGPU), called over Gradio's HTTP queue API.
Production: point PROVIDERS at your own rented GPU worker; the app-facing contract
            (/api/gpu/tryon, /api/gpu/garment3d) stays the same.

Standard library only. Set HF_TOKEN (a free Hugging Face access token) in the environment
to get your own GPU quota instead of the small anonymous one.
"""
import json
import mimetypes
import os
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

def _load_token():
    """HF_TOKEN env var, or a local .hf_token file next to this script (never committed or sent anywhere but Hugging Face)."""
    tok = os.environ.get("HF_TOKEN", "").strip()
    if not tok:
        f = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".hf_token")
        if os.path.exists(f):
            tok = open(f).read().strip()
    return tok


HF_TOKEN = _load_token()

# Which model runs each job. Swap "space" for your own worker URL in production.
PROVIDERS = {
    "tryon": {"kind": "gradio", "space": "https://franciszzj-leffa.hf.space", "api": "/leffa_predict_vt"},
    "garment3d": {"kind": "gradio", "space": "https://trellis-community-trellis.hf.space", "api": "/generate_and_extract_glb",
                  "session_api": "/start_session"},
}


class GpuError(Exception):
    pass


def _headers(extra=None):
    h = {"User-Agent": "DreamRoom/1.0"}
    if HF_TOKEN:
        h["Authorization"] = f"Bearer {HF_TOKEN}"
    if extra:
        h.update(extra)
    return h


def _req(url, data=None, headers=None, timeout=60, method=None):
    req = urllib.request.Request(url, data=data, headers=_headers(headers), method=method)
    try:
        return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        body = e.read()[:400].decode("utf-8", "replace")
        raise GpuError(f"GPU provider answered HTTP {e.code}: {body}") from None
    except urllib.error.URLError as e:
        raise GpuError(f"Could not reach the GPU provider: {e.reason}") from None


class GradioSpace:
    """Minimal Gradio (v4/v5) client: upload files, run an endpoint through the queue, download results."""

    def __init__(self, base):
        self.base = base.rstrip("/")
        self._cfg = None

    def config(self):
        if self._cfg is None:
            with _req(self.base + "/config", timeout=30) as r:
                self._cfg = json.load(r)
        return self._cfg

    def fn_index(self, api_name):
        name = api_name.lstrip("/")
        for i, dep in enumerate(self.config().get("dependencies", [])):
            if dep.get("api_name") == name:
                return dep.get("id", i), dep
        raise GpuError(f"Endpoint {api_name} not found on {self.base}")

    def upload(self, blob, filename, mime=None):
        boundary = "----dreamroom" + uuid.uuid4().hex
        mime = mime or mimetypes.guess_type(filename)[0] or "application/octet-stream"
        body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{filename}\"\r\n"
                f"Content-Type: {mime}\r\n\r\n").encode() + blob + f"\r\n--{boundary}--\r\n".encode()
        with _req(self.base + "/gradio_api/upload", data=body, timeout=120,
                  headers={"Content-Type": f"multipart/form-data; boundary={boundary}"}) as r:
            paths = json.load(r)
        return {"path": paths[0], "orig_name": filename, "mime_type": mime, "size": len(blob), "meta": {"_type": "gradio.FileData"}}

    def run(self, api_name, data, session_hash=None, timeout=420, on_progress=None):
        session_hash = session_hash or uuid.uuid4().hex[:11]
        idx, dep = self.fn_index(api_name)
        payload = {"data": data, "fn_index": idx, "session_hash": session_hash, "event_data": None,
                   "trigger_id": (dep.get("targets") or [[None]])[0][0] if dep.get("targets") else None}
        with _req(self.base + "/gradio_api/queue/join", data=json.dumps(payload).encode(), timeout=60,
                  headers={"Content-Type": "application/json"}) as r:
            json.load(r)
        url = self.base + "/gradio_api/queue/data?" + urllib.parse.urlencode({"session_hash": session_hash})
        deadline = time.time() + timeout
        with _req(url, headers={"Accept": "text/event-stream"}, timeout=timeout) as r:
            for raw in r:
                if time.time() > deadline:
                    raise GpuError("The GPU job timed out")
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                msg = json.loads(line[5:].strip())
                kind = msg.get("msg")
                if kind == "estimation" and on_progress:
                    on_progress(f"In the GPU queue (position {msg.get('rank', 0) + 1})")
                elif kind == "process_starts" and on_progress:
                    on_progress("Running on GPU")
                elif kind == "progress" and on_progress:
                    pd = (msg.get("progress_data") or [{}])[0] or {}
                    if pd.get("index") is not None and pd.get("length"):
                        on_progress(f"Running on GPU ({pd['index']}/{pd['length']})")
                elif kind == "process_completed":
                    out = msg.get("output") or {}
                    if not msg.get("success", False):
                        err = out.get("error") or msg.get("title") or msg.get("message") or ("the model reported an error: " + json.dumps(msg)[:300])
                        if "quota" in str(err).lower():
                            if not HF_TOKEN:
                                err += " (shared anonymous quota: add a free HF_TOKEN for your own daily quota)"
                            elif "subscribe" in str(err).lower():  # trim Hugging Face's upsell link, keep the reset time
                                err = str(err).split(" Subscribe")[0]
                        raise GpuError(str(err))
                    return out.get("data", []), session_hash
                elif kind == "close_stream":
                    break
        raise GpuError("The GPU job ended without a result")

    def download(self, fileobj):
        if isinstance(fileobj, dict) and "video" in fileobj:
            fileobj = fileobj["video"]
        if isinstance(fileobj, str):
            url = self.base + "/gradio_api/file=" + fileobj
        else:
            url = fileobj.get("url") or (self.base + "/gradio_api/file=" + fileobj["path"])
        with _req(url, timeout=180) as r:
            return r.read(), r.headers.get_content_type()


_spaces = {}


def _space(job):
    p = PROVIDERS[job]
    if p["kind"] != "gradio":
        raise GpuError("Only Gradio providers are wired up in this build")
    if p["space"] not in _spaces:
        _spaces[p["space"]] = GradioSpace(p["space"])
    return _spaces[p["space"]], p


# ------------------------------------------------------------------ jobs
def tryon(person_jpg, garment_png, garment_type="upper_body", steps=30, on_progress=None):
    steps = max(30, int(steps))  # Leffa enforces 30-100 steps
    """Photoreal try-on. garment_type: upper_body | lower_body | dresses. Returns (image bytes, mime)."""
    sp, p = _space("tryon")
    if on_progress:
        on_progress("Uploading photos to the GPU")
    src = sp.upload(person_jpg, "person.jpg", "image/jpeg")
    ref = sp.upload(garment_png, "garment.png", "image/png")
    model = "viton_hd" if garment_type == "upper_body" else "dress_code"
    data, _ = sp.run(p["api"], [src, ref, False, steps, 2.5, 42, model, garment_type, False], on_progress=on_progress)
    if not data or not data[0]:
        raise GpuError("The try-on model returned no image")
    return sp.download(data[0])


def garment3d(images, on_progress=None):
    """Image(s) of one garment (front first, then back/side) -> textured GLB bytes."""
    sp, p = _space("garment3d")
    if on_progress:
        on_progress("Uploading garment views to the GPU")
    files = [sp.upload(b, f"view{i}.png", "image/png") for i, b in enumerate(images)]
    session = uuid.uuid4().hex[:11]
    try:
        sp.run(p["session_api"], [], session_hash=session, timeout=60)
    except GpuError:
        pass  # some deployments create the session lazily
    # same as the Space's own UI: background removal + centring before generation
    prepped = []
    for f in files:
        out, _ = sp.run("/preprocess_image", [f], session_hash=session, timeout=120)
        prepped.append(out[0] if out and out[0] else f)
    files = prepped
    multi = [{"image": f, "caption": None} for f in files]
    is_multi = len(files) > 1
    # inputs: image, gallery, (hidden) multi-image flag, seed, 2x guidance/steps, algorithm, simplify, texture size
    data, _ = sp.run(p["api"], [files[0], multi if is_multi else [], is_multi, 0, 7.5, 12, 3.0, 12,
                                "stochastic", 0.9, 2048], session_hash=session, on_progress=on_progress)
    glb = next((d for d in data[2:] if d and str(d.get("path", d) if isinstance(d, dict) else d).endswith(".glb")), None) or (data[2] if len(data) > 2 else None)
    if not glb:
        raise GpuError("The 3D model returned no GLB file")
    return sp.download(glb)

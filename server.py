#!/usr/bin/env python3
"""DreamRoom local server.

Serves the web app and a tiny link-import proxy so the browser can read product
pages (Myntra, AJIO, any store) and product images without CORS problems.
Standard library only - nothing to install, nothing to pay for.

    python3 server.py            # then open http://127.0.0.1:5173
"""
import base64
import html
import threading
import uuid
import http.server
import ipaddress
import json
import os
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request

HOST = "127.0.0.1"
PORT = int(os.environ.get("PORT", "5173"))
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")
BLOCKED_HINT = ("Many stores (Myntra, AJIO, ...) block automated fetches. "
                "Save the product image on your phone/computer and upload it instead - it works the same.")


def check_public(url):
    """Only allow http(s) URLs that resolve to public internet addresses."""
    p = urllib.parse.urlparse(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise ValueError("Only http(s) links are supported")
    port = p.port or (443 if p.scheme == "https" else 80)
    for info in socket.getaddrinfo(p.hostname, port):
        if not ipaddress.ip_address(info[4][0]).is_global:
            raise ValueError("That address is not allowed")
    return url


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_public(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


OPENER = urllib.request.build_opener(SafeRedirect)


def fetch(url, limit, accept):
    req = urllib.request.Request(check_public(url), headers={
        "User-Agent": UA, "Accept": accept, "Accept-Language": "en-IN,en;q=0.9"})
    with OPENER.open(req, timeout=15) as r:
        data = r.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Response too large")
        return data, r.headers.get_content_type(), r.headers.get_content_charset() or "utf-8", r.geturl()


# ---------------------------------------------------------------- parsing
META_RE = re.compile(r"<meta\s[^>]*>", re.I)
ATTR_RE = re.compile(r'([a-zA-Z:_-]+)\s*=\s*("([^"]*)"|\'([^\']*)\')')
LD_RE = re.compile(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', re.I | re.S)
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)
STATE_RES = [re.compile(r"window\.__myx\s*=\s*(\{.*?\})\s*;?\s*</script>", re.S),
             re.compile(r"window\.__PRELOADED_STATE__\s*=\s*(\{.*?\})\s*;?\s*</script>", re.S)]
IMG_EXT = re.compile(r"\.(jpe?g|png|webp)(\?|$)", re.I)


def parse_meta(text):
    out = {}
    for tag in META_RE.findall(text):
        attrs = {m.group(1).lower(): html.unescape(m.group(3) if m.group(3) is not None else m.group(4))
                 for m in ATTR_RE.finditer(tag)}
        key = attrs.get("property") or attrs.get("name") or attrs.get("itemprop")
        if key and "content" in attrs:
            out.setdefault(key.lower(), attrs["content"])
    return out


def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)


def as_list(v):
    return v if isinstance(v, list) else ([] if v is None else [v])


def img_urls(v):
    out = []
    for x in as_list(v):
        if isinstance(x, str):
            out.append(x)
        elif isinstance(x, dict):
            u = x.get("url") or x.get("contentUrl") or x.get("src") or x.get("imageURL")
            if isinstance(u, str):
                out.append(u)
    return out


def extract_product(text, base):
    info = {"title": None, "brand": None, "price": None, "currency": None,
            "description": None, "color": None, "material": None, "images": []}

    # 1. schema.org Product in JSON-LD (most stores)
    for blob in LD_RE.findall(text):
        try:
            data = json.loads(blob.strip())
        except Exception:
            continue
        for node in walk(data):
            types = [t.lower() for t in as_list(node.get("@type")) if isinstance(t, str)]
            if "product" not in types and "productgroup" not in types:
                continue
            info["title"] = info["title"] or node.get("name")
            b = node.get("brand")
            b = b.get("name") if isinstance(b, dict) else b
            info["brand"] = info["brand"] or (b if isinstance(b, str) else None)
            info["description"] = info["description"] or node.get("description")
            info["color"] = info["color"] or node.get("color")
            info["material"] = info["material"] or node.get("material")
            info["images"] += img_urls(node.get("image"))
            for off in as_list(node.get("offers")):
                if isinstance(off, dict) and not info["price"]:
                    price = off.get("price") or off.get("lowPrice")
                    if price:
                        info["price"], info["currency"] = price, off.get("priceCurrency")

    # 2. embedded app state (Myntra / AJIO style), best effort
    for rx in STATE_RES:
        m = rx.search(text)
        if not m:
            continue
        try:
            state = json.loads(m.group(1))
        except Exception:
            continue
        pdp = state.get("pdpData") if isinstance(state, dict) else None
        if isinstance(pdp, dict):
            info["title"] = info["title"] or pdp.get("name")
            b = pdp.get("brand")
            info["brand"] = info["brand"] or (b.get("name") if isinstance(b, dict) else b)
            pr = pdp.get("price")
            if isinstance(pr, dict) and not info["price"]:
                info["price"], info["currency"] = pr.get("discounted") or pr.get("mrp"), "INR"
            media = pdp.get("media") if isinstance(pdp.get("media"), dict) else {}
            for alb in as_list(media.get("albums")):
                for im in as_list(alb.get("images") if isinstance(alb, dict) else None):
                    if isinstance(im, dict):
                        u = im.get("imageURL") or im.get("secureSrc") or im.get("src")
                        if isinstance(u, str):
                            info["images"].append(u.replace("($height)", "1080").replace("($width)", "810")
                                                  .replace("($qualityPercentage)", "90"))
        for node in walk(state):
            for k in ("imageURL", "url", "src"):
                v = node.get(k)
                if isinstance(v, str) and IMG_EXT.search(v) and len(info["images"]) < 30:
                    info["images"].append(v)

    # 3. OpenGraph / meta fallbacks
    meta = parse_meta(text)
    info["title"] = info["title"] or meta.get("og:title") or meta.get("twitter:title")
    if not info["title"]:
        t = TITLE_RE.search(text)
        info["title"] = html.unescape(t.group(1).strip()) if t else None
    info["brand"] = info["brand"] or meta.get("product:brand") or meta.get("og:brand")
    info["price"] = info["price"] or meta.get("product:price:amount") or meta.get("og:price:amount")
    info["currency"] = info["currency"] or meta.get("product:price:currency") or meta.get("og:price:currency")
    info["description"] = info["description"] or meta.get("og:description") or meta.get("description")
    for k in ("og:image:secure_url", "og:image", "twitter:image", "image"):
        if meta.get(k):
            info["images"].append(meta[k])

    # the same photo often appears several times at different sizes / CDN params: keep one per file
    seen, imgs = set(), []
    for u in info["images"]:
        u = urllib.parse.urljoin(base, u.strip())
        if u.startswith("//"):
            u = "https:" + u
        key = os.path.basename(urllib.parse.urlparse(u).path).lower()
        if u.startswith("http") and "($" not in u and key not in seen:
            seen.add(key)
            imgs.append(u.replace("http://", "https://", 1))
    info["images"] = imgs[:16]
    if isinstance(info["description"], str):
        info["description"] = html.unescape(re.sub(r"<[^>]+>", " ", info["description"]))[:600]
    return info


# ---------------------------------------------------------------- GPU jobs
import time  # noqa: E402
import gpu_bridge  # noqa: E402

JOBS = {}


def start_job(fn):
    jid = uuid.uuid4().hex[:12]
    JOBS[jid] = {"state": "running", "progress": "Starting", "error": None, "result": None, "t0": time.time()}

    def prog(msg):
        JOBS[jid]["progress"] = msg

    def work():
        try:
            JOBS[jid]["result"] = fn(prog)
            JOBS[jid]["state"] = "done"
        except Exception as e:  # noqa: BLE001
            JOBS[jid]["state"], JOBS[jid]["error"] = "error", str(e)
    threading.Thread(target=work, daemon=True).start()
    # forget old jobs
    for k in [k for k, v in JOBS.items() if time.time() - v["t0"] > 3600]:
        JOBS.pop(k, None)
    return jid


def run_tryon(person, garments, prog):
    """Apply each garment in turn (bottoms first so tops sit over them)."""
    order = {"lower_body": 0, "dresses": 1, "upper_body": 2}
    img, mime = person, "image/jpeg"
    for i, (g, kind) in enumerate(sorted(garments, key=lambda x: order.get(x[1], 2))):
        step = f"Garment {i + 1}/{len(garments)}: " if len(garments) > 1 else ""
        img, mime = gpu_bridge.tryon(img, g, kind, on_progress=lambda m: prog(step + m))
    return img, mime


# ---------------------------------------------------------------- server
class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("[dreamroom] " + (fmt % args) + "\n")

    def send_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # ------------------------------------------------ GPU jobs (photoreal try-on, AI 3D garments)
    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        if u.path not in ("/api/gpu/tryon", "/api/gpu/garment3d"):
            return self.send_json(404, {"ok": False, "error": "Not found"})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n > 40_000_000:
                raise ValueError("Upload too large")
            body = json.loads(self.rfile.read(n) or b"{}")
            dec = lambda d: base64.b64decode(d.split(",", 1)[-1])
            if u.path == "/api/gpu/tryon":
                person, garments = dec(body["person"]), [(dec(g["image"]), g.get("type", "upper_body")) for g in body["garments"]]
                job = start_job(lambda prog: run_tryon(person, garments, prog))
            else:
                views = [dec(v) for v in body["views"]][:4]
                job = start_job(lambda prog: gpu_bridge.garment3d(views, on_progress=prog))
            return self.send_json(200, {"ok": True, "job": job})
        except Exception as e:  # noqa: BLE001
            return self.send_json(400, {"ok": False, "error": str(e)})

    def api_job(self, job_id, want_result):
        j = JOBS.get(job_id)
        if not j:
            return self.send_json(404, {"ok": False, "error": "Unknown job"})
        if want_result:
            if j["state"] != "done":
                return self.send_json(409, {"ok": False, "error": "Not ready"})
            data, mime = j["result"]
            self.send_response(200)
            self.send_header("Content-Type", mime or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return None
        return self.send_json(200, {"ok": True, "state": j["state"], "progress": j["progress"], "error": j["error"],
                                    "seconds": round(time.time() - j["t0"])})

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/api/gpu/status":
            return self.send_json(200, {"ok": True, "token": bool(gpu_bridge.HF_TOKEN), "providers": {k: v["space"] for k, v in gpu_bridge.PROVIDERS.items()}})
        if u.path.startswith("/api/gpu/job/"):
            parts = u.path.split("/")
            return self.api_job(parts[4], len(parts) > 5 and parts[5] == "result")
        if u.path == "/api/import":
            return self.api_import(q.get("url", [""])[0])
        if u.path == "/api/img":
            return self.api_img(q.get("url", [""])[0])
        return super().do_GET()

    def api_import(self, url):
        try:
            data, ctype, charset, final = fetch(url, 8_000_000, "text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5")
            if ctype.startswith("image/"):
                name = os.path.basename(urllib.parse.urlparse(final).path) or "image"
                return self.send_json(200, {"ok": True, "kind": "image", "url": final, "title": name, "images": [final]})
            info = extract_product(data.decode(charset, errors="replace"), final)
            if not info["images"]:
                return self.send_json(422, {"ok": False, "error": "No product images found on that page. " + BLOCKED_HINT})
            return self.send_json(200, {"ok": True, "kind": "page", "url": final, **info})
        except urllib.error.HTTPError as e:
            return self.send_json(502, {"ok": False, "error": f"The site answered HTTP {e.code}. " + BLOCKED_HINT})
        except Exception as e:  # noqa: BLE001 - surface any failure to the UI
            return self.send_json(400, {"ok": False, "error": f"{e}. " + BLOCKED_HINT})

    def api_img(self, url):
        try:
            data, ctype, _, _ = fetch(url, 15_000_000, "image/avif,image/webp,image/*,*/*;q=0.5")
            if not ctype.startswith("image/"):
                raise ValueError("That link is not an image")
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except Exception as e:  # noqa: BLE001
            self.send_json(400, {"ok": False, "error": str(e)})


def lan_ip():
    """Best-effort local Wi-Fi address (no traffic is sent)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def ensure_cert(ip):
    """Self-signed certificate for phone testing on your own Wi-Fi (made locally with openssl)."""
    import subprocess
    d = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".certs")
    os.makedirs(d, exist_ok=True)
    cert, key, tag = os.path.join(d, "cert.pem"), os.path.join(d, "key.pem"), os.path.join(d, "ip.txt")
    if not (os.path.exists(cert) and os.path.exists(tag) and open(tag).read() == ip):
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365",
                        "-keyout", key, "-out", cert, "-subj", "/CN=DreamRoom local",
                        "-addext", f"subjectAltName=IP:{ip},IP:127.0.0.1,DNS:localhost"],
                       check=True, capture_output=True)
        open(tag, "w").write(ip)
    return cert, key


if __name__ == "__main__":
    import ssl
    https = "--https" in sys.argv
    host = "0.0.0.0" if https else HOST          # HTTPS mode is for phones on the same Wi-Fi
    port = int(os.environ.get("PORT", "5443" if https else str(PORT)))
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    with http.server.ThreadingHTTPServer((host, port), Handler) as srv:
        if https:
            ip = lan_ip()
            cert, key = ensure_cert(ip)
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(cert, key)
            srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
            print(f"DreamRoom (phone mode) -> open https://{ip}:{port} on your phone (same Wi-Fi)")
            print("Your phone will warn that the certificate is self-signed: choose Advanced -> Proceed / Visit website.")
        else:
            print(f"DreamRoom is running -> http://{host}:{port}")
        srv.serve_forever()

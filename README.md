# DreamRoom: virtual dream dressing room

A virtual fitting room. Measuring, fitting, 3D and live try-on run on your device. The two heavy AI features (photoreal render and AI 3D garments) run on a GPU: free Hugging Face Spaces for testing, your own GPU for production.

## Run it

```bash
python3 server.py
```

Open http://127.0.0.1:5173.

### On your phone (same Wi-Fi)

Browsers only allow the camera on `localhost` or `https`, so phone mode serves HTTPS on your local network:

```bash
python3 server.py --https
```

It prints an address like `https://192.168.x.x:5443`. Open that on your phone. The certificate is self-signed (made locally in `.certs/`), so the phone shows a warning once:

- **Android / Chrome:** tap *Advanced*, then *Proceed*.
- **iPhone / Safari:** tap *Show Details*, then *visit this website*, then *Visit Website*.

Nothing is exposed to the internet; only devices on your Wi-Fi can reach it. To reach it from anywhere instead, use a tunnel such as `cloudflared tunnel --url http://127.0.0.1:5173`.

## Free GPU setup (photoreal render + AI 3D)

The GPU features call free Hugging Face Spaces (ZeroGPU). Without a token you share a small anonymous quota (a few minutes a day per network), which runs out after a handful of renders. With a **free** token you get your own daily quota.

1. Create a free account at huggingface.co, then go to *Settings → Access Tokens → Create new token* (type **Read** is enough).
2. Save it in a file named `.hf_token` in this folder (one line, just the token), or start the server with `HF_TOKEN=... python3 server.py`.
3. Restart the server. `http://127.0.0.1:5173/api/gpu/status` shows `"token": true`.

`.hf_token` is in `.gitignore` and is only ever sent to Hugging Face.

| Job | Model (Space) | Typical time | GPU time reserved |
|---|---|---|---|
| Photoreal try-on (`/api/gpu/tryon`) | Leffa (`franciszzj/Leffa`) | ~20 s | 180 s per render |
| AI 3D garment (`/api/gpu/garment3d`) | TRELLIS (`trellis-community/TRELLIS`) | 1–3 min | ~120 s |

ZeroGPU charges the time a Space *reserves*, not the time it runs. A free account's daily quota is a few minutes, so in practice that is one AI 3D model plus one or two photoreal renders a day. When it runs out, the app shows the reset time and keeps any finished results. A Hugging Face PRO account (40 min a day) or your own GPU removes the limit.

### Moving to a rented GPU later

Everything model-specific lives in `gpu_bridge.py`. The app only knows two endpoints (`POST /api/gpu/tryon`, `POST /api/gpu/garment3d`, then poll `/api/gpu/job/<id>`). For production, run the same models (Leffa / IDM-VTON / CatVTON for try-on; TRELLIS / Hunyuan3D-2 for 3D) on your GPU behind a small HTTP worker, and point `PROVIDERS` at it. Nothing in the app changes. Check each model's licence first: several are research or non-commercial.

## What's in v1

| Area | What it does |
|---|---|
| **Atelier** | Catalogue with brands, search and filters. Each card shows your recommended size and fit match %. |
| **Product page** | Colour and size switching rendered live on your digital twin, a fit heatmap, a size chart against your body, fabric close-up, care and impact info. |
| **Body Scan** | Webcam or full-body photo → MediaPipe Pose (33 points) → shoulder, chest, waist, hip, torso, inseam, arm and thigh, calibrated by your height and body build. Also reports scan quality, body shape and shoulder tilt. All values are editable. |
| **Digital twin** | An avatar proportioned from your measurements. |
| **Mirror** | Mix a top and bottom (or a dress) on your twin, on the **live camera** (clothes track your body in real time), or on **your own photo**. Includes a fit heatmap, body HUD, size and colour switching, a fit report and look capture. |
| **Live 3D try-on** | Mirror → Live camera / My photo (`public/js/ar.js`). Every camera frame, the full 3D garment is re-posed onto your tracked body: the torso turns with you (sides when you turn, the back when you turn around), and sleeves and legs follow your real limbs. An invisible depth-only copy of your body hides whatever is behind you or behind your arms. The AI body outline auto-scales shoulders, chest, waist, hip, arms and legs to your real size, re-measured a few times a second. Tracking is smoothed so it doesn't jitter. Phones get the lite pose model, 640×480 capture and a smaller render size. |
| **3D studio** | A 3D body built from your measurements, plus 3D garments you can rotate 360°, zoom and pan. Catalogue garments are shaped from their size charts. Imported garments get their shape from the photo's silhouette and are wrapped in the **front photo and the back photo**. The back view is auto-detected among a store listing's images or multi-photo uploads, or you can add it by hand. If there's no back photo, the back is inferred from the front colours. Includes a fit heatmap with 3D labels, measurement rings, a garment-only (ghost mannequin) view, and snapshots. Available in Mirror → 3D studio, in the Import lab, and from "View in 3D" on product pages. |
| **Photoreal render** (step 1) | Fitting room → Photo or Live → *Photoreal render*. Your photo (or a frozen camera frame) plus the garment go to a diffusion try-on model on the GPU, which returns a photoreal image keeping prints, logos, buttons and texture. Outfits are applied bottoms first, then tops. Includes a before/after slider, download and save. |
| **AI 3D garments** (step 2) | Import lab → *Generate AI 3D model*. Front and back photos go to an image-to-3D model (TRELLIS), which returns a GLB with real geometry. The original photos are then re-projected onto it (`glbgarment.js`) so prints stay photo-sharp, and every vertex is bound to the body skeleton, so the same model fits the 3D studio and follows you in the live try-on. Saved in your wardrobe. |
| **Cloth drape** (step 3) | `cloth.js`: XPBD cloth simulation. Each garment hangs from its shoulders or waistband under gravity, collides with the body and limbs, and settles into a real drape (hem fall, folds, cling). It runs once per outfit (about 0.2–0.5 s per garment), and the live try-on keeps the folds as you move. |
| **Body shape** (step 4) | `bodyshape.js`: the scan reads your silhouette from the front (width) and the side (depth) every 3 cm from crotch to shoulders, and the 3D body uses that exact outline. The camera scan asks you to turn sideways after the front pass; the photo scan has *Add side photo*. Chest, waist and hip are recalculated from the outline. |
| **Straighten pose** (accuracy) | `mannequin.js`: product photos are rarely straight-on, with hands in pockets, a stride or a turned torso. The importer "un-poses" the garment onto a reference A-pose rendered from our own 3D body, where every joint's position and depth is known exactly. Sleeves and trouser legs are pulled straight along the skeleton. Fabric hidden behind an arm is taken from the mirror-image side. A sleeve hidden by a bent elbow is replaced by the visible sleeve, mirrored. The clean front and back views then feed the 3D studio, the AI 3D model (cleaner input, better mesh) and the skeleton binding. It runs on the device in about 0.1 s and can be switched off in the Import lab. |
| **Exact photo alignment on AI 3D** | `glbgarment.js`: the AI mesh's outline always drifts a little from the photo. The mesh is rasterised front-on and compared with the photo cut-out row by row, and a smooth correction field reshapes it so its front outline *is* the photo's outline (depth stays the AI's). The back photo gets its own alignment. Real photo pixels then land exactly where they belong: logo, zip, piping, seams. The photo covers every surface turned even slightly towards the camera, the AI texture fills only the true sides, and part of the photo colour is used as base light so the fabric keeps its real colour in the dark studio. |
| **Full-resolution, de-lit textures** | Imports keep up to 2048 px, and the straightened view keeps the photo's own pixel density. Before a photo is wrapped onto a 3D garment, its studio lighting is divided out (`texture.js`), so the 3D scene relights it instead of doubling the shadows. Prints, logos, piping and weave are untouched. |
| **360° photoreal** (step 5) | Fitting room → *360° photoreal*. Live: turn slowly in front of the camera and the squarest frame at each quarter turn (front, side, back, side) is grabbed from the body's yaw. Photo: add photos of you from other angles, and each is sorted to its side automatically. Every side is dressed by the GPU try-on model, using the garment's back photo for your back. Then drag to turn around yourself. Finished sides are kept if the quota runs out. |
| **Import** | Phone photos and screenshots (drag, drop or paste), image URLs, and store links (Myntra, AJIO, any store with schema.org / OpenGraph data). Worn photos → AI clothes segmentation. Flat-lays → background removal. The garment is then mesh-warped onto your body. |

## How it works

- `public/js/vision.js`: MediaPipe Tasks (pose + multiclass segmentation), loaded free from a CDN and run on the GPU in the browser.
- `public/js/measure.js`: the fit engine. It turns scans into body measurements using scale-free ratios plus height calibration plus anthropometric priors, and builds graded size charts, per-zone ease, verdicts (tight / snug / ideal / loose) and size recommendations.
- `public/js/render.js`: the drape engine. It builds a body frame from landmarks, draws procedural garments that follow shoulders, torso, arms and legs and widen or tighten with ease, applies fabric textures, shading and folds, and warps imported photos onto the body with a triangle mesh.
- `public/js/importer.js`: garment extraction (segmentation or flood-fill background removal) plus flat-lay templates.
- `public/js/mannequin.js`: the reference A-pose mannequin (rendered from the 3D body, joints known exactly) and the "straighten pose" warp.
- `public/js/texture.js`: removes a photo's own lighting before it is used as a 3D texture.
- `public/js/glbgarment.js`: loads AI 3D garments, re-projects the photos onto them and binds them to the skeleton.
- `server.py`: static server plus a link-import proxy (standard library only, with an SSRF guard).

## Honest limits of v1 (and the path past them)

1. **Photoreal is a still image.** The photoreal render is near pixel-perfect but takes seconds, so it can't run live. Live and 3D views use the real-time engine (geometric garments, or AI 3D models with re-projected photos).
2. **AI 3D only knows what the photos show.** Sides and hidden details are generated by the AI. The straightened front and back views make the input as clean as photos allow, but fabric no photo shows (under an arm in every view, the inside of a hood) is still inferred. For 100% accuracy, use the brand's own CLO3D / Browzwear files.
3. **Measurement accuracy.** Clothes you're wearing add to the silhouette. Scan in fitted clothes; the side view removes most of the depth guesswork.
4. **"All brands".** The catalogue here is demo data with fictional brands. Real catalogues come from affiliate / product-feed programmes (Myntra, AJIO, Amazon, Flipkart, Cuelinks, EarnKaro, brand Shopify feeds). These need partner sign-up and are also how a free app earns money.
5. **Store links.** Many stores block automated fetches. The importer reads schema.org / OpenGraph / embedded state when it can and otherwise tells the user to upload the image, which works the same.
6. **Imported garments have no size chart**, so they are mapped proportionally. A fit slider simulates sizing up or down.

## Next steps

- Native app (React Native / Expo) using the same engine, with on-device ML Kit pose.
- Move GPU jobs to a rented GPU (see above) and cache AI 3D garments per product.
- Saved multiple profiles (family).
- Brand feed ingestion with real size charts per brand.
- Share looks and wishlists, and price-drop alerts.

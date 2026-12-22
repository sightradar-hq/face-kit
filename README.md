# face-kit

**On-device face detection, landmarks, blur, selfie quality checks, face embeddings and photo metadata stripping for the browser.** Runs in a Web Worker on WASM or WebGPU. Models are licence-checked and self-hosted. MIT.

```sh
npm install https://github.com/sightradar-hq/face-kit/releases/download/v0.1.9/sightradar-face-kit-0.1.9.tgz
npx face-kit-assets public/face-kit   # copies WASM + models into your public folder
```

The package is not on the npm registry yet, so install it from its GitHub release as above. It works with Vite, webpack and Next.js without extra settings (webpack prints one harmless "critical dependency" warning from MediaPipe).

face-kit is a maintained alternative to [face-api.js](https://github.com/justadudewhohacks/face-api.js) (last release 2020, built on TensorFlow.js 1.x). It covers the same everyday jobs (find faces, get landmarks, blur them, compare two faces) with current runtimes ([ONNX Runtime Web](https://onnxruntime.ai/) and [MediaPipe Tasks](https://ai.google.dev/edge/mediapipe/solutions/vision/face_detector)), and every model it ships has a permissive licence you can check in [MODELS.md](MODELS.md).

- **Photos stay on the device.** Nothing is uploaded. All files load from your own origin, never a third-party CDN. A built-in network guard also blocks MediaPipe's usage logging to Google (see [Network guard](#network-guard)). Open DevTools → Network while it runs: no upload.
- **Finds small faces in group photos.** YuNet runs on overlapping tiles of large photos, BlazeFace full-range runs on the whole photo, and the boxes are merged with NMS.
- **One small API** for detection, 478-point landmarks, head pose, blendshapes, selfie quality, 128-d embeddings, blur/pixelate, and EXIF/GPS/XMP removal.
- **Works in a Web Worker** (module or classic), on the main thread, and in extension offscreen documents.

| Job | face-kit | face-api.js |
|---|---|---|
| Face detection | YuNet (tiled) + BlazeFace full-range, merged | SSD MobileNet v1 / Tiny Face Detector |
| Landmarks | 478 points + iris + 52 blendshapes + pose matrix (MediaPipe FaceLandmarker) | 68 points |
| Face embedding | SFace, 128-d, int8 (OpenCV Zoo) | 128-d ResNet-34 |
| Blur / pixelate faces | `redact()` | not included |
| Selfie quality (size, sharpness, light, pose, eyes open) | `kit.quality()` | not included |
| Strip EXIF / GPS / XMP (lossless for JPEG, PNG, WebP) | `stripMetadata()` | not included |
| Runtime | ONNX Runtime Web 1.31 (WASM, WebGPU) + MediaPipe Tasks 1.5 | TensorFlow.js 1.7 |
| Maintained | yes | last release March 2020 |
| Age, gender, expression | no | yes |

## Quick start

### In a Web Worker (recommended)

```ts
// main.ts
import { createFaceKitWorker } from "sightradar-face-kit/client";

const kit = await createFaceKitWorker({ assetsBase: "/face-kit/", features: ["detect"] });
const faces = await kit.detect(fileFromInput);          // File or Blob, ImageBitmap, ImageData
// faces = [{ box: { x, y, w, h }, score, keypoints: [[x, y] x 5], source }]
```

`createFaceKitWorker` starts `/face-kit/face-kit.worker.js` (copied by `face-kit-assets`) as a module worker and gives you the same methods as promises. ImageBitmaps you pass are transferred to the worker; images, canvases and videos from the page are copied. `kit.dispose()` stops the worker, and calls still running reject.

### Your own worker

```ts
// face.worker.ts
import { createFaceKit } from "sightradar-face-kit";

const kit = await createFaceKit({
  assetsBase: "/face-kit/",
  features: ["detect", "landmarks"],   // loaded now; others load on first use
  backend: "auto",                     // "wasm" | "webgpu" ("auto" = WASM for now)
});

self.onmessage = async (e) => {
  const faces = await kit.detect(e.data, { minFacePx: 20, tiles: "auto" });
  self.postMessage(faces);
};
```

### Plain HTML, no bundler

```html
<script type="module">
  import { createFaceKit, redact } from "/face-kit/face-kit.js"; // copied by face-kit-assets
  const kit = await createFaceKit({ assetsBase: "/face-kit/" });
  const img = document.querySelector("img");
  const faces = await kit.detect(img);
  const canvas = document.querySelector("canvas");
  canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
  canvas.getContext("2d").drawImage(img, 0, 0);
  redact(canvas, faces, { style: "blur", pad: 0.2 });
</script>
```

See [examples/index.html](examples/index.html) for a full demo: detect, blur, landmarks, quality, compare and metadata strip.

## API

```ts
import { createFaceKit, redact, readMetadata, stripMetadata } from "sightradar-face-kit";

const kit = await createFaceKit({ assetsBase: "/face-kit/", features: ["detect", "landmarks", "embed"], backend: "auto" });

await kit.detect(img, { minFacePx: 20, tiles: "auto", minScore: 0.6 });  // => Face[]
await kit.landmarks(img, face?);  // => { points: [x, y, z][478], blendshapes, matrix, pose: { yaw, pitch, roll } } | null
await kit.quality(img);           // => { passed, checks, failed, tips, face }
await kit.embed(img, face);       // => Float32Array(128), L2-normalised
kit.similarity(a, b);             // => cosine similarity, -1..1
isSamePerson(a, b, 0.363);        // => boolean (threshold may be a string)
kit.DEFAULT_THRESHOLD;            // 0.363 (OpenCV's SFace value)
kit.backend;                      // "wasm" | "webgpu"
kit.dispose();

redact(canvas, faces, { style: "blur" | "pixelate" | "box", pad: 0.2, strength: "soft" }); // soft, face-shaped blur by default
await readMetadata(blob);   // => { format, gps?, camera?, date?, raw, hasMetadata }; format is "unknown" when it is not a photo
await stripMetadata(blob);  // => Blob without EXIF, GPS, XMP, IPTC; lossless for JPEG/PNG/WebP
```

`img` can be an `ImageBitmap`, `Blob`/`File`, `ImageData`, `HTMLImageElement`, `HTMLCanvasElement`, `OffscreenCanvas`, `HTMLVideoElement` or `VideoFrame`. Blobs are decoded with their EXIF orientation applied. All coordinates are pixels in the (oriented) original image.

### Option values

Every numeric option (`pad`, `strength`, `blocks`, `minFacePx`, `minScore`, `nmsIou`, `maxTiles`, quality thresholds, `numThreads`, strip `quality`, the `isSamePerson` threshold) also accepts a numeric string such as `"0.25"`, as WordPress localized scripts and HTML attributes pass them. Values are converted with `Number()` and clamped to a sane range (for example `pad` 0–2, `minScore` 0–1). A value that is not a number throws `TypeError: face-kit: option "pad" must be a number, got "abc"`. Boolean options (`tiles`, `blazeface`, `lossless`) accept `"false"`, `"0"`, `"no"` and `"off"` as false.

### `detect(img, options)`

| Option | Default | Meaning |
|---|---|---|
| `minFacePx` | `20` | Smallest face you care about, in original pixels. Smaller values add tiles (slower). |
| `tiles` | `"auto"` | `"auto"` adds YuNet tiles when the photo is large enough that `minFacePx` faces would be missed by one 640 px pass. `false` runs one pass. |
| `minScore` | `0.6` | Detector score cut-off. Lower finds more faces and more false boxes. **Use `0.5` when you hide faces:** a missed face is worse than one soft spot too many. |
| `blazeface` | `true` | Also run BlazeFace full-range and merge. |
| `maxTiles` | `36` | Upper bound on tiles; the tile scale drops to stay under it. |

Each `Face` has five keypoints in this order: right eye, left eye, nose tip, right mouth corner, left mouth corner (the person's right, which is on the image's left). Faces only BlazeFace found have `source: "blazeface"` and estimated mouth corners.

For privacy blurring, always let people add or remove boxes by hand. No detector finds every face.

### `redact(canvas, faces, options)`

By default a face gets a **soft blur in the shape of the face**: an oval turned with the head, equally strong all over, with colours that ease into the photo at the rim and no visible edge. On a turned head it reaches a little further, towards the ear, beard and hairline. The background stays sharp.

| Option | Default | Meaning |
|---|---|---|
| `style` | `"blur"` | `"pixelate"` uses square blocks, cut to the shape of the face; `"box"` is a solid box. |
| `strength` | `"soft"` | How the blur looks: `"soft"` looks natural, `"strong"` is smoother and more even. It also sets the size of the pixel blocks: **use `"strong"` with `style: "pixelate"`**, it gives the larger blocks. (`"light"` and `"medium"` are old names for `"soft"`.) Or a number: the blur's standard deviation as a share of the face's short side; smaller numbers blur less. |
| `even` | from `strength` | How far the blur of a face is mixed towards one even skin tone, `0` to `1`: `0.25` for soft, `0.75` for strong. |
| `pad` | `0.2` | Reach: fully covered to `1 + pad/2` (1.1) times the face, faded out by `1 + 1.5 pad` (1.3) times. |
| `margin` | `0` | Cover more: grows the face by this share of its size on every side. A face already gets a small margin, and a larger one on a turned head or when the eye positions are unknown (`turnMargin(face)` returns it); your margin is added to that. |
| `unit` | `1` | For tiny faces, the blur is at least 2.5 px and a block 4 px. When you show a photo small and export it larger, pass export width / preview width for the export. |
| `blocks` | from `strength` | Pixel blocks across the covered face. More blocks hide less. |
| `shape` | `"auto"` | A `Face` from `detect` gets the oval. A plain `{ x, y, w, h }` counts as an area drawn by hand and is covered to its corners, with a soft edge. `"face"` and `"area"` force one or the other; `"rect"` and `"ellipse"` have hard edges. |

`redact` is synchronous and draws in place. If a face cannot be covered (a box that is not a real box, or a canvas the browser will not let it read because it holds an image from another site) it throws; it never skips one. To use it without loading any model code: `import { redact } from "sightradar-face-kit/redact"`.

Every size is a share of the face, so a small preview and a full-size export of the same photo look the same. Pass the whole `Face`, not just its box, so the oval can follow the head's tilt. Boxes are in canvas pixels; a transform or blend mode left on the context is ignored. `faceOval(face)` returns the oval (`cx`, `cy`, `rx`, `ry`, `angle`) if you want to draw it.

**Which one to use?** The blur is made to look natural. It covers the face, but it is not made to withstand somebody who works hard to find out who it is. For a sensitive photo use the black box or pixel blocks:

```ts
redact(canvas, faces, { style: "box" });                            // keeps nothing of the covered area
redact(canvas, faces, { style: "pixelate", strength: "strong" });   // always with "strong"
```

No cover is a promise that nobody can recognise a person: hair, clothes and the place can still give someone away. Check every photo before you share it.

### `quality(img, { thresholds })`

Checks one selfie and returns plain tips ("Move closer to the camera."). Defaults:

| Check | Default | How |
|---|---|---|
| `faceCount` | exactly 1 | faces at least 35% of the main face's width (background faces are ignored) |
| `faceSizePx` | ≥ 80 | shorter side of the face, forehead to chin, from its landmarks |
| `inFrame` | not cut, ≤ 85% of frame | fails when an image edge cuts the face box or the face fills more than `maxFaceRatio` of the frame |
| `sharpness` | ≥ 15 | Laplacian variance of the inner face (eyes to mouth) resized to 128 px and normalised to a fixed contrast (a dark but sharp face fails only `brightness`) |
| `brightness` | see below | the light on the face (eyes to mouth), judged so that skin tone does not decide it |
| `yaw`, `pitch`, `roll` | ≤ 20°, 25°, 25° | from FaceLandmarker's transformation matrix; a tilt over 60° means the photo is on its side, and the tip says so |
| `eyesOpen` | blink < 0.5 | `eyeBlinkLeft` / `eyeBlinkRight` blendshapes |

**The light check judges the light, not the skin.** A face is too dark when any of these is true: its mean luma is under `minBrightness` (70) *and* the whole picture is dim (99% of it under `minSceneWhite`, 140); its brightest 5% do not reach `minHighlight` (60); or more than `maxClippedLow` (20%) of it is black. It is too bright when the mean is over `maxBrightness` (210). `minBrightness` on its own no longer fails a photo: up to 0.1.5 it did, and wrongly failed many people with darker skin in good light, so please update. `checks.brightness` is still the mean, and `result.highlight` and `result.sceneWhite` give the other two values.

Override any of them: `kit.quality(img, { thresholds: { minFacePx: 200, maxYaw: 10 } })`.

### Camera selfie capture

The `<face-capture>` element lives in its own package, [sightradar-face-capture](https://github.com/sightradar-hq/face-capture) (MIT): a guided camera that only takes the photo when quality checks pass. It has its own engine and can also run on face-kit's:

```ts
import { createFaceKitWorker } from "sightradar-face-kit/client";
import { createQualityEngine } from "sightradar-face-kit/engine";

const el = document.querySelector("face-capture");
el.engine = createQualityEngine(await createFaceKitWorker({ features: ["quality"] }));
```

`createQualityEngine(kit, thresholds?)` returns an object with `checkImage`, `checkVideoFrame`, `thresholds`, `setThresholds` and `dispose`, and reports in face-capture's format (checks `singleFace`, `faceSize`, `inFrame`, `brightness`, `sharpness`, `pose`, `eyesOpen`, each with a value, a tip and a short tip). face-kit 0.1.0 shipped its own `<face-capture>` tag; from 0.1.1 it does not, so the two packages never register the same tag.

## Assets

`npx face-kit-assets <dir>` copies everything the browser needs:

```
<dir>/ort/                ONNX Runtime WASM (plain: 14 MB; WebGPU build: 27 MB, skip with --no-webgpu)
<dir>/mediapipe/          MediaPipe Tasks WASM (13 MB)
<dir>/models/             yunet 0.2 MB, blazeface 1 MB, face_landmarker 3.6 MB, sface 9.4 MB (skip with --no-embed)
<dir>/face-kit.js         self-contained ES module build
<dir>/face-kit.worker.js  ready-made worker for createFaceKitWorker
<dir>/LICENSES/, MODELS.md
```

Only what you use is downloaded: the browser fetches a model the first time a feature needs it. Serve `.wasm` with `Content-Type: application/wasm` and long cache headers; the files compress well with Brotli. Run the command in a `postinstall` or build script so the files match the installed version.

ONNX Runtime runs single-threaded unless the page is cross-origin isolated (COOP/COEP headers), in which case `numThreads` is used.

A wrong `assetsBase` or a failed download throws a `FaceKitAssetError` (`error.code === "FACEKIT_ASSET"`, with `url` and `reason`), also through the worker client. Calling again retries the download.

## Browsers

The test suite runs in Chromium, Firefox and WebKit on Linux. Linux WebKit is close to Safari but not the same; test on a real iPhone before you rely on it. Two differences to know about:

- MediaPipe 1.5 can fail to start in some Firefox setups (it does in headless Firefox on Linux). face-kit then works as described in the next section.
- `redact` uses no canvas filters (Safari has none), so the blur is the same in every browser.

## Browsers without WebGL

MediaPipe (BlazeFace and FaceLandmarker) needs a WebGL context even on its CPU path. When there is none (WebGL switched off, blocked GPU, some VMs and headless setups), face-kit keeps working:

- `detect` runs on YuNet alone, the same as `detect(img, { blazeface: false })`.
- `landmarks` throws a `FaceKitUnavailableError` (`error.code === "FACEKIT_UNAVAILABLE"`, with `feature` and `reason`), also through the worker client.
- `quality` skips the pose and eyes-open checks instead of failing them: `result.unavailable` lists them and `result.complete` is `false`. The `<face-capture>` engine adapter marks those checks as skipped.
- `kit.capabilities` (or `await workerKit.capabilities()`) tells you what runs: `{ webgl, blazeface: { available, reason }, landmarks: { available, reason } }`.

## Network guard

`@mediapipe/tasks-vision` 1.5 sends usage logs (no image data) to `odml.pa.googleapis.com` every 60 seconds and has no setting to turn it off. face-kit installs a guard before MediaPipe loads:

- **In a worker** (default `"strict"`): `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` and `EventSource` may only reach the page's own origin and the origin of `assetsBase`.
- **On the main thread** (default `"telemetry"`): only known telemetry hosts are blocked, so your app's own analytics and API calls keep working.

Change it with `createFaceKit({ networkGuard: "strict" | "telemetry" | false })`. `blockedRequests()` lists what was refused. The test suite fails on any request that leaves the page's origin.

## Benchmarks

Measured in headless Chromium on a 4-vCPU Linux server, no GPU. Full numbers and method in [BENCHMARKS.md](BENCHMARKS.md).

| 4000x3000 photo | WASM, 1 thread |
|---|---|
| `detect` (tiles auto, faces ≥ 20 px) | 704 ms |
| `detect` (one pass, large faces only) | 58 ms |
| `landmarks`, one face | 19 ms |
| `embed`, one face | 170 ms |
| `stripMetadata` (lossless) | 4 ms |

On synthetic 12 MP group photos, the default settings found every face 24 px wide or larger (and 92% of all faces down to 12 px with `minFacePx: 12`); a single downscaled pass missed every face under about 48 px. 200 photos in a row ran with flat memory. On 400 real crowd photos (about 1 MP) with `minFacePx: 10`, it found 93% of faces 32 px or wider and 87% of faces 16 px or wider, at 287 ms per photo.

## Honest limits

- **Not identity verification.** SFace is a small model (128-d). It is good for "find the same person in my own photos" with a few hundred faces. It is much weaker than server-side models on profile views, blur, small faces and very large galleries. Do not use it to grant access to anything.
- **No liveness or anti-spoofing.** `kit.quality` checks photo quality, not whether a real person is in front of the camera.
- **Recall is not 100%.** Tiny (under ~12 px), heavily blurred, masked and side-on faces are missed. For privacy blurring, add manual review.
- **Landmarks are geometry, not identity.** Pose angles are estimates; treat them as "roughly facing the camera" checks.
- **Metadata stripping** is lossless for JPEG, PNG and WebP: the metadata blocks are cut out and the image data is copied byte for byte (same pixels, colour profile kept; a rotated JPEG or PNG keeps only its orientation tag so it stays upright). A damaged file that the browser can still show, and other formats such as HEIC, are re-encoded through a canvas (sRGB, JPEG quality 0.92), and HEIC is only decoded where the browser supports it (Safari). `stripMetadata(blob, { lossless: false })` forces a re-encode; `{ lossless: true }` throws instead of re-encoding.
- **Download size.** WASM runtimes plus models are 30–70 MB before compression, depending on features. Load them in a worker after the page is interactive.
- **WebGPU** is opt-in (`backend: "webgpu"`, falls back to WASM without an adapter). It is not yet measured on real GPUs, so `backend: "auto"` currently uses WASM. MediaPipe always runs on its CPU path, which avoids slow GPU shader compiles on iOS.

## Need 1:N search over millions of faces?

face-kit is for a few photos on one device. If you need to search a selfie against a whole event gallery, index millions of faces, or run this server-side with higher accuracy, the [SightRadar face recognition API](https://sightradar.com/?utm_source=tool&utm_medium=face-kit) does 1:N search, 1:1 compare and detection over a REST API, billed per photo with no subscription.

## Licences

face-kit's code is MIT. The models and runtimes keep their own licences (MIT and Apache-2.0); see [MODELS.md](MODELS.md) for sources, SHA-256 hashes and notes on training data, and [LICENSES/](LICENSES/) for the full texts.

## Contributing

Issues and pull requests are welcome at [github.com/sightradar-hq/face-kit](https://github.com/sightradar-hq/face-kit). Tests run in headless Chromium, Firefox and WebKit: `npm run build && npx face-kit-assets examples/face-kit && npx playwright test --project=wasm --project=firefox --project=webkit`.

Made by the SightRadar team.

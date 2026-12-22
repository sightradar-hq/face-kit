# Benchmarks

Measured on 22 December 2026 with face-kit 0.1.0 and 0.1.1 (the redact row and the memory re-check on 0.1.5), in headless Chromium 154.0.8037.57 on a 4-vCPU x86-64 Linux server with no GPU. ONNX Runtime Web ran on the WASM backend, single-threaded (no cross-origin isolation), and MediaPipe on its CPU (XNNPACK) path. A laptop or phone will differ; run the suite yourself with `npx playwright test bench --project=wasm`.

All test images are synthetic: the faces are generated (no real people), and "group photos" are built by pasting those faces onto busy backgrounds at known sizes, so the true face boxes are known exactly. We do not publish numbers on public research face sets.

## Detection recall on group photos with small faces

Five synthetic 4000x3000 (12 MP) group photos, 50 faces each, 25 faces at each size. A face counts as found when a returned box overlaps the true box with IoU ≥ 0.3. Face size is the width of the face box in the original photo.

| Face width (px) | default (`tiles: "auto"`, `minFacePx: 20`) | `minFacePx: 12` | one 640 px pass (`tiles: false`) |
|---|---|---|---|
| 12 | 2/25 | 8/25 | 0/25 |
| 16 | 8/25 | 22/25 | 0/25 |
| 20 | 22/25 | 25/25 | 0/25 |
| 24 | 25/25 | 25/25 | 0/25 |
| 32 | 25/25 | 25/25 | 0/25 |
| 48 | 25/25 | 25/25 | 0/25 (rises with size) |
| 64–200 | 100/100 | 100/100 | most |
| **All sizes** | **82.8%** (207/250) | **92.0%** (230/250) | 43.6% (109/250) |
| Extra boxes (not a true face), 5 photos | 11 | 8 | 5 |
| Time per 12 MP photo | 707 ms | 1,151 ms | 56 ms |

What this shows:

- Tiling is what makes small faces findable. One downscaled pass (what most browser face libraries do) misses every face under about 48 px in a 12 MP photo.
- With the defaults, every face of 24 px or more was found. Lower `minFacePx` to 12 to reach 16 px faces at about 1.6x the time.
- On these synthetic photos BlazeFace full-range added no faces that YuNet tiles missed; it stays on by default as a second opinion, and `blazeface: false` saves about 15% of the time if you do not need it.
- Synthetic photos are easier than real ones (no motion blur, masks, profile views or crowd occlusion). Expect lower recall on real event photos, and keep manual review in privacy tools.

## Detection recall on real photos

400 photos drawn at random from a public face-detection validation set (crowds, meetings, sports, parades; most about 1024 px wide), 4,327 labelled faces. Not shipped, and only used on test servers. A face counts as found at IoU ≥ 0.4. "Unmatched boxes" are detections that overlap no labelled face; some of them are real but unlabelled faces.

| Face width (px) | `minFacePx: 10` (tiles, 1.2x upscale) | `minFacePx: 20` | one pass (`tiles: false`) |
|---|---|---|---|
| under 10 | 51.5% | 1.5% | 1.7% |
| 10–15 | 74.0% | 27.2% | 27.6% |
| 16–23 | 77.5% | 57.1% | 55.4% |
| 24–31 | 86.9% | 76.9% | 76.5% |
| 32–63 | 92.6% | 86.9% | 86.5% |
| 64–127 | 93.6% | 91.2% | 90.5% |
| 128 and up | 94.3% | 91.8% | 91.1% |
| **Faces ≥ 16 px** | **87.3%** | 77.2% | 76.4% |
| **Faces ≥ 32 px** | **93.1%** | 88.7% | 88.2% |
| All faces | 75.5% | 46.4% | 46.1% |
| Unmatched boxes | 522 of 3,784 | 209 of 2,215 | 204 of 2,199 |
| Time per photo | 287 ms | 59 ms | 46 ms |

For photos around 1 MP, `minFacePx: 20` is close to a single pass because the photo already fits YuNet's 640 px input. Set `minFacePx` to the smallest face you need to find: 10 on crowd photos of this size gives the best recall at about 5x the time.

## Speed

One 4000x3000 (12 MP) JPEG with 20 faces, median of 5 runs after one warm-up.

| Step | WASM (1 thread) |
|---|---|
| Decode JPEG blob (`createImageBitmap`) | 22 ms |
| `detect` default (tiles auto, `minFacePx: 20`) | 707 ms |
| `detect` with `minFacePx: 40` | 250 ms |
| `detect` with `tiles: false` | 53 ms |
| `detect` from the JPEG blob (decode + detect) | 708 ms |
| `landmarks`, one face (800 px photo) | 18 ms |
| `embed`, one face | 166 ms |
| `quality`, 800 px selfie | 60 ms |
| `redact` blur, 20 faces on the 12 MP canvas | 196 ms (0.1.5; it also hides the face in browsers without canvas filters) |
| `stripMetadata`, 12 MP JPEG, lossless (default) | 3 ms |
| `stripMetadata`, 12 MP JPEG, re-encode (`lossless: false`) | 76–83 ms |
| Load models (`createFaceKit` with detect) | 313 ms (local server) |

**WebGPU:** the test servers have no GPU, so Chromium's WebGPU ran on SwiftShader (a software rasteriser). It works: the whole functional suite passes on WebGPU (same 4 faces on the sample; similarity scores within 0.025 of WASM, every pair on the same side of the threshold). But software WebGPU is far slower than WASM (about 3.2 s for a 900 px detect), so the number says nothing about real GPUs and is not used here. WebGPU numbers on real hardware will be added; until then `backend: "wasm"` is the safe choice for these small models.

## Memory over 200 photos

200 photos in a row, each a 4000x3000 JPEG with 18 faces (8 distinct photos cycled): decode, detect, pixelate every face, re-encode as JPEG. This is what a batch blur tool does.

| After photo | 0 | 50 | 100 | 150 | 200 |
|---|---|---|---|---|---|
| Chromium resident memory, all processes (MB) | 1,097 | 1,260 | 1,207 | 1,191 | 1,227 |
| JS heap after GC (MB) | – | 62 | 8 | 8 | 8 |

No crash, and memory stayed flat after the first photos (no leak). 200 photos took 174 s (0.87 s per 12 MP photo for the whole decode-detect-redact-encode loop); 3,250 faces were found. Repeated on 0.1.5: 1,196 MB at the start, 1,425 MB at photo 150 and 1,423 MB at photo 200, 185 s.

## Metadata stripping

Fixtures: a JPEG with EXIF (camera make, model, lens, software, date), GPS, XMP (creator and GPS) and IPTC (by-line); a PNG with eXIf, tEXt and iTXt (XMP) chunks; a WebP with EXIF and XMP chunks; and a JPEG stored rotated (orientation 6) with GPS.

**Lossless (default, 0.1.2+).** Every output was re-read with exifr (and face-kit's own WebP chunk reader) and scanned byte by byte for `http://ns.adobe.com/xap`, `Photoshop 3.0`, `8BIM`, `eXIf`, `iTXt`, `tEXt`, `GPS` and the fixtures' own strings: none found, no GPS. Three 8 KB windows of the original image data were found unchanged in each output, and the decoded pixels were identical. The rotated JPEG kept only its `Orientation` tag and still decodes upright (800x800).

| File | Before | After (lossless) | Re-encode instead |
|---|---|---|---|
| JPEG with EXIF, GPS, XMP, IPTC | 200,818 B | 200,027 B | 160,864 B (re-compressed) |
| PNG with eXIf, tEXt, iTXt | 629,522 B | 628,723 B | 761,283 B |
| WebP with EXIF, XMP | 87,204 B | 86,548 B | 106,938 B (re-compressed) |
| Rotated JPEG with GPS | 200,251 B | 200,063 B | 161,046 B |

**Re-encode** (`lossless: false`, other formats, or a different output type): the JPEG fixture re-encoded to JPEG, PNG and WebP also had no metadata and no markers when re-read.

## Embedding sanity (SFace int8)

Cosine similarity, default threshold 0.363.

| Pair | Similarity |
|---|---|
| Same synthetic person, two different photos | 0.661 |
| Same photo, mirrored, resized and darkened | 0.937 |
| Different synthetic people (10 pairs) | 0.035 – 0.280 |

All same-person pairs scored above the threshold and all different-person pairs below it. This is a sanity check on a handful of generated faces, not an accuracy figure.

## Network

Every test fails on any request that leaves the page's origin or carries a body. MediaPipe's built-in usage logging (`odml.pa.googleapis.com`) was blocked by face-kit's network guard in every run; no request left the test server.

# Models and runtimes

face-kit ships these files and loads them only from your own `assetsBase` folder. Nothing is fetched from a third-party CDN at runtime.

| File | What it does | Source | sha256 | Licence |
|---|---|---|---|---|
| `models/yunet_2023mar.onnx` (227 KB) | Face detector, 5 keypoints, run on 640x640 tiles | [opencv/face_detection_yunet](https://huggingface.co/opencv/face_detection_yunet/blob/main/face_detection_yunet_2023mar.onnx) (OpenCV Zoo) | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` | MIT ([LICENSES/YuNet-MIT.txt](LICENSES/YuNet-MIT.txt)) |
| `models/blaze_face_full_range.tflite` (1.0 MB) | Face detector for faces at a distance, merged with YuNet | [litert-community/MediaPipe-FaceDetector-BlazeFace-Full-Range](https://huggingface.co/litert-community/MediaPipe-FaceDetector-BlazeFace-Full-Range/blob/main/blaze_face_full_range.tflite) (Google MediaPipe) | `3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b` | Apache-2.0 ([LICENSES/MediaPipe-Apache-2.0.txt](LICENSES/MediaPipe-Apache-2.0.txt)) |
| `models/face_landmarker.task` (3.6 MB) | 478 face landmarks, 52 blendshapes, head pose matrix | [litert-community/MediaPipe-FaceLandmarker](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/blob/main/face_landmarker.task) (Google MediaPipe) | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` | Apache-2.0 ([LICENSES/MediaPipe-Apache-2.0.txt](LICENSES/MediaPipe-Apache-2.0.txt)) |
| `models/sface_2021dec_int8.onnx` (9.4 MB) | 128-d face embedding (int8) | [opencv/face_recognition_sface](https://huggingface.co/opencv/face_recognition_sface/blob/main/face_recognition_sface_2021dec_int8.onnx) (OpenCV Zoo) | `2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a` | Apache-2.0 ([LICENSES/SFace-Apache-2.0.txt](LICENSES/SFace-Apache-2.0.txt)) |

Runtimes copied from npm packages by `face-kit-assets`:

| Files | Package | Licence |
|---|---|---|
| `ort/ort-wasm-simd-threaded*.{wasm,mjs}` | `onnxruntime-web` 1.31 | MIT ([LICENSES/onnxruntime-web-MIT.txt](LICENSES/onnxruntime-web-MIT.txt)) |
| `mediapipe/vision_wasm_module_internal.{js,wasm}` | `@mediapipe/tasks-vision` 1.5 | Apache-2.0 ([LICENSES/MediaPipe-Apache-2.0.txt](LICENSES/MediaPipe-Apache-2.0.txt)) |

`exifr` (MIT, [LICENSES/exifr-MIT.txt](LICENSES/exifr-MIT.txt)) is bundled into the JavaScript.

## Notes on training data

- **MediaPipe** models: Google's model cards say they were trained on consented images. The cards place surveillance and identity recognition out of scope; landmarks are geometry, not identity.
- **YuNet** was trained on a public academic face-detection set. The weights are released under MIT by the OpenCV Zoo.
- **SFace** weights are released under Apache-2.0 by the OpenCV Zoo. The SFace paper trained on public academic face-recognition sets, whose own terms are research-oriented. We ship SFace because its weights carry an explicit permissive licence, unlike most small embedding models. If that matters for your product, leave `embed` out (`npx face-kit-assets <dir> --no-embed`) and the file is not copied.

To check a file: `shasum -a 256 models/*`.

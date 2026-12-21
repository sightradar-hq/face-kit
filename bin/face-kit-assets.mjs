#!/usr/bin/env node
// Copies face-kit's WASM runtimes, models and worker into your public folder, so nothing loads from a third-party CDN.
// Usage: npx face-kit-assets public/face-kit [--no-embed] [--no-landmarks] [--no-webgpu]
import { cpSync, mkdirSync, existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const dest = resolve(args.find((a) => !a.startsWith("--")) ?? "public/face-kit");
const flag = (f) => args.includes(f);
const here = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(join(here, "package.json"));
const pkgDir = (name) => {
  // Resolve a dependency's folder from face-kit's own location (works with npm, pnpm and bun).
  let p = dirname(require.resolve(name));
  while (!existsSync(join(p, "package.json"))) p = dirname(p);
  return p;
};

const copies = [];
const add = (from, to) => copies.push([from, join(dest, to)]);

const ortDist = join(pkgDir("onnxruntime-web"), "dist");
add(join(ortDist, "ort-wasm-simd-threaded.wasm"), "ort/ort-wasm-simd-threaded.wasm");
add(join(ortDist, "ort-wasm-simd-threaded.mjs"), "ort/ort-wasm-simd-threaded.mjs");
if (!flag("--no-webgpu")) {
  add(join(ortDist, "ort-wasm-simd-threaded.asyncify.wasm"), "ort/ort-wasm-simd-threaded.asyncify.wasm");
  add(join(ortDist, "ort-wasm-simd-threaded.asyncify.mjs"), "ort/ort-wasm-simd-threaded.asyncify.mjs");
}
const mpWasm = join(pkgDir("@mediapipe/tasks-vision"), "wasm");
add(join(mpWasm, "vision_wasm_module_internal.js"), "mediapipe/vision_wasm_module_internal.js");
add(join(mpWasm, "vision_wasm_module_internal.wasm"), "mediapipe/vision_wasm_module_internal.wasm");

add(join(here, "models", "yunet_2023mar.onnx"), "models/yunet_2023mar.onnx");
add(join(here, "models", "blaze_face_full_range.tflite"), "models/blaze_face_full_range.tflite");
if (!flag("--no-landmarks")) add(join(here, "models", "face_landmarker.task"), "models/face_landmarker.task");
if (!flag("--no-embed")) add(join(here, "models", "sface_2021dec_int8.onnx"), "models/sface_2021dec_int8.onnx");

add(join(here, "dist", "standalone", "face-kit.worker.js"), "face-kit.worker.js");
add(join(here, "dist", "standalone", "face-kit.js"), "face-kit.js");
add(join(here, "dist", "standalone", "face-capture.js"), "face-capture.js");
add(join(here, "LICENSES"), "LICENSES");
add(join(here, "MODELS.md"), "MODELS.md");

for (const [from, to] of copies) {
  if (!existsSync(from)) { console.error(`face-kit-assets: missing ${from}`); process.exit(1); }
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
}
writeFileSync(join(dest, "README.txt"), "Files for sightradar-face-kit (https://github.com/sightradar-hq/face-kit). Serve this folder as-is. Licences are in LICENSES/ and MODELS.md.\n");
console.log(`face-kit-assets: copied ${copies.length} items to ${dest}`);

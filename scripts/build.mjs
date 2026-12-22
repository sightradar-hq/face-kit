// Builds dist/. Run with: node scripts/build.mjs
import { build } from "esbuild";
import { rmSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
const common = { bundle: true, format: "esm", target: "es2022", platform: "browser", sourcemap: true, logLevel: "warning", legalComments: "linked" };
const deps = ["onnxruntime-web", "onnxruntime-web/*", "@mediapipe/tasks-vision", "exifr"];

await Promise.all([
  // For bundler users: our code only; dependencies resolved by the app's bundler, loaded lazily.
  build({ ...common, entryPoints: { index: "src/index.ts", client: "src/client.ts", capture: "src/capture.ts", engine: "src/engine-adapter.ts", redact: "src/redact.ts" }, outdir: "dist", splitting: true, external: deps, chunkNames: "chunks/[name]-[hash]" }),
  // Self-contained files for <script type="module"> use and for the worker (everything inlined).
  build({ ...common, entryPoints: { "face-kit": "src/index.ts" }, outdir: "dist/standalone", minify: true }),
  build({ ...common, entryPoints: { "face-kit.worker": "src/worker.ts" }, outdir: "dist/standalone", minify: true }),
  // Small readable files with no models and no dependencies: the byte-level metadata functions, and redact.
  build({ ...common, entryPoints: { lossless: "src/lossless.ts", redact: "src/redact.ts" }, outdir: "dist/standalone", sourcemap: false }),
]);
console.log("built dist/");

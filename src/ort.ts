import type { Backend } from "./types.js";
import { fetchAsset } from "./assets.js";

type Ort = typeof import("onnxruntime-web");

export interface OrtRuntime {
  ort: Ort;
  backend: "wasm" | "webgpu";
}

const cached = new Map<"wasm" | "webgpu", Promise<OrtRuntime>>();

async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (globalThis.navigator as any)?.gpu;
    if (!gpu) return false;
    return !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** Loads ONNX Runtime Web once per backend. WASM files come from `${assetsBase}ort/`. */
export async function loadOrt(assetsBase: string, backend: Backend, numThreads: number): Promise<OrtRuntime> {
  // "auto" stays on WASM until WebGPU is measured faster on real GPUs for these small models
  // (see BENCHMARKS.md). "webgpu" falls back to WASM when no adapter exists.
  const useGpu = backend === "webgpu" && (await hasWebGPU());
  const kind = useGpu ? "webgpu" : "wasm";
  const known = cached.get(kind);
  if (known) {
    // ORT reads the path when its first session starts. If an earlier kit had a wrong assetsBase and never
    // got that far, this kit's path must win.
    if (!sessionStarted) (await known).ort.env.wasm.wasmPaths = assetsBase + "ort/";
    return known;
  }
  const loading = (async (): Promise<OrtRuntime> => {
    const ort: Ort = useGpu
      ? ((await import("onnxruntime-web/webgpu")) as unknown as Ort)
      : ((await import("onnxruntime-web/wasm")) as unknown as Ort);
    ort.env.wasm.wasmPaths = assetsBase + "ort/";
    ort.env.wasm.numThreads = (globalThis as any).crossOriginIsolated ? numThreads : 1;
    ort.env.logLevel = "error";
    return { ort, backend: kind };
  })();
  cached.set(kind, loading);
  loading.catch(() => cached.delete(kind));
  return loading;
}

let sessionStarted = false;

// ONNX Runtime's WebGPU backend refuses to create two sessions at the same time, so creation is queued.
let creating: Promise<unknown> = Promise.resolve();

export async function createSession(rt: OrtRuntime, url: string) {
  const bytes = await fetchAsset(url);
  const providers = rt.backend === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];
  const run = creating.then(() =>
    rt.ort.InferenceSession.create(bytes, { executionProviders: providers, graphOptimizationLevel: "all", logSeverityLevel: 3 }),
  );
  creating = run.then(() => { sessionStarted = true; }, () => {});
  return run;
}

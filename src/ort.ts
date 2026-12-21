import type { Backend } from "./types.js";

type Ort = typeof import("onnxruntime-web");

export interface OrtRuntime {
  ort: Ort;
  backend: "wasm" | "webgpu";
}

let cached: Promise<OrtRuntime> | undefined;

async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (globalThis.navigator as any)?.gpu;
    if (!gpu) return false;
    return !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** Loads ONNX Runtime Web once. WASM files come from `${assetsBase}ort/`. */
export function loadOrt(assetsBase: string, backend: Backend, numThreads: number): Promise<OrtRuntime> {
  if (cached) return cached;
  cached = (async () => {
    // "auto" stays on WASM until WebGPU is measured faster on real GPUs for these small models
    // (see BENCHMARKS.md). "webgpu" falls back to WASM when no adapter exists.
    const useGpu = backend === "webgpu" && (await hasWebGPU());
    const ort: Ort = useGpu
      ? ((await import("onnxruntime-web/webgpu")) as unknown as Ort)
      : ((await import("onnxruntime-web/wasm")) as unknown as Ort);
    ort.env.wasm.wasmPaths = new URL(assetsBase + "ort/", globalThis.location?.href).href;
    ort.env.wasm.numThreads = (globalThis as any).crossOriginIsolated ? numThreads : 1;
    ort.env.logLevel = "error";
    return { ort, backend: useGpu ? "webgpu" : "wasm" };
  })();
  cached.catch(() => (cached = undefined));
  return cached;
}

// ONNX Runtime's WebGPU backend refuses to create two sessions at the same time, so creation is queued.
let creating: Promise<unknown> = Promise.resolve();

export async function createSession(rt: OrtRuntime, url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`face-kit: could not load ${url} (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const providers = rt.backend === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];
  const run = creating.then(() =>
    rt.ort.InferenceSession.create(bytes, { executionProviders: providers, graphOptimizationLevel: "all", logSeverityLevel: 3 }),
  );
  creating = run.catch(() => {});
  return run;
}

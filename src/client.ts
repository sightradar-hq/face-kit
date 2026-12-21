import type {
  DetectOptions, Face, FaceKitOptions, Feature, ImageInput, ImageMetadata, LandmarksResult,
  QualityResult, QualityThresholds, StripOptions,
} from "./types.js";
import { similarity, DEFAULT_THRESHOLD } from "./embed.js";
import { FaceKitUnavailableError, type Capabilities } from "./errors.js";

export interface FaceKitWorker {
  detect(img: ImageBitmap | Blob | ImageData, opts?: DetectOptions): Promise<Face[]>;
  landmarks(img: ImageBitmap | Blob | ImageData, face?: Face): Promise<LandmarksResult | null>;
  quality(img: ImageBitmap | Blob | ImageData, opts?: { thresholds?: Partial<QualityThresholds>; detect?: DetectOptions }): Promise<QualityResult>;
  embed(img: ImageBitmap | Blob | ImageData, face: Face): Promise<Float32Array>;
  readMetadata(blob: Blob): Promise<ImageMetadata>;
  stripMetadata(blob: Blob, opts?: StripOptions): Promise<Blob>;
  load(features: Feature[]): Promise<void>;
  /** What works in this browser (see FaceKit.capabilities). Updated as features load. */
  capabilities(): Promise<Capabilities>;
  /** URLs the worker's network guard refused (MediaPipe usage logs, for example). */
  blockedRequests(): Promise<string[]>;
  similarity(a: ArrayLike<number>, b: ArrayLike<number>): number;
  readonly DEFAULT_THRESHOLD: number;
  readonly backend: "wasm" | "webgpu" | undefined;
  readonly worker: Worker;
  dispose(): void;
}

export interface WorkerOptions extends FaceKitOptions {
  /** URL of face-kit.worker.js. Default `${assetsBase}face-kit.worker.js` (copied by face-kit-assets). */
  workerUrl?: string | URL;
}

/**
 * Start face-kit in a module Web Worker and talk to it with promises.
 * ImageBitmaps you pass are transferred (they become unusable on your side); Blobs are copied.
 */
export async function createFaceKitWorker(options: WorkerOptions = {}): Promise<FaceKitWorker> {
  let base = options.assetsBase ?? "/face-kit/";
  if (!base.endsWith("/")) base += "/";
  const { workerUrl, ...kitOpts } = options;
  const absBase = new URL(base, globalThis.location?.href).href;
  const worker = new Worker(workerUrl ?? absBase + "face-kit.worker.js", { type: "module" });
  let next = 1;
  const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
  worker.onmessage = (e) => {
    const p = pending.get(e.data?.id);
    if (!p) return;
    pending.delete(e.data.id);
    if ("error" in e.data) {
      p.rej(e.data.code === "FACEKIT_UNAVAILABLE" ? new FaceKitUnavailableError(e.data.feature, e.data.reason) : new Error(e.data.error));
    }
    else p.res(e.data.result);
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.rej(new Error("face-kit worker error: " + (e.message || "unknown")));
    pending.clear();
  };
  const call = (method: string, args: unknown[], transfer: Transferable[] = []) =>
    new Promise<any>((res, rej) => {
      const id = next++;
      pending.set(id, { res, rej });
      worker.postMessage({ id, method, args }, transfer);
    });
  const tx = (img: unknown): Transferable[] =>
    typeof ImageBitmap !== "undefined" && img instanceof ImageBitmap ? [img] : [];

  const info = await call("init", [{ ...kitOpts, assetsBase: absBase }]);
  let backend: "wasm" | "webgpu" | undefined = info.backend;
  return {
    worker,
    DEFAULT_THRESHOLD,
    get backend() { return backend; },
    similarity,
    detect: (img, o) => call("detect", [img, o], tx(img)),
    landmarks: (img, f) => call("landmarks", [img, f], tx(img)),
    quality: (img, o) => call("quality", [img, o], tx(img)),
    embed: (img, f) => call("embed", [img, f], tx(img)),
    readMetadata: (b) => call("readMetadata", [b]),
    stripMetadata: (b, o) => call("stripMetadata", [b, o]),
    blockedRequests: () => call("blocked", []),
    capabilities: () => call("capabilities", []),
    load: async (f) => { backend = await call("load", [f]); },
    dispose() {
      call("dispose", []).finally(() => worker.terminate());
    },
  };
}

export type { ImageInput };

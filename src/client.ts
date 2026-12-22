import type {
  DetectOptions, Face, FaceKitOptions, Feature, ImageInput, ImageMetadata, LandmarksResult,
  QualityResult, QualityThresholds, StripOptions,
} from "./types.js";
import { similarity, DEFAULT_THRESHOLD } from "./embed.js";
import { resolveBase } from "./assets.js";
import { FaceKitAssetError, FaceKitUnavailableError, type Capabilities } from "./errors.js";

export interface FaceKitWorker {
  detect(img: ImageInput, opts?: DetectOptions): Promise<Face[]>;
  landmarks(img: ImageInput, face?: Face): Promise<LandmarksResult | null>;
  quality(img: ImageInput, opts?: { thresholds?: Partial<QualityThresholds>; detect?: DetectOptions }): Promise<QualityResult>;
  embed(img: ImageInput, face: Face): Promise<Float32Array>;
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
  /** Stop the worker. Calls still running, and any made later, reject. */
  dispose(): void;
}

export interface WorkerOptions extends FaceKitOptions {
  /** URL of face-kit.worker.js. Default `${assetsBase}face-kit.worker.js` (copied by face-kit-assets). */
  workerUrl?: string | URL;
}

/**
 * Start face-kit in a module Web Worker and talk to it with promises.
 * ImageBitmaps you pass are transferred (they become unusable on your side); Blobs are copied; images,
 * canvases and videos on the page are turned into a bitmap first.
 */
export async function createFaceKitWorker(options: WorkerOptions = {}): Promise<FaceKitWorker> {
  const { workerUrl, ...kitOpts } = options;
  const absBase = resolveBase(options.assetsBase);
  const script = String(workerUrl ?? absBase + "face-kit.worker.js");
  const worker = new Worker(workerUrl ?? script, { type: "module" });
  let next = 1;
  const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
  worker.onmessage = (e) => {
    const p = pending.get(e.data?.id);
    if (!p) return;
    pending.delete(e.data.id);
    if ("error" in e.data) {
      p.rej(e.data.code === "FACEKIT_UNAVAILABLE" ? new FaceKitUnavailableError(e.data.feature, e.data.reason)
        : e.data.code === "FACEKIT_ASSET" ? new FaceKitAssetError(e.data.url, e.data.reason)
        : new Error(e.data.error));
    }
    else p.res(e.data.result);
  };
  let stopped: Error | undefined;
  let started = false;
  /** End the worker and settle every call, so nothing waits for an answer that cannot come. */
  const stop = (why: Error) => {
    if (stopped) return;
    stopped = why;
    worker.terminate();
    for (const p of pending.values()) p.rej(why);
    pending.clear();
  };
  worker.onerror = (e) => {
    // Before the first answer this means the script did not load. The event carries no reason then.
    if (!started) stop(new FaceKitAssetError(script, e.message || "the worker script did not load. Copy the files with `npx face-kit-assets <public folder>` and point assetsBase at them."));
    else stop(new Error("face-kit worker error: " + (e.message || "unknown")));
  };
  const call = (method: string, args: unknown[], transfer: Transferable[] = []) =>
    new Promise<any>((res, rej) => {
      if (stopped) return rej(stopped);
      const id = next++;
      pending.set(id, { res, rej });
      try {
        worker.postMessage({ id, method, args }, transfer);
      } catch (e) {
        pending.delete(id);
        rej(e);
      }
    });
  /** Page elements and OffscreenCanvas cannot be posted to a worker: send a bitmap of them instead. */
  const callImage = async (method: string, img: unknown, arg: unknown) => {
    if (typeof HTMLImageElement !== "undefined" && img instanceof HTMLImageElement) {
      if (!img.complete) await img.decode();
      img = await createImageBitmap(img);
    } else if ((typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) ||
      (typeof HTMLVideoElement !== "undefined" && img instanceof HTMLVideoElement) ||
      (typeof OffscreenCanvas !== "undefined" && img instanceof OffscreenCanvas)) {
      img = await createImageBitmap(img);
    }
    return call(method, [img, arg], tx(img));
  };
  const tx = (img: unknown): Transferable[] =>
    typeof ImageBitmap !== "undefined" && img instanceof ImageBitmap ? [img] : [];

  let info: any;
  try {
    info = await call("init", [{ ...kitOpts, assetsBase: absBase }]);
  } catch (e) {
    stop(e as Error);
    throw e;
  }
  started = true;
  let backend: "wasm" | "webgpu" | undefined = info.backend;
  return {
    worker,
    DEFAULT_THRESHOLD,
    get backend() { return backend; },
    similarity,
    detect: (img, o) => callImage("detect", img, o),
    landmarks: (img, f) => callImage("landmarks", img, f),
    quality: (img, o) => callImage("quality", img, o),
    embed: (img, f) => callImage("embed", img, f),
    readMetadata: (b) => call("readMetadata", [b]),
    stripMetadata: (b, o) => call("stripMetadata", [b, o]),
    blockedRequests: () => call("blocked", []),
    capabilities: () => call("capabilities", []),
    load: async (f) => { backend = await call("load", [f]); },
    dispose() {
      stop(new Error("face-kit: this kit was disposed")); // ending the worker frees all of its memory
    },
  };
}

export type { ImageInput };

import type {
  Backend, DetectOptions, Face, FaceKitOptions, Feature, ImageInput, LandmarksResult,
  QualityResult, QualityThresholds,
} from "./types.js";
import { toSource, type Source } from "./image.js";
import { loadOrt, createSession, type OrtRuntime } from "./ort.js";
import { detectYunet, planRegions } from "./yunet.js";
import { nms } from "./nms.js";
import { createBlazeFace, createLandmarker, detectBlazeFace, runLandmarks } from "./mediapipe.js";
import { alignFace, runSFace, similarity, DEFAULT_THRESHOLD } from "./embed.js";
import { faceFromLandmarks, faceStats, measuredBox, qualityThresholds, scoreQuality } from "./quality.js";
import { installNetworkGuard } from "./guard.js";
import { num, bool, oneOf } from "./options.js";
import { resolveBase } from "./assets.js";
import { FaceKitAssetError, FaceKitUnavailableError, type Capabilities } from "./errors.js";
export { FaceKitAssetError, FaceKitUnavailableError, type Capabilities, type Capability } from "./errors.js";

export interface FaceKit {
  /** Find faces. Boxes and keypoints are in original-image pixels. Sorted by score. */
  detect(img: ImageInput, opts?: DetectOptions): Promise<Face[]>;
  /** 478 landmarks, blendshapes, matrix and head pose for one face (the given one, or the first found). */
  landmarks(img: ImageInput, face?: Face): Promise<LandmarksResult | null>;
  /** Selfie checks: one face, size, sharpness, brightness, pose, eyes open. */
  quality(img: ImageInput, opts?: { thresholds?: Partial<QualityThresholds>; detect?: DetectOptions }): Promise<QualityResult>;
  /** 128-d SFace embedding of one face, L2-normalised. */
  embed(img: ImageInput, face: Face): Promise<Float32Array>;
  /** Cosine similarity of two embeddings. */
  similarity(a: ArrayLike<number>, b: ArrayLike<number>): number;
  /** Cosine threshold for "same person" with SFace (0.363, OpenCV's value). */
  readonly DEFAULT_THRESHOLD: number;
  /** "wasm" or "webgpu" once ONNX Runtime is loaded, else undefined. */
  readonly backend: "wasm" | "webgpu" | undefined;
  /** Load a feature's models now instead of on first use. */
  load(features: Feature[]): Promise<void>;
  /**
   * What works in this browser. MediaPipe (BlazeFace, landmarks) needs WebGL even on its CPU path;
   * without it detect runs on YuNet only, landmarks() throws a FaceKitUnavailableError and
   * quality() skips pose and eyes-open (listed in result.unavailable).
   */
  readonly capabilities: Capabilities;
  /** Free every model, once calls that are still running have finished. The kit cannot be used afterwards. */
  dispose(): void;
}

let webglOk: boolean | undefined;

/** True when a WebGL context can be created (MediaPipe needs one even on its CPU path). Checked once. */
export function hasWebGL(): boolean {
  return (webglOk ??= probeWebGL());
}

function probeWebGL(): boolean {
  try {
    const c: any = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1)
      : typeof document !== "undefined" ? document.createElement("canvas") : null;
    if (!c) return false;
    const gl = c.getContext("webgl2") || c.getContext("webgl");
    // Give the context back: browsers allow about 16 and drop the page's oldest one after that.
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
}

/** Library version. */
export const VERSION = "0.1.9";

export async function createFaceKit(options: FaceKitOptions = {}): Promise<FaceKit> {
  const assetsBase = resolveBase(options.assetsBase);
  const backend: Backend = oneOf("backend", options.backend, ["auto", "wasm", "webgpu"] as const, "auto");
  const numThreads = Math.round(num("numThreads", options.numThreads, 1, 1, 16));
  // Before any model code loads: block MediaPipe's usage logging (see guard.ts).
  installNetworkGuard(options.networkGuard ?? "auto", [new URL(assetsBase).origin]);

  let rt: OrtRuntime | undefined;
  const lazy = new Map<string, Promise<any>>();
  const once = <T>(key: string, make: () => Promise<T>): Promise<T> => {
    let p = lazy.get(key);
    if (!p) {
      p = make();
      p.catch(() => lazy.delete(key));
      lazy.set(key, p);
    }
    return p as Promise<T>;
  };
  const ort = () => once("ort", async () => (rt = await loadOrt(assetsBase, backend, numThreads)));
  const yunet = () => once("yunet", async () => createSession(await ort(), assetsBase + "models/yunet_2023mar.onnx"));
  const sface = () => once("sface", async () => createSession(await ort(), assetsBase + "models/sface_2021dec_int8.onnx"));
  const blazeRaw = () => once("blaze", () => createBlazeFace(assetsBase));
  const landmarkerRaw = () => once("landmarker", () => createLandmarker(assetsBase));
  let disposed = false;

  const webgl = hasWebGL();
  const noGl = "WebGL is not available (MediaPipe needs it even on its CPU path)";
  const caps: Capabilities = {
    webgl,
    blazeface: webgl ? { available: undefined } : { available: false, reason: noGl },
    landmarks: webgl ? { available: undefined } : { available: false, reason: noGl },
  };
  // A file that did not download may load next time; anything else (no WebGL, an abort) will not.
  const retry = { blazeface: false, landmarks: false };
  let landmarksError: FaceKitAssetError | undefined;
  const why = (e: unknown) => String((e as any)?.message ?? e);
  /** BlazeFace, or null when it cannot run here (detect then uses YuNet only). */
  const blaze = async () => {
    if (caps.blazeface.available === false && !retry.blazeface) return null;
    try {
      const d = await blazeRaw();
      caps.blazeface = { available: true };
      return d;
    } catch (e) {
      caps.blazeface = { available: false, reason: why(e) };
      retry.blazeface = e instanceof FaceKitAssetError;
      return null;
    }
  };
  /** FaceLandmarker, or null when it cannot run here. */
  const landmarkerSafe = async () => {
    if (caps.landmarks.available === false && !retry.landmarks) return null;
    try {
      const l = await landmarkerRaw();
      caps.landmarks = { available: true };
      return l;
    } catch (e) {
      caps.landmarks = { available: false, reason: why(e) };
      landmarksError = e instanceof FaceKitAssetError ? e : undefined;
      retry.landmarks = !!landmarksError;
      return null;
    }
  };
  const landmarker = async () => {
    const l = await landmarkerSafe();
    if (!l && landmarksError) throw landmarksError;
    if (!l) throw new FaceKitUnavailableError("landmarks", caps.landmarks.reason ?? "unknown");
    return l;
  };
  /** Run landmarks, turning a runtime MediaPipe failure into "unavailable". */
  const tryLandmarks = (l: any, s: Source, face?: Face) => {
    try {
      return runLandmarks(l, s, face);
    } catch (e) {
      caps.landmarks = { available: false, reason: why(e) };
      retry.landmarks = false;
      landmarksError = undefined;
      throw new FaceKitUnavailableError("landmarks", caps.landmarks.reason!);
    }
  };

  const loaders: Record<Feature, () => Promise<unknown>> = {
    detect: () => Promise.all([yunet(), blaze()]),
    landmarks: () => landmarkerSafe(),
    quality: () => Promise.all([yunet(), blaze(), landmarkerSafe()]),
    embed: () => Promise.all([yunet(), sface()]),
  };
  const load = async (features: Feature[]) => {
    await Promise.all(features.map((f) => loaders[f]()));
  };

  const alive = () => {
    if (disposed) throw new Error("face-kit: this kit was disposed");
  };

  async function detectSource(s: Source, o: DetectOptions = {}): Promise<Face[]> {
    const minFacePx = num("minFacePx", o.minFacePx, 20, 4, 100000);
    const minScore = num("minScore", o.minScore, 0.6, 0, 1);
    const tiles = bool(o.tiles, true) ? "auto" : false;
    const maxTiles = Math.round(num("maxTiles", o.maxTiles, 36, 1, 400));
    const nmsIou = num("nmsIou", o.nmsIou, 0.3, 0, 1);
    const regions = planRegions(s.width, s.height, minFacePx, tiles, maxTiles);
    const [session, r] = await Promise.all([yunet(), ort()]);
    let faces = await detectYunet(r.ort, session, s, regions, minScore);
    if (bool(o.blazeface, true)) {
      const det = await blaze();
      if (det) {
        try {
          faces = faces.concat(detectBlazeFace(det, s, Math.max(0.5, minScore)));
        } catch (e) {
          // For example no WebGL at run time: keep the YuNet faces, stop using BlazeFace.
          caps.blazeface = { available: false, reason: why(e) };
          retry.blazeface = false;
        }
      }
    }
    faces = nms(faces, nmsIou);
    const minSide = minFacePx * 0.7;
    return faces.filter((f) => Math.max(f.box.w, f.box.h) >= minSide).sort((a, b) => b.score - a.score);
  }

  async function withSource<T>(img: ImageInput, fn: (s: Source) => Promise<T>): Promise<T> {
    alive();
    running++;
    try {
      const s = await toSource(img);
      try {
        return await fn(s);
      } finally {
        s.release();
      }
    } finally {
      if (--running === 0 && disposed) free();
    }
  }

  let running = 0;
  const free = () => {
    for (const [key, p] of lazy) {
      p.then((m: any) => {
        if (key === "ort") return;
        if (typeof m?.release === "function") m.release();
        else if (typeof m?.close === "function") m.close();
      }).catch(() => {});
    }
    lazy.clear();
  };

  const kit: FaceKit = {
    DEFAULT_THRESHOLD,
    get backend() {
      return rt?.backend;
    },
    similarity,
    load,
    get capabilities() {
      return { webgl: caps.webgl, blazeface: { ...caps.blazeface }, landmarks: { ...caps.landmarks } };
    },
    detect: (img, opts) => withSource(img, (s) => detectSource(s, opts)),
    landmarks: (img, face) => withSource(img, async (s) => tryLandmarks(await landmarker(), s, face)),
    quality: (img, opts = {}) =>
      withSource(img, async (s) => {
        const t = qualityThresholds(opts.thresholds);
        const faces = await detectSource(s, { minFacePx: 40, tiles: false, ...opts.detect });
        let face: Face | undefined = [...faces].sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];
        let lm: LandmarksResult | null = null;
        if (!face) {
          // Perhaps the photo is on its side. Then the landmark model still finds the face.
          const l = await landmarkerSafe();
          try { lm = l && tryLandmarks(l, s); } catch { lm = null; }
          face = (lm && faceFromLandmarks(lm)) || undefined;
          if (face) faces.push(face);
          else lm = null;
        }
        // Count only faces that are clearly in the shot: at least 35% of the main face's width.
        // Small faces far in the background do not fail a selfie.
        const main = face;
        const inFrame = main ? faces.filter((f) => f.box.w >= main.box.w * 0.35) : faces;
        let lmMissing = false;
        if (face && !lm) {
          const l = await landmarkerSafe();
          if (l) {
            try { lm = tryLandmarks(l, s, face); } catch { lmMissing = true; }
          } else lmMissing = true;
        }
        const stats = face ? faceStats(s, measuredBox(face, lm)) : undefined;
        return scoreQuality(inFrame, face, stats, lm, t, { width: s.width, height: s.height }, lmMissing);
      }),
    embed: (img, face) =>
      withSource(img, async (s) => {
        if (!face?.keypoints || face.keypoints.length !== 5) throw new Error("face-kit: embed needs a Face with 5 keypoints (from detect)");
        const [session, r] = await Promise.all([sface(), ort()]);
        return runSFace(r.ort, session, alignFace(s, face));
      }),
    dispose() {
      if (disposed) return;
      disposed = true;
      if (running === 0) free(); // otherwise the last running call frees the models
    },
  };

  try {
    await load(options.features ?? ["detect"]);
  } catch (e) {
    kit.dispose();
    throw e;
  }
  return kit;
}

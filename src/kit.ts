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
import { DEFAULT_QUALITY, faceStats, scoreQuality } from "./quality.js";
import { installNetworkGuard } from "./guard.js";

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
  /** Free every model. The kit cannot be used afterwards. */
  dispose(): void;
}

/** Library version. */
export const VERSION = "0.1.1";

export async function createFaceKit(options: FaceKitOptions = {}): Promise<FaceKit> {
  let assetsBase = options.assetsBase ?? "/face-kit/";
  if (!assetsBase.endsWith("/")) assetsBase += "/";
  const backend: Backend = options.backend ?? "auto";
  const numThreads = options.numThreads ?? 1;
  // Before any model code loads: block MediaPipe's usage logging (see guard.ts).
  installNetworkGuard(options.networkGuard ?? "auto", [new URL(assetsBase, globalThis.location?.href).origin]);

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
  const blaze = () => once("blaze", () => createBlazeFace(assetsBase));
  const landmarker = () => once("landmarker", () => createLandmarker(assetsBase));
  let disposed = false;

  const loaders: Record<Feature, () => Promise<unknown>> = {
    detect: () => Promise.all([yunet(), blaze()]),
    landmarks: () => landmarker(),
    quality: () => Promise.all([yunet(), blaze(), landmarker()]),
    embed: () => Promise.all([yunet(), sface()]),
  };
  const load = async (features: Feature[]) => {
    await Promise.all(features.map((f) => loaders[f]()));
  };

  const alive = () => {
    if (disposed) throw new Error("face-kit: this kit was disposed");
  };

  async function detectSource(s: Source, o: DetectOptions = {}): Promise<Face[]> {
    const minFacePx = o.minFacePx ?? 20;
    const minScore = o.minScore ?? 0.6;
    const regions = planRegions(s.width, s.height, minFacePx, o.tiles ?? "auto", o.maxTiles ?? 36);
    const [session, r] = await Promise.all([yunet(), ort()]);
    let faces = await detectYunet(r.ort, session, s, regions, minScore);
    if (o.blazeface !== false) faces = faces.concat(detectBlazeFace(await blaze(), s, Math.max(0.5, minScore)));
    faces = nms(faces, o.nmsIou ?? 0.3);
    const minSide = minFacePx * 0.7;
    return faces.filter((f) => Math.max(f.box.w, f.box.h) >= minSide).sort((a, b) => b.score - a.score);
  }

  async function withSource<T>(img: ImageInput, fn: (s: Source) => Promise<T>): Promise<T> {
    alive();
    const s = await toSource(img);
    try {
      return await fn(s);
    } finally {
      s.release();
    }
  }

  const kit: FaceKit = {
    DEFAULT_THRESHOLD,
    get backend() {
      return rt?.backend;
    },
    similarity,
    load,
    detect: (img, opts) => withSource(img, (s) => detectSource(s, opts)),
    landmarks: (img, face) => withSource(img, async (s) => runLandmarks(await landmarker(), s, face)),
    quality: (img, opts = {}) =>
      withSource(img, async (s) => {
        const t = { ...DEFAULT_QUALITY, ...opts.thresholds };
        const faces = await detectSource(s, { minFacePx: 40, tiles: false, ...opts.detect });
        const face = [...faces].sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];
        // Count only faces that are clearly in the shot: at least 35% of the main face's width.
        // Small faces far in the background do not fail a selfie.
        const inFrame = face ? faces.filter((f) => f.box.w >= face.box.w * 0.35) : faces;
        const stats = face ? faceStats(s, face) : undefined;
        const lm = face ? runLandmarks(await landmarker(), s, face) : null;
        return scoreQuality(inFrame, face, stats, lm, t, { width: s.width, height: s.height });
      }),
    embed: (img, face) =>
      withSource(img, async (s) => {
        if (!face?.keypoints || face.keypoints.length !== 5) throw new Error("face-kit: embed needs a Face with 5 keypoints (from detect)");
        const [session, r] = await Promise.all([sface(), ort()]);
        return runSFace(r.ort, session, alignFace(s, face));
      }),
    dispose() {
      disposed = true;
      for (const [key, p] of lazy) {
        p.then((m: any) => {
          if (key === "ort") return;
          if (typeof m?.release === "function") m.release();
          else if (typeof m?.close === "function") m.close();
        }).catch(() => {});
      }
      lazy.clear();
    },
  };

  await load(options.features ?? ["detect"]);
  return kit;
}

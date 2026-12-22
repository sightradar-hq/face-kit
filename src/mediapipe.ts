import type { Face, LandmarksResult } from "./types.js";
import { type Source, downscaled, grab, makeCanvas, ctx2d, clamp } from "./image.js";

import { fetchAsset } from "./assets.js";
import { FaceKitAssetError } from "./errors.js";

type Vision = typeof import("@mediapipe/tasks-vision");
type FaceDetector = import("@mediapipe/tasks-vision").FaceDetector;
type FaceLandmarker = import("@mediapipe/tasks-vision").FaceLandmarker;

let vision: Promise<{ mp: Vision; fileset: any; factory: unknown }> | undefined;

/**
 * tasks-vision reads globalThis.ModuleFactory when a task is created and then deletes it,
 * so task creation is serialised and the factory is put back before each one. The queue is global
 * because two copies of face-kit on one page (two plugins, say) share that same global.
 */
const QUEUE = "__faceKitMediaPipeQueue";
async function createTask<T>(assetsBase: string, make: (mp: Vision, fileset: any) => Promise<T>): Promise<T> {
  const { mp, fileset, factory } = await loadVision(assetsBase);
  const g = globalThis as any;
  const run: Promise<T> = Promise.resolve(g[QUEUE]).then(() => {
    (globalThis as any).ModuleFactory = factory;
    return make(mp, fileset);
  });
  g[QUEUE] = run.catch(() => {});
  return run;
}

function loadVision(assetsBase: string) {
  if (!vision) {
    vision = (async () => {
      const mp = await import("@mediapipe/tasks-vision");
      const base = assetsBase + "mediapipe/";
      // Load the ES-module build of MediaPipe's WASM loader ourselves. It sets globalThis.ModuleFactory,
      // which works the same on the main thread, in classic and module workers and in extensions.
      // An empty wasmLoaderPath tells tasks-vision not to inject its own <script> or importScripts call.
      let mod: any;
      try {
        mod = await import(/* @vite-ignore */ /* webpackIgnore: true */ base + "vision_wasm_module_internal.js");
      } catch (e) {
        throw new FaceKitAssetError(base + "vision_wasm_module_internal.js", String((e as any)?.message ?? e));
      }
      const factory = mod.default ?? (globalThis as any).ModuleFactory;
      if (typeof factory !== "function") throw new Error("face-kit: MediaPipe WASM loader did not load");
      const fileset = { wasmLoaderPath: "", wasmBinaryPath: base + "vision_wasm_module_internal.wasm" };
      return { mp, fileset, factory };
    })();
    vision.catch(() => (vision = undefined));
  }
  return vision;
}

/** Our own canvas for a task, so its WebGL context can be given back when the task closes. */
function taskCanvas(): OffscreenCanvas | undefined {
  return typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : undefined;
}

/**
 * MediaPipe leaves its WebGL context to the garbage collector. Browsers allow about 16 and then drop the
 * page's oldest one, so an app that opens and disposes kits could lose its own 3D view. Free it on close.
 */
function freeing<T extends { close(): void }>(task: T, canvas: OffscreenCanvas | undefined): T {
  const close = task.close.bind(task);
  task.close = () => {
    close();
    if (!canvas) return;
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  };
  return task;
}

export async function createBlazeFace(assetsBase: string): Promise<FaceDetector> {
  const model = await fetchAsset(assetsBase + "models/blaze_face_full_range.tflite");
  const canvas = taskCanvas();
  const task = await createTask(assetsBase, (mp, fileset) => mp.FaceDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: model, delegate: "CPU" },
    runningMode: "IMAGE",
    minDetectionConfidence: 0.5,
    minSuppressionThreshold: 0.3,
    ...(canvas ? { canvas: canvas as any } : {}),
  }));
  return freeing(task, canvas);
}

export async function createLandmarker(assetsBase: string): Promise<FaceLandmarker> {
  const model = await fetchAsset(assetsBase + "models/face_landmarker.task");
  const canvas = taskCanvas();
  const task = await createTask(assetsBase, (mp, fileset) => mp.FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: model, delegate: "CPU" },
    runningMode: "IMAGE",
    numFaces: 1,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
    minFaceDetectionConfidence: 0.4,
    minFacePresenceConfidence: 0.4,
    ...(canvas ? { canvas: canvas as any } : {}),
  }));
  return freeing(task, canvas);
}

/** BlazeFace full-range on a downscaled copy. Mouth corners are estimated from the mouth centre. */
export function detectBlazeFace(det: FaceDetector, s: Source, minScore: number): Face[] {
  const { canvas, scale } = downscaled(s, 1280);
  const res = det.detect(canvas as any);
  const k = 1 / scale;
  const out: Face[] = [];
  for (const d of res.detections) {
    const bb = d.boundingBox;
    const score = d.categories?.[0]?.score ?? 0;
    if (!bb || score < minScore) continue;
    const cw = (canvas as any).width, ch = (canvas as any).height;
    const kp = (d.keypoints ?? []).map((p) => [p.x * cw * k, p.y * ch * k] as [number, number]);
    const box = { x: bb.originX * k, y: bb.originY * k, w: bb.width * k, h: bb.height * k };
    let keypoints: [number, number][];
    if (kp.length >= 4) {
      // MediaPipe order: right eye, left eye, nose tip, mouth centre, right ear, left ear.
      const [re, le, nose, mouth] = kp;
      const dx = (le[0] - re[0]) * 0.42, dy = (le[1] - re[1]) * 0.42;
      keypoints = [re, le, nose, [mouth[0] - dx, mouth[1] - dy], [mouth[0] + dx, mouth[1] + dy]];
    } else {
      const { x, y, w, h } = box;
      keypoints = [
        [x + w * 0.33, y + h * 0.4], [x + w * 0.67, y + h * 0.4], [x + w * 0.5, y + h * 0.6],
        [x + w * 0.36, y + h * 0.78], [x + w * 0.64, y + h * 0.78],
      ];
    }
    out.push({ box, score, keypoints, source: "blazeface" });
  }
  return out;
}

const deg = (r: number) => (r * 180) / Math.PI;

/** Head pose from MediaPipe's column-major 4x4 matrix. Degrees; 0,0,0 faces the camera. */
export function poseFromMatrix(m: ArrayLike<number>): { yaw: number; pitch: number; roll: number } {
  const R = (i: number, j: number) => m[j * 4 + i];
  const yaw = deg(Math.asin(clamp(-R(2, 0), -1, 1)));
  const pitch = deg(Math.atan2(R(2, 1), R(2, 2)));
  const roll = deg(Math.atan2(R(1, 0), R(0, 0)));
  return { yaw, pitch, roll };
}

/**
 * Landmarks for one face. With a face box we crop around it (so it works on group photos);
 * without one we run on the whole image (downscaled to 1280 px) and take the first face.
 */
export function runLandmarks(lm: FaceLandmarker, s: Source, face?: Face): LandmarksResult | null {
  let sx = 0, sy = 0, sw = s.width, sh = s.height, cw: number, ch: number;
  let input: any;
  if (face) {
    const side = Math.max(face.box.w, face.box.h) * 2.0;
    const cx = face.box.x + face.box.w / 2, cy = face.box.y + face.box.h / 2;
    sx = cx - side / 2; sy = cy - side / 2; sw = side; sh = side;
    cw = ch = Math.round(clamp(side, 192, 512));
    const c = makeCanvas(cw, ch);
    const g = ctx2d(c, false);
    g.fillStyle = "#000"; g.fillRect(0, 0, cw, ch);
    g.imageSmoothingQuality = "high";
    g.drawImage(s.src, sx, sy, sw, sh, 0, 0, cw, ch);
    input = c;
  } else {
    const d = downscaled(s, 1280);
    input = d.canvas; cw = (d.canvas as any).width; ch = (d.canvas as any).height;
  }
  const res = lm.detect(input);
  const pts = res.faceLandmarks?.[0];
  if (!pts) return null;
  const kx = sw / cw, ky = sh / ch;
  const points = pts.map((p) => [sx + p.x * cw * kx, sy + p.y * ch * ky, p.z * cw * kx] as [number, number, number]);
  const blend = res.faceBlendshapes?.[0]?.categories;
  const blendshapes = blend ? Object.fromEntries(blend.map((c) => [c.categoryName, c.score])) : undefined;
  const matrix = Array.from(res.facialTransformationMatrixes?.[0]?.data ?? []);
  const pose = matrix.length === 16 ? poseFromMatrix(matrix) : { yaw: NaN, pitch: NaN, roll: NaN };
  return { points, blendshapes, matrix, pose };
}

export { grab };

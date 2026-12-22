/**
 * Adapter so face-kit can stand in as the quality engine of the <face-capture> element
 * (npm sightradar-face-capture, github.com/sightradar-hq/face-capture):
 *
 *   import { createFaceKitWorker } from "sightradar-face-kit/client";
 *   import { createQualityEngine } from "sightradar-face-kit/engine";
 *   el.engine = createQualityEngine(await createFaceKitWorker({ features: ["quality"] }));
 *
 * The report has the same shape as face-capture's own engine (checks, tips, measurements).
 */
import type { DetectOptions, QualityResult, QualityThresholds } from "./types.js";
import { num } from "./options.js";
import { SIDEWAYS, tooDark } from "./quality.js";

/** Same fields as face-capture's Thresholds. */
export interface CaptureThresholds {
  minFacePx: number;
  maxFaceRatio: number;
  minSharpness: number;
  minBrightness: number;
  minSceneWhite: number;
  minHighlight: number;
  maxBrightness: number;
  maxClipped: number;
  maxYaw: number;
  maxPitch: number;
  maxRoll: number;
  maxEyeBlink: number;
}

export const CAPTURE_DEFAULTS: Readonly<CaptureThresholds> = Object.freeze({
  minFacePx: 80,
  maxFaceRatio: 0.85,
  minSharpness: 15,
  minBrightness: 70,
  minSceneWhite: 140,
  minHighlight: 60,
  maxBrightness: 200,
  maxClipped: 0.2,
  maxYaw: 20,
  maxPitch: 25,
  maxRoll: 25,
  maxEyeBlink: 0.5,
});

export type CheckId = "singleFace" | "faceSize" | "inFrame" | "sharpness" | "brightness" | "pose" | "eyesOpen";

export interface CaptureCheck {
  id: CheckId;
  label: string;
  passed: boolean;
  value: string;
  tip?: string;
  short?: string;
  skipped?: boolean;
}

type Box = { x: number; y: number; w: number; h: number };

export interface CaptureReport {
  width: number;
  height: number;
  faceCount: number;
  face: {
    box: Box;
    sizePx: number;
    sharpness: number;
    brightness: number;
    highlight: number;
    clippedHigh: number;
    clippedLow: number;
    pose: { yaw: number; pitch: number; roll: number };
    eyeBlinkLeft: number;
    eyeBlinkRight: number;
  } | null;
  others?: Box[];
  sceneWhite?: number;
  passed: boolean;
  checks: CaptureCheck[];
  tips: string[];
}

/** Anything with face-kit's quality method: a FaceKit or a FaceKitWorker. */
export interface HasQuality {
  quality(img: any, opts?: { thresholds?: Partial<QualityThresholds>; detect?: DetectOptions }): Promise<QualityResult>;
  dispose?(): void;
}

export interface CaptureEngine {
  checkImage(input: ImageBitmap | Blob | ImageData | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas): Promise<CaptureReport>;
  checkVideoFrame(video: HTMLVideoElement, timestampMs: number): Promise<CaptureReport | null>;
  readonly thresholds: CaptureThresholds;
  setThresholds(t: Partial<CaptureThresholds>): void;
  dispose(): void;
}

const LABELS: Record<CheckId, string> = {
  singleFace: "One face only",
  faceSize: "Face size",
  inFrame: "Whole face in frame",
  sharpness: "Sharpness",
  brightness: "Light",
  pose: "Head straight",
  eyesOpen: "Eyes open",
};
const ORDER: CheckId[] = ["singleFace", "faceSize", "inFrame", "brightness", "sharpness", "pose", "eyesOpen"];
const r = Math.round;

/** Turn a face-kit QualityResult into a face-capture style report. */
export function toCaptureReport(q: QualityResult, t: CaptureThresholds): CaptureReport {
  const checks: CaptureCheck[] = [];
  const add = (id: CheckId, passed: boolean, value: string, tip?: string, short?: string) =>
    checks.push({ id, label: LABELS[id], passed, value, ...(passed ? {} : { tip, short }) });
  const n = q.checks.faceCount;
  if (n === 0) add("singleFace", false, "no face", "No face found. Face the camera, closer and in good light.", "Put your face in the oval");
  else if (n > 1) add("singleFace", false, `${n} faces`, "More than one face. Only one person should be in the photo.", "Only one person, please");
  else add("singleFace", true, "1 face");

  const f = q.face;
  const base = { width: q.width, height: q.height, faceCount: n, others: q.faces.filter((x) => x !== f).map((x) => x.box), sceneWhite: q.sceneWhite };
  if (!f) {
    for (const id of ORDER.slice(1)) checks.push({ id, label: LABELS[id], passed: false, skipped: true, value: "–" });
    return finish({ ...base, face: null }, checks);
  }
  const c = q.checks;
  add("faceSize", c.faceSizePx >= t.minFacePx, `${c.faceSizePx} px`, "Face too small. Move closer, or use a higher-resolution photo.", "Move closer");
  add(
    "inFrame",
    q.frame === "ok",
    q.frame === "close" ? "too close" : q.frame === "cut" ? "cut off" : "centred",
    q.frame === "close" ? "Too close. Move back a little so the whole head fits." : "Part of the face is cut off. Centre your face in the frame.",
    q.frame === "close" ? "Move back a little" : "Centre your face",
  );
  const dark = tooDark({ ...q, brightness: c.brightness }, { ...t, maxClippedLow: t.maxClipped });
  const bright = c.brightness > t.maxBrightness || q.clippedHigh > t.maxClipped;
  const clipped = Math.max(q.clippedHigh, q.clippedLow);
  add(
    "brightness",
    !dark && !bright,
    `${r(c.brightness)} / 255${clipped > 0.05 ? `, ${r(clipped * 100)}% clipped` : ""}`,
    dark ? "Too dark. Add light in front of the face, or face a window." : "Too bright. Avoid direct sun or flash on the face.",
    dark ? "More light on your face" : "Less direct light",
  );
  add("sharpness", c.sharpness >= t.minSharpness, `${r(c.sharpness)}`, "Blurry. Hold still, clean the lens and make sure the face is in focus.", "Hold still");
  const yaw = Number.isFinite(c.yaw) ? c.yaw : 90, pitch = Number.isFinite(c.pitch) ? c.pitch : 0, roll = Number.isFinite(c.roll) ? c.roll : 0;
  const noPose = q.unavailable?.includes("yaw");
  const poseOk = noPose || Math.abs(yaw) <= t.maxYaw && Math.abs(pitch) <= t.maxPitch && Math.abs(roll) <= t.maxRoll;
  const sideways = Math.abs(roll) > SIDEWAYS && Math.abs(roll) > t.maxRoll;
  const tip = sideways ? "The photo is on its side. Turn it so the head is upright."
    : Math.abs(yaw) > t.maxYaw ? "Head turned. Look straight at the camera."
    : Math.abs(pitch) > t.maxPitch ? "Chin up or down. Keep the camera at eye level and look straight ahead." : "Head tilted. Keep your head level.";
  const short = sideways ? "Hold the camera upright" : Math.abs(yaw) > t.maxYaw ? "Look straight at the camera" : Math.abs(pitch) > t.maxPitch ? "Keep your chin level" : "Keep your head level";
  if (noPose) checks.push({ id: "pose", label: LABELS.pose, passed: true, skipped: true, value: "not available in this browser" });
  else add("pose", poseOk, `yaw ${r(yaw)}°, pitch ${r(pitch)}°, roll ${r(roll)}°`, tip, short);
  const closed = Math.max(q.eyeBlinkLeft, q.eyeBlinkRight);
  const both = q.eyeBlinkLeft > t.maxEyeBlink && q.eyeBlinkRight > t.maxEyeBlink;
  if (q.unavailable?.includes("eyesOpen")) checks.push({ id: "eyesOpen", label: LABELS.eyesOpen, passed: true, skipped: true, value: "not available in this browser" });
  else add("eyesOpen", closed <= t.maxEyeBlink, closed <= t.maxEyeBlink ? "open" : both ? "closed" : "one closed",
    "Eyes closed. Open both eyes and look at the camera. Remove sunglasses.", "Open your eyes");
  return finish({
    ...base,
    face: {
      box: f.box, sizePx: c.faceSizePx, sharpness: c.sharpness, brightness: c.brightness, highlight: q.highlight,
      clippedHigh: q.clippedHigh, clippedLow: q.clippedLow, pose: { yaw, pitch, roll },
      eyeBlinkLeft: q.eyeBlinkLeft, eyeBlinkRight: q.eyeBlinkRight,
    },
  }, checks);
}

function finish(m: Omit<CaptureReport, "passed" | "checks" | "tips">, checks: CaptureCheck[]): CaptureReport {
  checks.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  return { ...m, passed: checks.every((c) => c.passed), checks, tips: checks.filter((c) => !c.passed && c.tip).map((c) => c.tip!) };
}

/** Wrap a FaceKit or FaceKitWorker as a <face-capture> quality engine. */
export function createQualityEngine(kit: HasQuality, thresholds: Partial<CaptureThresholds> = {}): CaptureEngine {
  const RANGE: Record<keyof CaptureThresholds, [number, number]> = {
    minFacePx: [0, 100000], maxFaceRatio: [0.05, 10], minSharpness: [0, 100000], minBrightness: [0, 255], minSceneWhite: [0, 256], minHighlight: [0, 255],
    maxBrightness: [0, 255], maxClipped: [0, 1], maxYaw: [0, 180], maxPitch: [0, 180], maxRoll: [0, 180], maxEyeBlink: [0, 1],
  };
  const merge = (base: CaptureThresholds, over: Partial<Record<keyof CaptureThresholds, unknown>>): CaptureThresholds => {
    const next = { ...base };
    for (const k of Object.keys(RANGE) as (keyof CaptureThresholds)[]) next[k] = num(k, over?.[k], base[k], RANGE[k][0], RANGE[k][1]);
    return next;
  };
  let t: CaptureThresholds = merge(CAPTURE_DEFAULTS, thresholds);
  let busy = false;
  const run = async (img: any) => {
    // Elements cannot be posted to a worker: turn them into an ImageBitmap first.
    if ((typeof HTMLImageElement !== "undefined" && img instanceof HTMLImageElement) ||
        (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) ||
        (typeof OffscreenCanvas !== "undefined" && img instanceof OffscreenCanvas)) {
      img = await createImageBitmap(img);
    }
    // face-kit itself only needs loose limits here; the adapter applies the real ones.
    const q = await kit.quality(img, { thresholds: { maxFaceRatio: t.maxFaceRatio } });
    return toCaptureReport(q, t);
  };
  return {
    get thresholds() { return t; },
    setThresholds(over) {
      t = merge(t, over);
    },
    async checkImage(input) {
      return run(input);
    },
    async checkVideoFrame(video) {
      if (busy || !video.videoWidth || video.readyState < 2) return null;
      busy = true;
      try {
        return await run(await createImageBitmap(video));
      } finally {
        busy = false;
      }
    },
    dispose() {
      kit.dispose?.();
    },
  };
}

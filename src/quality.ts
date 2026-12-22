import type { Box, Face, LandmarksResult, QualityChecks, QualityResult, QualityThresholds } from "./types.js";
import { type Source, areaAverage, ctx2d, shrink } from "./image.js";
import { num } from "./options.js";

export const DEFAULT_QUALITY: QualityThresholds = {
  faceCount: 1,
  minFacePx: 80,
  maxFaceRatio: 0.85,
  minSharpness: 15,
  minBrightness: 70,
  minSceneWhite: 140,
  minHighlight: 60,
  maxClippedLow: 0.2,
  maxBrightness: 210,
  maxYaw: 20,
  maxPitch: 25,
  maxRoll: 25,
  maxBlink: 0.5,
};

const RANGES: Record<keyof QualityThresholds, [number, number]> = {
  faceCount: [0, 100],
  minFacePx: [0, 100000],
  maxFaceRatio: [0.05, 10],
  minSharpness: [0, 100000],
  minBrightness: [0, 255],
  minSceneWhite: [0, 256],
  minHighlight: [0, 255],
  maxClippedLow: [0, 1],
  maxBrightness: [0, 255],
  maxYaw: [0, 180],
  maxPitch: [0, 180],
  maxRoll: [0, 180],
  maxBlink: [0, 1],
};

/** Defaults merged with overrides; each override is coerced with Number() and clamped. */
export function qualityThresholds(over: Partial<Record<keyof QualityThresholds, unknown>> = {}): QualityThresholds {
  const t = { ...DEFAULT_QUALITY };
  for (const k of Object.keys(RANGES) as (keyof QualityThresholds)[]) {
    const [lo, hi] = RANGES[k];
    t[k] = num(k, over?.[k], DEFAULT_QUALITY[k], lo, hi);
  }
  t.faceCount = Math.round(t.faceCount);
  return t;
}

export interface FaceStats {
  sharpness: number;
  /** Mean luma of the inner face (eyes to mouth, without hair and background). */
  brightness: number;
  /** The bright parts of the inner face: 95% of its pixels are darker than this. */
  highlight: number;
  /** The bright parts of the whole picture: 99% of it is darker than this. Shows how much light there is, whatever the skin tone. */
  sceneWhite: number;
  /** Share of face pixels at or above 250. */
  clippedHigh: number;
  /** Share of face pixels at or below 8. */
  clippedLow: number;
}

function laplacianVariance(g: Float32Array, W: number, H: number): number {
  let n = 0, m = 0, m2 = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const l = g[i - 1] + g[i + 1] + g[i - W] + g[i + W] - 4 * g[i];
      n++;
      m += l;
      m2 += l * l;
    }
  }
  const mean = m / Math.max(1, n);
  return m2 / Math.max(1, n) - mean * mean;
}

const SIDE = 128;

/** Luma of a region averaged down to w x h. See-through parts count as white. */
function lumaOf(s: Source, x: number, y: number, rw: number, rh: number, w: number, h: number): Float32Array {
  // The shrink must be the same in every browser: drawImage picks single pixels in Firefox
  // and WebKit, which reads as false sharpness (about 3x higher than Chromium for the same photo).
  const k = Math.min(1, 1024 / Math.max(rw, rh));
  // A region smaller than the result is enlarged smoothly first: repeated pixels would read as sharp edges.
  const cw = Math.max(w, Math.round(rw * k)), ch = Math.max(h, Math.round(rh * k));
  const px = areaAverage(ctx2d(shrink(s.src, x, y, rw, rh, cw, ch, "#fff")).getImageData(0, 0, cw, ch).data, cw, ch, w, h);
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 3) g[i] = 0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2];
  return g;
}

/** The value that a share p (0..1) of the pixels stay under. */
function percentile(g: Float32Array, p: number): number {
  const sorted = Float32Array.from(g).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
}

/**
 * The box the size, light and sharpness limits are about: around the face's landmarks, from forehead to chin.
 * Without landmarks (no WebGL) it is the detector's box, which is close to it.
 */
export function measuredBox(face: Face, lm: LandmarksResult | null): Box {
  if (!lm) return face.box;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const [x, y] of lm.points) { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y); }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/**
 * Light and sharpness of the face. Sharpness is measured on a 128 px crop of the inner face.
 * It is the Laplacian variance after the crop is normalised to a fixed contrast
 * (standard deviation 40), so a dark but sharp face fails only the light check.
 */
export function faceStats(s: Source, box: Box): FaceStats {
  const { x, y, w, h } = box;
  // Light and sharpness on the inner face (eyes to mouth), without hair and background: the same region
  // and size as sightradar-face-capture, so both give the same verdict.
  const inner = lumaOf(s, x + w * 0.15, y + h * 0.2, w * 0.7, h * 0.7, SIDE, SIDE);
  let sum = 0;
  for (const v of inner) sum += v;
  const mean = sum / inner.length;
  let v2 = 0;
  for (const v of inner) v2 += (v - mean) ** 2;
  // Below a std of 8 there is too little detail to normalise without amplifying noise.
  const norm = 40 / Math.max(Math.sqrt(v2 / inner.length), 8);
  const g = inner.map((v) => (v - mean) * norm);
  let hi = 0, lo = 0;
  for (const v of inner) {
    if (v >= 250) hi++;
    else if (v <= 8) lo++;
  }
  return {
    sharpness: laplacianVariance(g, SIDE, SIDE),
    brightness: mean,
    highlight: percentile(inner, 0.95),
    sceneWhite: percentile(lumaOf(s, 0, 0, s.width, s.height, SIDE, SIDE), 0.99),
    clippedHigh: hi / inner.length,
    clippedLow: lo / inner.length,
  };
}

/**
 * Too little light on the face? This judges the light, not the skin: a dark face in good light has a low
 * mean too, but it still has bright highlights and there are bright things around it. So a low mean only
 * counts when the whole picture is dim as well.
 */
export function tooDark(
  f: { brightness: number; highlight: number; sceneWhite: number; clippedLow: number },
  t: { minBrightness: number; minSceneWhite: number; minHighlight: number; maxClippedLow: number },
): boolean {
  return (f.brightness < t.minBrightness && f.sceneWhite < t.minSceneWhite) || f.highlight < t.minHighlight || f.clippedLow > t.maxClippedLow;
}

/**
 * A face found by its landmarks alone. The detectors only know faces that are roughly upright, so a photo on
 * its side looks empty to them; the landmark model still sees it. Only used for strongly turned faces.
 */
export function faceFromLandmarks(lm: LandmarksResult): Face | undefined {
  if (!(Math.abs(lm.pose.roll) > 45) || lm.points.length < 478) return undefined;
  const p = (i: number): [number, number] => [lm.points[i][0], lm.points[i][1]];
  return { box: measuredBox({ box: { x: 0, y: 0, w: 0, h: 0 } } as Face, lm), score: 0.5, keypoints: [p(468), p(473), p(1), p(61), p(291)], source: "blazeface" };
}

/** Past this tilt, in degrees, it is the photo that is turned, not the head. */
export const SIDEWAYS = 60;

const TIPS: Record<string, string> = {
  faceCount0: "No face found. Face the camera in good light.",
  faceCountN: "More than one face is in the photo. Make sure only you are in the frame.",
  faceSizePx: "Your face is too small. Move closer to the camera.",
  tooClose: "Too close. Move back a little so your whole head fits.",
  cutOff: "Part of your face is cut off. Centre your face in the frame.",
  sharpness: "The photo is blurry. Hold still and clean the lens.",
  brightnessLow: "Too dark. Face a window or a light.",
  brightnessHigh: "Too bright. Move out of direct light.",
  yaw: "Turn your head to face the camera.",
  pitch: "Keep your head level, not tilted up or down.",
  sideways: "The photo is on its side. Turn it so the head is upright.",
  roll: "Hold your head straight, not tilted to the side.",
  eyesOpen: "Keep your eyes open.",
};

/** Whether the face box is cut by an image edge or fills too much of the frame. */
export function frameCheck(face: Face, width: number, height: number, maxFaceRatio: number): "ok" | "cut" | "close" {
  const b = face.box;
  if (b.h > maxFaceRatio * height || b.w > maxFaceRatio * width) return "close";
  const margin = Math.max(2, 0.01 * Math.min(width, height));
  if (b.x < margin || b.y < margin || b.x + b.w > width - margin || b.y + b.h > height - margin) return "cut";
  return "ok";
}

export function scoreQuality(
  faces: Face[],
  face: Face | undefined,
  stats: FaceStats | undefined,
  lm: LandmarksResult | null,
  t: QualityThresholds,
  size: { width: number; height: number },
  landmarksUnavailable = false,
): QualityResult {
  const box = face ? measuredBox(face, lm) : { x: 0, y: 0, w: 0, h: 0 };
  const frame = face ? frameCheck(face, size.width, size.height, t.maxFaceRatio) : "ok";
  const blinkL = lm?.blendshapes?.eyeBlinkLeft ?? 0;
  const blinkR = lm?.blendshapes?.eyeBlinkRight ?? 0;
  const checks: QualityChecks = {
    faceCount: faces.length,
    faceSizePx: face ? Math.round(Math.min(box.w, box.h)) : 0,
    inFrame: !!face && frame === "ok",
    sharpness: stats ? Math.round(stats.sharpness * 10) / 10 : 0,
    brightness: stats ? Math.round(stats.brightness) : 0,
    yaw: lm ? Math.round(lm.pose.yaw * 10) / 10 : NaN,
    pitch: lm ? Math.round(lm.pose.pitch * 10) / 10 : NaN,
    roll: lm ? Math.round(lm.pose.roll * 10) / 10 : NaN,
    eyesOpen: lm?.blendshapes ? Math.max(blinkL, blinkR) < t.maxBlink : false,
  };
  const failed: (keyof QualityChecks)[] = [];
  const tips: string[] = [];
  const fail = (k: keyof QualityChecks, tip: string) => { failed.push(k); tips.push(tip); };
  if (faces.length === 0) fail("faceCount", TIPS.faceCount0);
  else if (faces.length !== t.faceCount) fail("faceCount", TIPS.faceCountN);
  if (face) {
    if (checks.faceSizePx < t.minFacePx) fail("faceSizePx", TIPS.faceSizePx);
    if (frame !== "ok") fail("inFrame", frame === "close" ? TIPS.tooClose : TIPS.cutOff);
    if (stats && tooDark(stats, t)) fail("brightness", TIPS.brightnessLow);
    else if (checks.brightness > t.maxBrightness) fail("brightness", TIPS.brightnessHigh);
    if (checks.sharpness < t.minSharpness) fail("sharpness", TIPS.sharpness);
    if (landmarksUnavailable) {
      // Pose and eyes need MediaPipe landmarks, which cannot run here: skip, do not fail.
    } else if (!lm) {
      fail("yaw", TIPS.yaw);
    } else {
      if (Math.abs(checks.yaw) > t.maxYaw) fail("yaw", TIPS.yaw);
      if (Math.abs(checks.pitch) > t.maxPitch) fail("pitch", TIPS.pitch);
      if (Math.abs(checks.roll) > t.maxRoll) fail("roll", Math.abs(checks.roll) > SIDEWAYS ? TIPS.sideways : TIPS.roll);
      if (!checks.eyesOpen) fail("eyesOpen", TIPS.eyesOpen);
    }
  }
  const unavailable: (keyof QualityChecks)[] = landmarksUnavailable && face ? ["yaw", "pitch", "roll", "eyesOpen"] : [];
  return {
    passed: failed.length === 0,
    unavailable,
    complete: unavailable.length === 0,
    checks,
    failed,
    tips,
    face,
    faces,
    width: size.width,
    height: size.height,
    highlight: Math.round(stats?.highlight ?? 0),
    sceneWhite: Math.round(stats?.sceneWhite ?? 0),
    clippedHigh: stats?.clippedHigh ?? 0,
    clippedLow: stats?.clippedLow ?? 0,
    eyeBlinkLeft: blinkL,
    eyeBlinkRight: blinkR,
    frame,
  };
}

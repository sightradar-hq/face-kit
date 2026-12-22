import type { Face, LandmarksResult, QualityChecks, QualityResult, QualityThresholds } from "./types.js";
import { type Source, areaAverage, ctx2d, shrink } from "./image.js";
import { num } from "./options.js";

export const DEFAULT_QUALITY: QualityThresholds = {
  faceCount: 1,
  minFacePx: 120,
  maxFaceRatio: 0.85,
  minSharpness: 40,
  minBrightness: 70,
  maxBrightness: 210,
  maxYaw: 20,
  maxPitch: 20,
  maxRoll: 15,
  maxBlink: 0.5,
};

const RANGES: Record<keyof QualityThresholds, [number, number]> = {
  faceCount: [0, 100],
  minFacePx: [0, 100000],
  maxFaceRatio: [0.05, 10],
  minSharpness: [0, 100000],
  minBrightness: [0, 255],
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
  brightness: number;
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

/**
 * Light and sharpness of the face, measured on a 128 px wide crop.
 * Sharpness is the Laplacian variance after the crop is normalised to a fixed contrast
 * (standard deviation 40), so a dark but sharp face fails only the light check.
 */
export function faceStats(s: Source, face: Face): FaceStats {
  const { x, y, w, h } = face.box;
  const W = 128;
  const H = Math.max(8, Math.round((128 * h) / Math.max(1, w)));
  // The shrink to 128 px must be the same in every browser: drawImage picks single pixels in Firefox
  // and WebKit, which reads as false sharpness (about 3x higher than Chromium for the same photo).
  const k = Math.min(1, 1024 / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
  const crop = shrink(s.src, x, y, w, h, cw, ch);
  const px = areaAverage(ctx2d(crop).getImageData(0, 0, cw, ch).data, cw, ch, W, H);
  const n = W * H;
  const g = new Float32Array(n);
  let sum = 0, hi = 0, lo = 0;
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const v = 0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2];
    g[i] = v;
    sum += v;
    if (v >= 250) hi++;
    else if (v <= 8) lo++;
  }
  const mean = sum / n;
  let v2 = 0;
  for (let i = 0; i < n; i++) v2 += (g[i] - mean) ** 2;
  const std = Math.sqrt(v2 / n);
  // Below a std of 8 there is too little detail to normalise without amplifying noise.
  const norm = 40 / Math.max(std, 8);
  for (let i = 0; i < n; i++) g[i] = (g[i] - mean) * norm;
  return { brightness: mean, sharpness: laplacianVariance(g, W, H), clippedHigh: hi / n, clippedLow: lo / n };
}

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
  const frame = face ? frameCheck(face, size.width, size.height, t.maxFaceRatio) : "ok";
  const blinkL = lm?.blendshapes?.eyeBlinkLeft ?? 0;
  const blinkR = lm?.blendshapes?.eyeBlinkRight ?? 0;
  const checks: QualityChecks = {
    faceCount: faces.length,
    faceSizePx: face ? Math.round(Math.min(face.box.w, face.box.h)) : 0,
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
    if (checks.brightness < t.minBrightness) fail("brightness", TIPS.brightnessLow);
    else if (checks.brightness > t.maxBrightness) fail("brightness", TIPS.brightnessHigh);
    if (checks.sharpness < t.minSharpness) fail("sharpness", TIPS.sharpness);
    if (landmarksUnavailable) {
      // Pose and eyes need MediaPipe landmarks, which cannot run here: skip, do not fail.
    } else if (!lm) {
      fail("yaw", TIPS.yaw);
    } else {
      if (Math.abs(checks.yaw) > t.maxYaw) fail("yaw", TIPS.yaw);
      if (Math.abs(checks.pitch) > t.maxPitch) fail("pitch", TIPS.pitch);
      if (Math.abs(checks.roll) > t.maxRoll) fail("roll", TIPS.roll);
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
    clippedHigh: stats?.clippedHigh ?? 0,
    clippedLow: stats?.clippedLow ?? 0,
    eyeBlinkLeft: blinkL,
    eyeBlinkRight: blinkR,
    frame,
  };
}

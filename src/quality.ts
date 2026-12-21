import type { Face, LandmarksResult, QualityChecks, QualityResult, QualityThresholds } from "./types.js";
import { type Source, grab } from "./image.js";

export const DEFAULT_QUALITY: QualityThresholds = {
  faceCount: 1,
  minFacePx: 120,
  minSharpness: 40,
  minBrightness: 70,
  maxBrightness: 210,
  maxYaw: 20,
  maxPitch: 20,
  maxRoll: 15,
  maxBlink: 0.5,
};

/** Mean luma (0..255) and Laplacian variance of the face, measured on a 128 px wide crop. */
export function faceStats(s: Source, face: Face): { sharpness: number; brightness: number } {
  const { x, y, w, h } = face.box;
  const W = 128;
  const H = Math.max(8, Math.round((128 * h) / Math.max(1, w)));
  const px = grab(s, x, y, w, h, W, H).data;
  const g = new Float32Array(W * H);
  let sum = 0;
  for (let i = 0, j = 0; i < W * H; i++, j += 4) {
    const v = 0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2];
    g[i] = v;
    sum += v;
  }
  let n = 0, m = 0, m2 = 0;
  for (let yy = 1; yy < H - 1; yy++) {
    for (let xx = 1; xx < W - 1; xx++) {
      const i = yy * W + xx;
      const l = g[i - 1] + g[i + 1] + g[i - W] + g[i + W] - 4 * g[i];
      n++;
      m += l;
      m2 += l * l;
    }
  }
  const mean = m / Math.max(1, n);
  return { brightness: sum / (W * H), sharpness: m2 / Math.max(1, n) - mean * mean };
}

const TIPS: Record<string, string> = {
  faceCount0: "No face found. Face the camera in good light.",
  faceCountN: "More than one face is in the photo. Make sure only you are in the frame.",
  faceSizePx: "Your face is too small. Move closer to the camera.",
  sharpness: "The photo is blurry. Hold still and clean the lens.",
  brightnessLow: "Too dark. Face a window or a light.",
  brightnessHigh: "Too bright. Move out of direct light.",
  yaw: "Turn your head to face the camera.",
  pitch: "Keep your head level, not tilted up or down.",
  roll: "Hold your head straight, not tilted to the side.",
  eyesOpen: "Keep your eyes open.",
};

export function scoreQuality(
  faces: Face[],
  face: Face | undefined,
  stats: { sharpness: number; brightness: number } | undefined,
  lm: LandmarksResult | null,
  t: QualityThresholds,
): QualityResult {
  const checks: QualityChecks = {
    faceCount: faces.length,
    faceSizePx: face ? Math.round(Math.min(face.box.w, face.box.h)) : 0,
    sharpness: stats ? Math.round(stats.sharpness * 10) / 10 : 0,
    brightness: stats ? Math.round(stats.brightness) : 0,
    yaw: lm ? Math.round(lm.pose.yaw * 10) / 10 : NaN,
    pitch: lm ? Math.round(lm.pose.pitch * 10) / 10 : NaN,
    roll: lm ? Math.round(lm.pose.roll * 10) / 10 : NaN,
    eyesOpen: lm?.blendshapes
      ? Math.max(lm.blendshapes.eyeBlinkLeft ?? 0, lm.blendshapes.eyeBlinkRight ?? 0) < t.maxBlink
      : false,
  };
  const failed: (keyof QualityChecks)[] = [];
  const tips: string[] = [];
  const fail = (k: keyof QualityChecks, tip: string) => { failed.push(k); tips.push(tip); };
  if (faces.length === 0) fail("faceCount", TIPS.faceCount0);
  else if (faces.length !== t.faceCount) fail("faceCount", TIPS.faceCountN);
  if (face) {
    if (checks.faceSizePx < t.minFacePx) fail("faceSizePx", TIPS.faceSizePx);
    if (checks.sharpness < t.minSharpness) fail("sharpness", TIPS.sharpness);
    if (checks.brightness < t.minBrightness) fail("brightness", TIPS.brightnessLow);
    else if (checks.brightness > t.maxBrightness) fail("brightness", TIPS.brightnessHigh);
    if (!lm) {
      fail("yaw", TIPS.yaw);
    } else {
      if (Math.abs(checks.yaw) > t.maxYaw) fail("yaw", TIPS.yaw);
      if (Math.abs(checks.pitch) > t.maxPitch) fail("pitch", TIPS.pitch);
      if (Math.abs(checks.roll) > t.maxRoll) fail("roll", TIPS.roll);
      if (!checks.eyesOpen) fail("eyesOpen", TIPS.eyesOpen);
    }
  }
  return { passed: failed.length === 0, checks, failed, tips, face };
}

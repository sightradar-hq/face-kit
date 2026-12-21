import type { Face } from "./types.js";
import { type Source, makeCanvas, ctx2d } from "./image.js";
import { num } from "./options.js";

type Session = import("onnxruntime-web").InferenceSession;
type Ort = typeof import("onnxruntime-web");

/** OpenCV's ArcFace-style 112x112 template for the five YuNet points. */
const TEMPLATE: [number, number][] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** Least-squares similarity transform (scale, rotation, shift) from src points to dst points. */
export function similarityTransform(src: [number, number][], dst: [number, number][]) {
  const n = src.length;
  let msx = 0, msy = 0, mdx = 0, mdy = 0;
  for (let i = 0; i < n; i++) { msx += src[i][0]; msy += src[i][1]; mdx += dst[i][0]; mdy += dst[i][1]; }
  msx /= n; msy /= n; mdx /= n; mdy /= n;
  let a = 0, b = 0, norm = 0;
  for (let i = 0; i < n; i++) {
    const xs = src[i][0] - msx, ys = src[i][1] - msy;
    const xd = dst[i][0] - mdx, yd = dst[i][1] - mdy;
    a += xs * xd + ys * yd;
    b += xs * yd - ys * xd;
    norm += xs * xs + ys * ys;
  }
  const c = a / norm, s = b / norm;
  const tx = mdx - (c * msx - s * msy);
  const ty = mdy - (s * msx + c * msy);
  return { c, s, tx, ty };
}

/** Align a face to the 112x112 SFace input. Returns RGBA pixels. */
export function alignFace(src: Source, face: Face): ImageData {
  // Stage 1: crop a square around the face at <= 2x the final size, so the warp does not alias.
  const side = Math.max(face.box.w, face.box.h) * 2;
  const cx = face.box.x + face.box.w / 2, cy = face.box.y + face.box.h / 2;
  const ox = cx - side / 2, oy = cy - side / 2;
  const cs = Math.max(112, Math.min(Math.round(side), 448));
  const k = cs / side;
  const crop = makeCanvas(cs, cs);
  const g1 = ctx2d(crop, false);
  g1.imageSmoothingQuality = "high";
  g1.drawImage(src.src, ox, oy, side, side, 0, 0, cs, cs);
  const pts = face.keypoints.map(([x, y]) => [(x - ox) * k, (y - oy) * k] as [number, number]);
  // Stage 2: similarity warp onto the template.
  const t = similarityTransform(pts, TEMPLATE);
  const out = makeCanvas(112, 112);
  const g2 = ctx2d(out);
  g2.imageSmoothingQuality = "high";
  g2.setTransform(t.c, t.s, -t.s, t.c, t.tx, t.ty);
  g2.drawImage(crop as CanvasImageSource, 0, 0);
  g2.setTransform(1, 0, 0, 1, 0, 0);
  return g2.getImageData(0, 0, 112, 112);
}

/** SFace embedding: RGB float NCHW 0..255 in, 128-d out, L2-normalised. */
export async function runSFace(ort: Ort, session: Session, aligned: ImageData): Promise<Float32Array> {
  const n = 112 * 112;
  const data = new Float32Array(3 * n);
  const p = aligned.data;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    data[i] = p[j];
    data[n + i] = p[j + 1];
    data[2 * n + i] = p[j + 2];
  }
  const input = new ort.Tensor("float32", data, [1, 3, 112, 112]);
  const out = await session.run({ [session.inputNames[0]]: input });
  const t = out[session.outputNames[0]];
  const v = Float32Array.from(t.data as Float32Array);
  (t as any).dispose?.();
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

/** Cosine similarity of two embeddings, -1..1. */
export function similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (!a || !b || typeof a.length !== "number" || typeof b.length !== "number") throw new TypeError("face-kit: similarity needs two embeddings");
  if (a.length !== b.length) throw new Error("face-kit: embeddings have different lengths");
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na * nb) || 1);
}

/** OpenCV's published cosine threshold for SFace (same person at or above). */
export const DEFAULT_THRESHOLD = 0.363;

/** True when similarity(a, b) reaches the threshold. The threshold may be a string; it is coerced and clamped to -1..1. */
export function isSamePerson(a: ArrayLike<number>, b: ArrayLike<number>, threshold: unknown = DEFAULT_THRESHOLD): boolean {
  return similarity(a, b) >= num("threshold", threshold, DEFAULT_THRESHOLD, -1, 1);
}

import type { Face } from "./types.js";
import { type Source, grab, makeCanvas } from "./image.js";
import { nms } from "./nms.js";

type Session = import("onnxruntime-web").InferenceSession;
type Ort = typeof import("onnxruntime-web");

export const YUNET_SIZE = 640;
const STRIDES = [8, 16, 32];

/** Pixels (RGBA) -> BGR float32 NCHW, 0..255, as OpenCV's blobFromImage does. */
function toBlob(d: ImageData): Float32Array {
  const n = d.width * d.height;
  const out = new Float32Array(3 * n);
  const p = d.data;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    out[i] = p[j + 2];
    out[n + i] = p[j + 1];
    out[2 * n + i] = p[j];
  }
  return out;
}

/** Run YuNet on one 640x640 input. Returns faces in input pixel coordinates. */
export async function runYunet(ort: Ort, session: Session, pixels: ImageData, minScore: number): Promise<Face[]> {
  const input = new ort.Tensor("float32", toBlob(pixels), [1, 3, YUNET_SIZE, YUNET_SIZE]);
  const out = await session.run({ [session.inputNames[0]]: input });
  const faces: Face[] = [];
  for (const stride of STRIDES) {
    const cls = out[`cls_${stride}`].data as Float32Array;
    const obj = out[`obj_${stride}`].data as Float32Array;
    const bbox = out[`bbox_${stride}`].data as Float32Array;
    const kps = out[`kps_${stride}`].data as Float32Array;
    const cols = YUNET_SIZE / stride;
    const rows = YUNET_SIZE / stride;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const cs = Math.min(1, Math.max(0, cls[idx]));
        const os = Math.min(1, Math.max(0, obj[idx]));
        const score = Math.sqrt(cs * os);
        if (score < minScore) continue;
        const cx = (c + bbox[idx * 4]) * stride;
        const cy = (r + bbox[idx * 4 + 1]) * stride;
        const w = Math.exp(bbox[idx * 4 + 2]) * stride;
        const h = Math.exp(bbox[idx * 4 + 3]) * stride;
        const keypoints: [number, number][] = [];
        for (let n = 0; n < 5; n++) {
          keypoints.push([(kps[idx * 10 + 2 * n] + c) * stride, (kps[idx * 10 + 2 * n + 1] + r) * stride]);
        }
        faces.push({ box: { x: cx - w / 2, y: cy - h / 2, w, h }, score, keypoints, source: "yunet" });
      }
    }
  }
  for (const k of Object.values(out)) (k as any).dispose?.();
  return nms(faces, 0.3);
}

export interface Region {
  sx: number; // source rect in original pixels
  sy: number;
  sw: number;
  sh: number;
  scale: number; // model px per original px
  edges: { l: boolean; t: boolean; r: boolean; b: boolean }; // true when the side is an image edge
}

/** Plan the passes: one whole-image pass plus overlapping tiles when small faces need them. */
export function planRegions(W: number, H: number, minFacePx: number, tiles: "auto" | false, maxTiles: number): Region[] {
  const full = Math.min(1, YUNET_SIZE / Math.max(W, H));
  const regions: Region[] = [{ sx: 0, sy: 0, sw: W, sh: H, scale: full, edges: { l: true, t: true, r: true, b: true } }];
  if (tiles !== "auto") return regions;
  // YuNet finds faces down to ~10 px of model input. Pick the scale that makes minFacePx ~12 px
  // (up to 2x upscaling for small photos with tiny faces).
  let scale = Math.min(2, 12 / Math.max(4, minFacePx));
  if (scale <= full * 1.25) return regions; // the whole-image pass already sees faces that small
  const overlap = 0.25;
  for (;;) {
    const tileSrc = YUNET_SIZE / scale; // tile side in original pixels
    const step = tileSrc * (1 - overlap);
    const nx = Math.max(1, Math.ceil((W - tileSrc) / step) + 1);
    const ny = Math.max(1, Math.ceil((H - tileSrc) / step) + 1);
    if (nx * ny <= maxTiles || scale <= full * 1.25) {
      if (scale <= full * 1.25) return regions;
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          const sx = nx === 1 ? 0 : Math.min(ix * step, Math.max(0, W - tileSrc));
          const sy = ny === 1 ? 0 : Math.min(iy * step, Math.max(0, H - tileSrc));
          const sw = Math.min(tileSrc, W - sx);
          const sh = Math.min(tileSrc, H - sy);
          regions.push({
            sx, sy, sw, sh, scale,
            edges: { l: sx <= 0, t: sy <= 0, r: sx + sw >= W - 0.5, b: sy + sh >= H - 0.5 },
          });
        }
      }
      return regions;
    }
    scale *= 0.85;
  }
}

/** Run YuNet over all regions and map faces back to original pixels. */
export async function detectYunet(
  ort: Ort,
  session: Session,
  s: Source,
  regions: Region[],
  minScore: number,
): Promise<Face[]> {
  const all: Face[] = [];
  const canvas = makeCanvas(YUNET_SIZE, YUNET_SIZE); // one for all tiles: phones limit total canvas memory
  for (const r of regions) {
    const w = Math.round(r.sw * r.scale);
    const h = Math.round(r.sh * r.scale);
    const px = grab(s, r.sx, r.sy, r.sw, r.sh, w, h, YUNET_SIZE, YUNET_SIZE, canvas);
    const faces = await runYunet(ort, session, px, minScore);
    const margin = 2;
    for (const f of faces) {
      const b = f.box;
      // Drop fragments cut by an inner tile edge: the neighbouring tile or the full pass sees them whole.
      if (!r.edges.l && b.x < margin) continue;
      if (!r.edges.t && b.y < margin) continue;
      if (!r.edges.r && b.x + b.w > w - margin) continue;
      if (!r.edges.b && b.y + b.h > h - margin) continue;
      if (b.x + b.w / 2 > w || b.y + b.h / 2 > h) continue; // centre in the black padding
      const k = 1 / r.scale;
      all.push({
        ...f,
        box: { x: r.sx + b.x * k, y: r.sy + b.y * k, w: b.w * k, h: b.h * k },
        keypoints: f.keypoints.map(([x, y]) => [r.sx + x * k, r.sy + y * k] as [number, number]),
      });
    }
  }
  return all;
}

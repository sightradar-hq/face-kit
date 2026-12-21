import type { Box, Face } from "./types.js";

export function iou(a: Box, b: Box): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const u = a.w * a.h + b.w * b.h - inter;
  return u > 0 ? inter / u : 0;
}

/** Fraction of the smaller box covered by the other one. */
export function overlapSmall(a: Box, b: Box): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const m = Math.min(a.w * a.h, b.w * b.h);
  return m > 0 ? inter / m : 0;
}

/**
 * Greedy NMS. Faces are sorted by score; YuNet faces win ties against BlazeFace
 * so the kept face has real 5-point landmarks. A box mostly inside a kept box of
 * similar size is also dropped (tile fragments).
 */
export function nms(faces: Face[], iouThr: number): Face[] {
  const rank = (f: Face) => f.score + (f.source === "yunet" ? 0.05 : 0);
  const sorted = [...faces].sort((a, b) => rank(b) - rank(a));
  const kept: Face[] = [];
  for (const f of sorted) {
    let dup = false;
    for (const k of kept) {
      if (iou(f.box, k.box) > iouThr) { dup = true; break; }
      const ratio = (f.box.w * f.box.h) / (k.box.w * k.box.h);
      if (ratio > 0.25 && ratio < 4 && overlapSmall(f.box, k.box) > 0.7) { dup = true; break; }
    }
    if (!dup) kept.push(f);
  }
  return kept;
}

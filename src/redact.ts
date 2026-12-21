import type { Box, Face, RedactOptions } from "./types.js";
import { makeCanvas, ctx2d, type Canvas2D, type AnyCanvas } from "./image.js";
import { num, oneOf } from "./options.js";

function padded(b: Box, pad: number, W: number, H: number): Box {
  const x = Math.max(0, Math.floor(b.x - b.w * pad));
  const y = Math.max(0, Math.floor(b.y - b.h * pad));
  const x2 = Math.min(W, Math.ceil(b.x + b.w * (1 + pad)));
  const y2 = Math.min(H, Math.ceil(b.y + b.h * (1 + pad)));
  return { x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y) };
}

let filterOk: boolean | undefined;
function canFilter(g: Canvas2D): boolean {
  if (filterOk === undefined) {
    const prev = (g as any).filter;
    try {
      (g as any).filter = "blur(2px)";
      filterOk = (g as any).filter === "blur(2px)";
    } catch {
      filterOk = false;
    }
    (g as any).filter = prev ?? "none";
  }
  return filterOk;
}

/**
 * Hide faces on a canvas in place. Pure drawing: no models, works on the main thread or in a worker.
 * Accepts a canvas or its 2D context. Boxes are in canvas pixels.
 */
export function redact(target: AnyCanvas | Canvas2D, faces: (Face | Box)[], opts: RedactOptions = {}): void {
  const g: Canvas2D = "getContext" in target ? ctx2d(target as AnyCanvas, false) : (target as Canvas2D);
  const W = g.canvas.width, H = g.canvas.height;
  const style = oneOf("style", opts.style, ["blur", "pixelate", "box"] as const, "blur");
  const shape = oneOf("shape", opts.shape, ["rect", "ellipse"] as const, "rect");
  const pad = num("pad", opts.pad, 0.2, 0, 2);
  const strength = num("strength", opts.strength, 0.25, 0.01, 2);
  const blocksOpt = num("blocks", opts.blocks, 8, 2, 256);
  for (const f of faces) {
    const b = padded("box" in f ? f.box : f, pad, W, H);
    if (b.w < 1 || b.h < 1) continue;
    g.save();
    if (shape === "ellipse") {
      g.beginPath();
      g.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
      g.clip();
    }
    if (style === "box") {
      g.fillStyle = opts.color ?? "#000";
      g.fillRect(b.x, b.y, b.w, b.h);
    } else if (style === "pixelate") {
      const blocks = Math.round(blocksOpt);
      const bw = blocks, bh = Math.max(2, Math.round((blocks * b.h) / b.w));
      const small = makeCanvas(bw, bh);
      const sg = ctx2d(small, false);
      sg.imageSmoothingEnabled = true;
      sg.imageSmoothingQuality = "medium";
      sg.drawImage(g.canvas as CanvasImageSource, b.x, b.y, b.w, b.h, 0, 0, bw, bh);
      g.imageSmoothingEnabled = false;
      g.drawImage(small as CanvasImageSource, 0, 0, bw, bh, b.x, b.y, b.w, b.h);
    } else {
      const radius = Math.max(4, Math.min(b.w, b.h) * strength);
      // Copy the region with a margin so the blur does not pull in transparent pixels.
      const m = Math.ceil(radius * 2);
      const sx = Math.max(0, b.x - m), sy = Math.max(0, b.y - m);
      const sw = Math.min(W, b.x + b.w + m) - sx, sh = Math.min(H, b.y + b.h + m) - sy;
      const tmp = makeCanvas(sw, sh);
      const tg = ctx2d(tmp, false);
      if (canFilter(tg)) {
        tg.drawImage(g.canvas as CanvasImageSource, sx, sy, sw, sh, 0, 0, sw, sh);
        const tmp2 = makeCanvas(sw, sh);
        const t2 = ctx2d(tmp2, false);
        (t2 as any).filter = `blur(${radius}px)`;
        t2.drawImage(tmp as CanvasImageSource, 0, 0);
        // Edge pixels of the copy blur towards transparent; draw twice to keep them opaque.
        t2.drawImage(tmp as CanvasImageSource, 0, 0);
        g.drawImage(tmp2 as CanvasImageSource, b.x - sx, b.y - sy, b.w, b.h, b.x, b.y, b.w, b.h);
      } else {
        // Fallback for engines without ctx.filter: downscale hard, then upscale smoothly.
        const k = Math.max(2, Math.round(radius / 2));
        const dw = Math.max(1, Math.round(b.w / k)), dh = Math.max(1, Math.round(b.h / k));
        const small = makeCanvas(dw, dh);
        const sg = ctx2d(small, false);
        sg.imageSmoothingQuality = "high";
        sg.drawImage(g.canvas as CanvasImageSource, b.x, b.y, b.w, b.h, 0, 0, dw, dh);
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = "high";
        g.drawImage(small as CanvasImageSource, 0, 0, dw, dh, b.x, b.y, b.w, b.h);
      }
    }
    g.restore();
  }
}

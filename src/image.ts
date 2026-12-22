import type { ImageInput } from "./types.js";

export type Drawable = CanvasImageSource & { width?: number; height?: number };
export type Canvas2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

export interface Source {
  src: Drawable;
  width: number;
  height: number;
  /** Call when done if we created the bitmap. */
  release(): void;
}

export function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

export function ctx2d(c: AnyCanvas, willRead = true): Canvas2D {
  const ctx = (c as OffscreenCanvas).getContext("2d", { willReadFrequently: willRead }) as Canvas2D | null;
  if (!ctx) throw new Error("face-kit: 2D canvas is not available");
  return ctx;
}

function dims(x: any): [number, number] {
  if (typeof VideoFrame !== "undefined" && x instanceof VideoFrame) return [x.displayWidth, x.displayHeight];
  if (typeof HTMLVideoElement !== "undefined" && x instanceof HTMLVideoElement) return [x.videoWidth, x.videoHeight];
  if (typeof HTMLImageElement !== "undefined" && x instanceof HTMLImageElement) return [x.naturalWidth, x.naturalHeight];
  return [x.width, x.height];
}

/** Turn any supported input into something drawImage accepts. Blobs honour EXIF orientation. */
export async function toSource(img: ImageInput): Promise<Source> {
  if (typeof Blob !== "undefined" && img instanceof Blob) {
    const bmp = await createImageBitmap(img, { imageOrientation: "from-image" } as ImageBitmapOptions);
    return { src: bmp, width: bmp.width, height: bmp.height, release: () => bmp.close() };
  }
  if (typeof ImageData !== "undefined" && img instanceof ImageData) {
    const bmp = await createImageBitmap(img);
    return { src: bmp, width: bmp.width, height: bmp.height, release: () => bmp.close() };
  }
  if (typeof HTMLImageElement !== "undefined" && img instanceof HTMLImageElement && !img.complete) {
    await img.decode();
  }
  const [width, height] = dims(img);
  if (!width || !height) throw new Error("face-kit: image has no size (not loaded yet?)");
  return { src: img as Drawable, width, height, release: () => {} };
}

/**
 * Shrink a region to dw x dh by halving, so every output pixel is an average of its area.
 * One big drawImage step only does that in Chromium: Firefox and WebKit pick single pixels.
 */
export function shrink(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, dw: number, dh: number, background?: string): AnyCanvas {
  let w = Math.max(dw, Math.ceil(sw / 2)), h = Math.max(dh, Math.ceil(sh / 2));
  let from = src, x = sx, y = sy, fw = sw, fh = sh;
  for (;;) {
    const c = makeCanvas(w, h);
    const g = ctx2d(c, false);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "medium";
    if (background) { g.fillStyle = background; g.fillRect(0, 0, w, h); }
    g.drawImage(from, x, y, fw, fh, 0, 0, w, h);
    if (w === dw && h === dh) return c;
    from = c as CanvasImageSource; x = 0; y = 0; fw = w; fh = h;
    w = Math.max(dw, Math.ceil(w / 2)); h = Math.max(dh, Math.ceil(h / 2));
  }
}

/** Area-average RGBA pixels down to dw x dh on the CPU, so the result is the same in every browser. */
export function areaAverage(px: Uint8ClampedArray, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh * 3);
  const spans = (from: number, to: number) => Array.from({ length: to }, (_, i) => {
    const a = (i * from) / to, b = ((i + 1) * from) / to;
    const idx: [number, number][] = [];
    for (let k = Math.floor(a); k < Math.min(from, Math.ceil(b)); k++) idx.push([k, Math.min(b, k + 1) - Math.max(a, k)]);
    return idx;
  });
  const xs = spans(sw, dw), ys = spans(sh, dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, t = 0;
      for (const [j, wy] of ys[y]) {
        for (const [i, wx] of xs[x]) {
          const p = (j * sw + i) * 4, w = wx * wy;
          r += px[p] * w; g += px[p + 1] * w; b += px[p + 2] * w; t += w;
        }
      }
      const o = (y * dw + x) * 3;
      out[o] = r / t; out[o + 1] = g / t; out[o + 2] = b / t;
    }
  }
  return out;
}

/** Draw a region of the source scaled into a w x h canvas and return its pixels. */
export function grab(
  s: Source,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  w: number,
  h: number,
  outW = w,
  outH = h,
  c: AnyCanvas = makeCanvas(outW, outH), // pass one of size outW x outH to reuse it
): ImageData {
  const g = ctx2d(c);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#000";
  g.fillRect(0, 0, outW, outH);
  g.drawImage(s.src, sx, sy, sw, sh, 0, 0, w, h);
  return g.getImageData(0, 0, outW, outH);
}

/** A downscaled copy (longest side <= maxSide) as a canvas, for MediaPipe. */
export function downscaled(s: Source, maxSide: number): { canvas: AnyCanvas; scale: number } {
  const scale = Math.min(1, maxSide / Math.max(s.width, s.height));
  const w = Math.max(1, Math.round(s.width * scale));
  const h = Math.max(1, Math.round(s.height * scale));
  const c = makeCanvas(w, h);
  const g = ctx2d(c, false);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.drawImage(s.src, 0, 0, s.width, s.height, 0, 0, w, h);
  return { canvas: c, scale };
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

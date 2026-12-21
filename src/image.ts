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
): ImageData {
  const c = makeCanvas(outW, outH);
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

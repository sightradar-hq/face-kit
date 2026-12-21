import type { ImageMetadata, StripOptions } from "./types.js";
import { makeCanvas, ctx2d } from "./image.js";

async function exifr() {
  const m: any = await import("exifr");
  return m.default ?? m;
}

/** Read EXIF, GPS, XMP and IPTC from a JPEG, PNG, WebP, HEIC or TIFF file. Never throws on a file with no metadata. */
export async function readMetadata(blob: Blob): Promise<ImageMetadata> {
  const ex = await exifr();
  let raw: Record<string, unknown> = {};
  try {
    raw = (await ex.parse(blob, {
      tiff: true, exif: true, gps: true, xmp: true, iptc: true, ifd1: true, interop: true,
      icc: false, jfif: false, ihdr: false, mergeOutput: true, translateValues: true, reviveValues: true,
    })) ?? {};
  } catch {
    raw = {};
  }
  const r = raw as any;
  const out: ImageMetadata = { raw, hasMetadata: Object.keys(raw).length > 0 };
  if (typeof r.latitude === "number" && typeof r.longitude === "number") {
    out.gps = { latitude: r.latitude, longitude: r.longitude };
    if (typeof r.GPSAltitude === "number") out.gps.altitude = r.GPSAltitude;
  }
  const camera = { make: r.Make, model: r.Model, lens: r.LensModel, software: r.Software };
  if (Object.values(camera).some(Boolean)) out.camera = camera;
  const d = r.DateTimeOriginal ?? r.CreateDate ?? r.ModifyDate;
  if (d instanceof Date) out.date = d;
  return out;
}

const KEEP = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * Re-encode the image through a canvas, which writes a new file with no EXIF, GPS, XMP, IPTC
 * or maker notes. The EXIF orientation is applied to the pixels first, so the photo stays upright.
 * Note: the colour profile is not carried over (the output is sRGB).
 */
export async function stripMetadata(blob: Blob, opts: StripOptions = {}): Promise<Blob> {
  const type = opts.type ?? (KEEP.has(blob.type) ? (blob.type as StripOptions["type"]) : "image/jpeg")!;
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" } as ImageBitmapOptions);
  try {
    const c = makeCanvas(bmp.width, bmp.height);
    const g = ctx2d(c, false);
    g.drawImage(bmp, 0, 0);
    const quality = opts.quality ?? 0.92;
    if ("convertToBlob" in c) return await (c as OffscreenCanvas).convertToBlob({ type, quality });
    return await new Promise<Blob>((res, rej) =>
      (c as HTMLCanvasElement).toBlob((b) => (b ? res(b) : rej(new Error("face-kit: encode failed"))), type, quality),
    );
  } finally {
    bmp.close();
  }
}

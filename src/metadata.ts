import type { ImageMetadata, StripOptions } from "./types.js";
import { makeCanvas, ctx2d } from "./image.js";
import { detectFormat, stripMetadataBytes, webpMetadata } from "./lossless.js";
import { num, oneOf } from "./options.js";

async function exifr() {
  const m: any = await import("exifr");
  return m.default ?? m;
}

/** Read EXIF, GPS, XMP and IPTC from a JPEG, PNG, WebP, HEIC or TIFF file. Never throws on a file with no metadata. */
export async function readMetadata(blob: Blob): Promise<ImageMetadata> {
  const ex = await exifr();
  let format: ImageMetadata["format"] = "unknown";
  try {
    format = detectFormat(new Uint8Array(await blob.slice(0, 256).arrayBuffer()));
  } catch { /* unreadable: stays unknown */ }
  let raw: Record<string, unknown> = {};
  try {
    raw = (await ex.parse(blob, {
      tiff: true, exif: true, gps: true, xmp: true, iptc: true, ifd1: true, interop: true,
      icc: false, jfif: false, ihdr: false, mergeOutput: true, translateValues: true, reviveValues: true,
    })) ?? {};
  } catch {
    raw = {};
  }
  // exifr does not read WebP containers: pull their EXIF and XMP chunks out ourselves.
  if (Object.keys(raw).length === 0 && format === "webp") {
    try {
      const w = webpMetadata(new Uint8Array(await blob.arrayBuffer()));
      if (w.exif) {
        try { raw = { ...((await ex.parse(w.exif, { tiff: true, exif: true, gps: true, mergeOutput: true, translateValues: true, reviveValues: true })) ?? {}) }; } catch { raw = { EXIF: "unreadable" }; }
        if (Object.keys(raw).length === 0) raw = { EXIF: `${w.exif.length} bytes` };
      }
      if (w.xmp) raw = { ...raw, XMP: w.xmp };
    } catch { /* keep what we have */ }
  }
  // exifr reports trouble as a field called "errors"; that is not something the photo gives away.
  if (Array.isArray(raw.errors)) raw = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== "errors"));
  const r = raw as any;
  // An orientation-only EXIF block (kept by the lossless strip so photos stay upright) is not personal metadata.
  const personal = Object.keys(raw).filter((k) => !STRUCTURAL.has(k));
  const out: ImageMetadata = { format, raw, hasMetadata: personal.length > 0 };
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

const STRUCTURAL = new Set(["Orientation"]);
const KEEP = new Set(["image/jpeg", "image/png", "image/webp"]);
const MIME = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;

/**
 * Remove EXIF, GPS, XMP, IPTC, comments and maker notes from a photo.
 *
 * Lossless (the default for JPEG, PNG and WebP): the metadata blocks are cut out and the image
 * data is copied byte for byte, so there is no re-compression and the pixels are identical.
 * The colour profile is kept, and a JPEG or PNG stored rotated keeps a tiny EXIF block that holds only
 * the orientation, so it still displays upright.
 *
 * Re-encode (other formats such as HEIC, `lossless: false`, or a different output `type`):
 * the image is drawn on a canvas and saved again. EXIF orientation is applied to the pixels,
 * the output is sRGB, and JPEG/WebP are re-compressed at `quality`.
 */
export async function stripMetadata(blob: Blob, opts: StripOptions = {}): Promise<Blob> {
  const lossless = opts.lossless === undefined || opts.lossless === null ? undefined
    : typeof opts.lossless === "string" ? !["false", "0", "no", "off", ""].includes(String(opts.lossless).trim().toLowerCase()) : Boolean(opts.lossless);
  opts = {
    ...opts,
    lossless,
    type: opts.type ? oneOf("type", opts.type, ["image/jpeg", "image/png", "image/webp"] as const, "image/jpeg") : undefined,
    quality: num("quality", opts.quality, 0.92, 0, 1),
  };
  if (opts.lossless !== false) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const format = detectFormat(bytes);
    if ((format === "jpeg" || format === "png" || format === "webp") && (!opts.type || opts.type === MIME[format])) {
      try {
        const res = stripMetadataBytes(bytes);
        if (res) return new Blob([res.bytes as BlobPart], { type: MIME[format] });
      } catch (e) {
        // A cut-off or slightly damaged file that browsers can still show: re-encode what they show.
        if (opts.lossless === true) throw e;
      }
    } else if (opts.lossless === true) {
      throw new Error(`face-kit: lossless strip supports JPEG, PNG and WebP in their own format (got ${format}${opts.type ? " -> " + opts.type : ""})`);
    }
  }
  return reencode(blob, opts);
}

async function reencode(blob: Blob, opts: StripOptions): Promise<Blob> {
  const type = opts.type ?? (KEEP.has(blob.type) ? (blob.type as StripOptions["type"]) : "image/jpeg")!;
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" } as ImageBitmapOptions);
  try {
    const c = makeCanvas(bmp.width, bmp.height);
    const g = ctx2d(c, false);
    if (type === "image/jpeg") {
      // JPEG has no transparency: without this, see-through areas of a GIF, AVIF or PNG turn black.
      g.fillStyle = "#fff";
      g.fillRect(0, 0, bmp.width, bmp.height);
    }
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

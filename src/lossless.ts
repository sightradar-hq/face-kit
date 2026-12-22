// Lossless metadata removal for JPEG, PNG and WebP.
//
// The image data itself is copied byte for byte, so there is no re-compression.
// Only the containers that carry metadata are dropped:
//   JPEG: APP1 (EXIF, XMP), APP2 except the ICC colour profile, APP3-APP13
//         (APP13 holds IPTC), APP15, COM, and anything after the end-of-image
//         marker (some phones append a second picture there with its own EXIF).
//   PNG:  tEXt, zTXt, iTXt, eXIf, tIME and any non-standard chunk.
//   WebP: EXIF and XMP chunks; the VP8X flags are updated to match.
// The colour profile is kept so colours look the same. A JPEG or PNG that was
// stored rotated keeps a tiny EXIF block holding only the orientation value,
// so it still displays upright; nothing else is kept.
//
// Pure functions over Uint8Array, so they run on the main thread, in a worker or in Node.
// Ported from SightRadar's photo-privacy-inspector extension (MIT).

export type ImageFormat = "jpeg" | "png" | "webp" | "gif" | "avif" | "heic" | "tiff" | "bmp" | "unknown";

export function detectFormat(bytes: Uint8Array): ImageFormat {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "webp";
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return "gif";
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === "ftyp") {
    // The same box starts MP4 videos, so look at the brands: the main one, then the compatible ones.
    const size = Math.min(bytes.length, ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0, 256);
    const brands = [ascii(bytes, 8, 4)];
    for (let i = 16; i + 4 <= size; i += 4) brands.push(ascii(bytes, i, 4));
    if (brands.some((b) => b === "avif" || b === "avis")) return "avif";
    if (brands.some((b) => /^(hei[cxms]|hev[cxms]|mif1|msf1)$/.test(b))) return "heic";
    return "unknown";
  }
  // Byte order, then 42 (or 43 for BigTIFF). Many camera raw files are TIFF files too.
  if (bytes.length >= 4) {
    const h = [bytes[0], bytes[1], bytes[2], bytes[3]].join();
    if (h === "73,73,42,0" || h === "77,77,0,42" || h === "73,73,43,0" || h === "77,77,0,43") return "tiff";
  }
  // "BM", then a file size and two reserved shorts that are zero.
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d && !(bytes[6] | bytes[7] | bytes[8] | bytes[9])) return "bmp";
  return "unknown";
}

/** Orientation (1-8) from an EXIF block, starting at its TIFF header. 0 when there is none. */
export function exifOrientation(t: Uint8Array): number {
  if (t.length < 14) return 0;
  const le = t[0] === 0x49;
  if (!(le ? t[1] === 0x49 : t[0] === 0x4d && t[1] === 0x4d)) return 0;
  const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const ifd = dv.getUint32(4, le);
  if (ifd + 2 > t.length) return 0;
  const n = dv.getUint16(ifd, le);
  for (let i = 0, p = ifd + 2; i < n && p + 12 <= t.length; i++, p += 12) {
    if (dv.getUint16(p, le) !== 0x0112) continue;
    const v = dv.getUint16(p + 8, le);
    return v >= 1 && v <= 8 ? v : 0;
  }
  return 0;
}

/** Formats this module can clean without re-encoding. */
export const LOSSLESS_FORMATS = new Set(["jpeg", "png", "webp"]);

export interface LosslessResult {
  bytes: Uint8Array;
  format: "jpeg" | "png" | "webp";
  /** Names of the blocks that were dropped. */
  removed: string[];
}

/**
 * Remove metadata without re-encoding. Returns null when the format is not JPEG, PNG or WebP.
 * A JPEG or PNG stored rotated keeps a tiny EXIF block with only its orientation, read from the file.
 * For JPEG, `orientation` overrides the value from the file (1 keeps none).
 */
export function stripMetadataBytes(bytes: Uint8Array, opts: { orientation?: number } = {}): LosslessResult | null {
  const format = detectFormat(bytes);
  if (format === "jpeg") return { format, ...stripJpeg(bytes, opts.orientation) };
  if (format === "png") return { format, ...stripPng(bytes) };
  if (format === "webp") return { format, ...stripWebp(bytes) };
  return null;
}

function ascii(bytes: Uint8Array, start: number, len: number): string {
  let s = "";
  for (let i = start; i < start + len && i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// ---------------------------------------------------------------- JPEG

const JPEG_NAMES: Record<number, string> = {
  0xe0: "thumbnail (APP0 JFXX)",
  0xe1: "EXIF/XMP (APP1)",
  0xe2: "APP2",
  0xed: "IPTC/Photoshop (APP13)",
  0xfe: "comment",
};

function stripJpeg(bytes: Uint8Array, orientation?: number) {
  const parts: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
  const removed: string[] = [];
  let i = 2;
  let insertedOrientation = false;
  const wanted = Number.isInteger(orientation) ? orientation! : jpegOrientation(bytes);
  const orient = wanted >= 2 && wanted <= 8 ? wanted : 0;

  const pushOrientation = () => {
    if (orient && !insertedOrientation) {
      parts.push(orientationApp1(orient));
      insertedOrientation = true;
    }
  };

  while (i < bytes.length) {
    if (bytes[i] !== 0xff) throw new Error("Not a valid JPEG: expected a marker at byte " + i);
    // Fill bytes (0xFF 0xFF ...) are allowed before a marker.
    let m = i + 1;
    while (m < bytes.length && bytes[m] === 0xff) m++;
    const marker = bytes[m];
    const segStart = i;
    i = m + 1;

    if (marker === 0xd9) {
      // EOI: stop here, drop anything appended after the image.
      parts.push(bytes.subarray(segStart, i));
      if (i < bytes.length) removed.push("data after end of image");
      return { bytes: concat(parts), removed };
    }
    if (marker >= 0xd0 && marker <= 0xd7) {
      parts.push(bytes.subarray(segStart, i));
      continue;
    }
    if (i + 2 > bytes.length) throw new Error("Truncated JPEG");
    const len = (bytes[i] << 8) | bytes[i + 1];
    const segEnd = i + len;
    if (segEnd > bytes.length) throw new Error("Truncated JPEG segment");
    const seg = bytes.subarray(segStart, segEnd);

    let keep = true;
    if (marker === 0xe1) keep = false;
    else if (marker === 0xe2) keep = ascii(bytes, i + 2, 12) === "ICC_PROFILE\0";
    else if (marker >= 0xe3 && marker <= 0xed) keep = false;
    else if (marker === 0xef) keep = false;
    else if (marker === 0xfe) keep = false;
    else if (marker === 0xe0) keep = ascii(bytes, i + 2, 5) !== "JFXX\0"; // JFXX only holds a thumbnail
    // APP0 (JFIF) and APP14 (Adobe colour transform) stay: decoders need them.

    if (keep) {
      // Put the orientation block straight after APP0 (or first, if there is none).
      if (marker !== 0xe0) pushOrientation();
      parts.push(seg);
    } else {
      removed.push(JPEG_NAMES[marker] || "APP" + (marker - 0xe0));
    }
    i = segEnd;

    if (marker === 0xda) {
      // Start of scan: copy entropy-coded data up to the next real marker.
      let j = i;
      while (j < bytes.length) {
        if (bytes[j] === 0xff) {
          const n = bytes[j + 1];
          if (n !== 0x00 && n !== 0xff && !(n >= 0xd0 && n <= 0xd7)) break;
        }
        j++;
      }
      parts.push(bytes.subarray(i, j));
      i = j;
    }
  }
  // No EOI found: keep what we have.
  return { bytes: concat(parts), removed: [...new Set(removed)] };
}

/** Orientation from the first EXIF segment before the image data; 0 when there is none. */
function jpegOrientation(bytes: Uint8Array): number {
  let i = 2;
  while (i + 4 <= bytes.length && bytes[i] === 0xff) {
    if (bytes[i + 1] === 0xff) { i++; continue; }
    const marker = bytes[i + 1];
    if (marker === 0xda || marker === 0xd9) return 0;
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker === 0xe1 && ascii(bytes, i + 4, 6) === "Exif\0\0") return exifOrientation(bytes.subarray(i + 10, i + 2 + len));
    i += 2 + len;
  }
  return 0;
}

/** A minimal TIFF block with one IFD0 entry, Orientation: header (MM, 42, offset 8), 1 entry, next IFD 0. */
function orientationTiff(orientation: number): Uint8Array {
  const tiff = new Uint8Array(8 + 2 + 12 + 4);
  const dv = new DataView(tiff.buffer);
  tiff[0] = 0x4d;
  tiff[1] = 0x4d;
  dv.setUint16(2, 42);
  dv.setUint32(4, 8);
  dv.setUint16(8, 1); // one entry
  dv.setUint16(10, 0x0112); // Orientation
  dv.setUint16(12, 3); // SHORT
  dv.setUint32(14, 1); // count
  dv.setUint16(18, orientation);
  dv.setUint32(22, 0); // no next IFD
  return tiff;
}

/** A minimal APP1 EXIF segment: Orientation only. */
function orientationApp1(orientation: number): Uint8Array {
  const tiff = orientationTiff(orientation);
  const header = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]);
  const len = 2 + header.length + tiff.length;
  return concat([new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff]), header, tiff]);
}

// ---------------------------------------------------------------- PNG

const PNG_KEEP = new Set([
  "IHDR", "PLTE", "IDAT", "IEND", "tRNS", "cHRM", "gAMA", "iCCP", "sBIT", "sRGB",
  "cICP", "mDCV", "cLLI", "bKGD", "pHYs", "acTL", "fcTL", "fdAT", "hIST", "sPLT",
]);

/** A minimal eXIf chunk: Orientation only. */
function orientationExifChunk(orientation: number): Uint8Array {
  const tiff = orientationTiff(orientation);
  const chunk = new Uint8Array(12 + tiff.length);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, tiff.length);
  chunk.set([0x65, 0x58, 0x49, 0x66], 4); // eXIf
  chunk.set(tiff, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + tiff.length; i++) {
    crc ^= chunk[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  dv.setUint32(8 + tiff.length, (crc ^ 0xffffffff) >>> 0);
  return chunk;
}

function stripPng(bytes: Uint8Array) {
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  const removed: string[] = [];
  let i = 8;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (i + 12 <= bytes.length) {
    const len = dv.getUint32(i);
    const type = ascii(bytes, i + 4, 4);
    const end = i + 12 + len;
    if (end > bytes.length) throw new Error("Truncated PNG chunk " + type);
    if (PNG_KEEP.has(type)) parts.push(bytes.subarray(i, end));
    else {
      removed.push(type);
      // Browsers turn a PNG upright from its eXIf chunk, so keep that one value.
      const o = type === "eXIf" ? exifOrientation(bytes.subarray(i + 8, end - 4)) : 0;
      if (o > 1) parts.push(orientationExifChunk(o));
    }
    i = end;
    if (type === "IEND") {
      if (i < bytes.length) removed.push("data after IEND");
      break;
    }
  }
  return { bytes: concat(parts), removed: [...new Set(removed)] };
}

// ---------------------------------------------------------------- WebP

function stripWebp(bytes: Uint8Array) {
  const removed: string[] = [];
  const chunks: Uint8Array[] = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffEnd = Math.min(bytes.length, 8 + dv.getUint32(4, true));
  let i = 12;
  while (i + 8 <= riffEnd) {
    const type = ascii(bytes, i, 4);
    const size = dv.getUint32(i + 4, true);
    const end = i + 8 + size + (size & 1);
    if (i + 8 + size > bytes.length) throw new Error("Truncated WebP chunk " + type);
    if (type === "EXIF" || type === "XMP ") removed.push(type.trim());
    else chunks.push(bytes.slice(i, Math.min(end, bytes.length)));
    i = end;
  }
  if (riffEnd < bytes.length) removed.push("data after RIFF");
  for (const c of chunks) {
    if (ascii(c, 0, 4) === "VP8X") {
      c[8] &= ~(0x08 | 0x04); // clear EXIF and XMP flags
    }
  }
  const body = concat(chunks);
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46]);
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  header.set([0x57, 0x45, 0x42, 0x50], 8);
  return { bytes: concat([header, body]), removed };
}

/** WebP metadata chunks, for reading (exifr does not read WebP). */
export function webpMetadata(bytes: Uint8Array): { exif: Uint8Array | null; xmp: string | null } {
  const res: { exif: Uint8Array | null; xmp: string | null } = { exif: null, xmp: null };
  if (detectFormat(bytes) !== "webp") return res;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = Math.min(bytes.length, 8 + dv.getUint32(4, true));
  let i = 12;
  while (i + 8 <= end) {
    const type = ascii(bytes, i, 4);
    const size = dv.getUint32(i + 4, true);
    const body = bytes.subarray(i + 8, Math.min(i + 8 + size, bytes.length));
    if (type === "EXIF") {
      // Some writers keep the JPEG-style "Exif\0\0" prefix.
      res.exif = ascii(body, 0, 6) === "Exif\0\0" ? body.subarray(6) : body;
    } else if (type === "XMP ") {
      res.xmp = new TextDecoder().decode(body);
    }
    i += 8 + size + (size & 1);
  }
  return res;
}

import { test, expect } from "@playwright/test";
import piexif from "piexifjs";
import { crc32, deflateSync } from "node:zlib";

const Q = process.env.FK_DIST ? "?dist=" + process.env.FK_DIST : "";
const tiff = (o: number, gps = true) => Buffer.from(piexif.dump({ "0th": { [piexif.ImageIFD.Orientation]: o, [piexif.ImageIFD.Make]: "TestCam" }, ...(gps ? { GPS: { [piexif.GPSIFD.GPSLatitudeRef]: "N", [piexif.GPSIFD.GPSLatitude]: [[46, 1], [31, 1], [0, 1]], [piexif.GPSIFD.GPSLongitudeRef]: "E", [piexif.GPSIFD.GPSLongitude]: [[6, 1], [38, 1], [0, 1]] } } : {}) }), "binary").subarray(6);
const chunk = (type: string, data: Buffer) => {
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
};
/** 40x20 grey PNG, top-left quarter white, stored with an EXIF orientation. */
function png(o: number, prefix = false) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(40, 0); ihdr.writeUInt32BE(20, 4); ihdr[8] = 8;
  const rows = Buffer.concat(Array.from({ length: 20 }, (_, y) => Buffer.from([0, ...Array.from({ length: 40 }, (_, x) => (x < 20 && y < 10 ? 255 : 60))])));
  const exif = prefix ? Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff(o)]) : tiff(o);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("eXIf", exif), chunk("tEXt", Buffer.from("Author\0Someone")), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/test/harness.html" + Q);
  await page.waitForFunction(() => (window as any).HREADY === true);
});

test("a rotated PNG or JPEG still shows the same way up after the lossless strip", async ({ page }) => {
  const files = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((o) => ["png" + o, png(o).toString("base64")]));
  files.pngPrefixed = png(6, true).toString("base64");
  const r = await page.evaluate(async (files) => {
    const { FK } = window as any;
    const look = async (b: Blob) => {
      const bmp = await createImageBitmap(b, { imageOrientation: "from-image" });
      const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext("2d")!;
      g.drawImage(bmp, 0, 0);
      const at = (x: number, y: number) => (g.getImageData(x, y, 1, 1).data[0] > 150 ? 1 : 0);
      return `${bmp.width}x${bmp.height} ${at(3, 3)}${at(bmp.width - 4, 3)}${at(3, bmp.height - 4)}${at(bmp.width - 4, bmp.height - 4)}`;
    };
    const out: any = {};
    for (const [name, b64] of Object.entries(files)) {
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" });
      const clean = await FK.stripMetadata(blob);
      const text = new TextDecoder("latin1").decode(await clean.arrayBuffer());
      const meta = await FK.readMetadata(clean);
      out[name] = { before: await look(blob), after: await look(clean), leaks: ["TestCam", "Someone"].filter((s) => text.includes(s)), has: meta.hasMetadata, gps: !!meta.gps, hadGps: !!(await FK.readMetadata(blob)).gps };
    }
    return out;
  }, files);
  console.log(JSON.stringify(r));
  for (const [k, v] of Object.entries<any>(r)) {
    expect(v.after, k).toBe(v.before);
    expect(v.leaks, k).toEqual([]);
    expect(v.has, k).toBe(false);
    expect(v.gps, k).toBe(false);
  }
});

test("readMetadata says what kind of file it is, and unknown for one that is not a photo", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const f = async (parts: any[], type = "image/jpeg") => { const m = await FK.readMetadata(new Blob(parts, { type })); return [m.format, m.hasMetadata]; };
    const get = async (n: string) => [await (await fetch("/test/fixtures/" + n)).arrayBuffer()];
    const enc = (s: string) => new TextEncoder().encode(s);
    const noise = new Uint8Array(5000).map((_, i) => (i * 7919) % 251);
    return {
      jpg: await f(await get("with-metadata.jpg")), png: await f(await get("with-metadata.png")), webp: await f(await get("with-metadata.webp")),
      empty: await f([]), noise: await f([noise]), text: await f([enc("MMXXVI is a year. BMW is a car. II")]), bm: await f([enc("BMW sales by month, 2026")]),
      mp4: await f([new Uint8Array([0, 0, 0, 24]), enc("ftypisom"), new Uint8Array(4), enc("isommp42")]),
      heic: await f([new Uint8Array([0, 0, 0, 24]), enc("ftypmif1"), new Uint8Array(4), enc("mif1heic")]),
      avif: await f([new Uint8Array([0, 0, 0, 24]), enc("ftypmif1"), new Uint8Array(4), enc("mif1avif")]),
    };
  });
  expect(r).toEqual({ jpg: ["jpeg", true], png: ["png", true], webp: ["webp", true], empty: ["unknown", false], noise: ["unknown", false], text: ["unknown", false], bm: ["unknown", false], mp4: ["unknown", false], heic: ["heic", false], avif: ["avif", false] });
});

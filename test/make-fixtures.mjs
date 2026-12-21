// Writes test/fixtures/with-metadata.jpg: face-a.jpg plus EXIF (camera, date), GPS, XMP and IPTC blocks.
import piexif from "piexifjs";
import { readFileSync, writeFileSync } from "node:fs";

const src = readFileSync("test/fixtures/face-a.jpg").toString("binary");
const exif = {
  "0th": { [piexif.ImageIFD.Make]: "TestCam", [piexif.ImageIFD.Model]: "TC-100", [piexif.ImageIFD.Software]: "face-kit-fixture" },
  Exif: { [piexif.ExifIFD.DateTimeOriginal]: "2026:12:01 10:20:30", [piexif.ExifIFD.LensModel]: "TestLens 35mm" },
  GPS: {
    [piexif.GPSIFD.GPSLatitudeRef]: "N", [piexif.GPSIFD.GPSLatitude]: [[46, 1], [31, 1], [1200, 100]],
    [piexif.GPSIFD.GPSLongitudeRef]: "E", [piexif.GPSIFD.GPSLongitude]: [[6, 1], [38, 1], [2400, 100]],
  },
};
let jpg = Buffer.from(piexif.insert(piexif.dump(exif), src), "binary");

const seg = (marker, payload) => {
  const len = Buffer.alloc(2); len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, payload]);
};
const xmp = Buffer.from(
  'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="46,31.2N" exif:GPSLongitude="6,38.4E">' +
  '<dc:creator><rdf:Seq><rdf:li>Fixture Author</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>', "binary");
// IPTC by-line inside a Photoshop 3.0 8BIM resource.
const iptcData = Buffer.concat([Buffer.from([0x1c, 0x02, 0x50, 0x00, 0x0e]), Buffer.from("Fixture Byline")]);
const res = Buffer.alloc(12); res.write("8BIM", 0); res.writeUInt16BE(0x0404, 4); res.writeUInt16BE(0, 6); res.writeUInt32BE(iptcData.length, 8);
const ps = Buffer.concat([Buffer.from("Photoshop 3.0\0"), res, iptcData, iptcData.length % 2 ? Buffer.from([0]) : Buffer.alloc(0)]);
// Insert after SOI + APP1(EXIF).
const exifLen = jpg.readUInt16BE(4);
const head = jpg.subarray(0, 4 + exifLen);
jpg = Buffer.concat([head, seg(0xe1, xmp), seg(0xed, ps), jpg.subarray(4 + exifLen)]);
writeFileSync("test/fixtures/with-metadata.jpg", jpg);
console.log("wrote test/fixtures/with-metadata.jpg", jpg.length);

// ---- PNG and WebP with EXIF + XMP, and a rotated JPEG (orientation 6) with GPS.
import { crc32 } from "node:zlib";
const tiff = Buffer.from(piexif.dump(exif), "binary").subarray(6); // drop "Exif\0\0"
const xmpPacket = xmp.subarray(xmp.indexOf(0) + 1);

const pngChunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
};
const png = readFileSync("test/fixtures/face-b.png");
const ihdrEnd = 8 + 12 + png.readUInt32BE(8);
const itxt = Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\0\0\0\0", "latin1"), xmpPacket]);
writeFileSync("test/fixtures/with-metadata.png", Buffer.concat([
  png.subarray(0, ihdrEnd), pngChunk("eXIf", tiff), pngChunk("tEXt", Buffer.from("Author\0Fixture Author", "latin1")),
  pngChunk("iTXt", itxt), png.subarray(ihdrEnd),
]));

const webp = readFileSync("test/fixtures/face-a.webp");
const vp8 = webp.subarray(12);
const riffChunk = (type, data) => {
  const h = Buffer.alloc(8); h.write(type, 0, "latin1"); h.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
};
const vp8x = Buffer.alloc(10); vp8x[0] = 0x08 | 0x04; vp8x.writeUIntLE(800 - 1, 4, 3); vp8x.writeUIntLE(800 - 1, 7, 3);
const body = Buffer.concat([Buffer.from("WEBP"), riffChunk("VP8X", vp8x), vp8, riffChunk("EXIF", tiff), riffChunk("XMP ", xmpPacket)]);
const riff = Buffer.alloc(8); riff.write("RIFF"); riff.writeUInt32LE(body.length, 4);
writeFileSync("test/fixtures/with-metadata.webp", Buffer.concat([riff, body]));

const rotExif = { "0th": { [piexif.ImageIFD.Orientation]: 6, [piexif.ImageIFD.Make]: "TestCam" }, GPS: exif.GPS };
writeFileSync("test/fixtures/rotated-gps.jpg", Buffer.from(piexif.insert(piexif.dump(rotExif), src), "binary"));
console.log("wrote with-metadata.png, with-metadata.webp, rotated-gps.jpg");

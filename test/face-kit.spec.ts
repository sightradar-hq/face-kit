import { test, expect, type Page } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";

const BACKEND = () => (test.info().project.name.startsWith("webgpu") ? "webgpu" : "wasm") as "wasm" | "webgpu";
const PROJECT = () => test.info().project.name;
const results: Record<string, unknown> = {};

/** Fail on any request that leaves the page's origin or carries a body (no image upload). */
function guardNetwork(page: Page) {
  const bad: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol === "data:" || u.protocol === "blob:") return;
    if (u.hostname !== "localhost") bad.push(`off-origin ${r.method()} ${r.url()}`);
    if (r.method() !== "GET" || (r.postDataBuffer()?.length ?? 0) > 0) bad.push(`body ${r.method()} ${r.url()}`);
  });
  return bad;
}

async function open(page: Page, features = ["detect"]) {
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  const backend = BACKEND();
  const info = await page.evaluate(async ({ backend, features }) => {
    const t0 = performance.now();
    (window as any).kit = await (window as any).FK.createFaceKit({ assetsBase: "/examples/face-kit/", backend, features });
    return { backend: (window as any).kit.backend, loadMs: Math.round(performance.now() - t0) };
  }, { backend, features });
  if (backend === "webgpu") expect(info.backend, "WebGPU adapter should exist under the test flags").toBe("webgpu");
  return info;
}

test.afterAll(() => {
  mkdirSync("bench/out", { recursive: true });
  writeFileSync(`bench/out/results-${PROJECT()}.json`, JSON.stringify(results, null, 2));
});

test("detect + landmarks + embed on the sample faces", async ({ page }) => {
  const bad = guardNetwork(page);
  results.load = await open(page, ["detect", "landmarks", "embed"]);
  const r = await page.evaluate(async () => {
    const { kit, H } = window as any;
    const group = await H.load("/test/fixtures/group.webp");
    const a = await H.load("/test/fixtures/face-a.webp");
    const b = await H.load("/test/fixtures/face-b.webp");
    const gf = await kit.detect(group);
    const [fa] = await kit.detect(a);
    const [fb] = await kit.detect(b);
    const lm = await kit.landmarks(a, fa);
    const lmNoFace = await kit.landmarks(a);
    const ea = await kit.embed(a, fa), eb = await kit.embed(b, fb);
    const eg = [];
    for (const f of gf) eg.push(await kit.embed(group, f));
    // same face, changed photo: mirrored, smaller, darker
    const c = new OffscreenCanvas(400, 400), g = c.getContext("2d")!;
    g.filter = "brightness(0.75)"; g.translate(400, 0); g.scale(-1, 1); g.drawImage(a, 0, 0, 400, 400);
    const a2 = c.transferToImageBitmap();
    const [fa2] = await kit.detect(a2);
    const ea2 = await kit.embed(a2, fa2);
    const sim = kit.similarity;
    return {
      groupFaces: gf.length, groupSources: gf.map((f: any) => f.source),
      faceA: fa, landmarkCount: lm?.points.length, pose: lm?.pose, blink: [lm?.blendshapes?.eyeBlinkLeft, lm?.blendshapes?.eyeBlinkRight],
      landmarkNoFace: lmNoFace?.points.length,
      noseInBox: lm && lm.points[1][0] > fa.box.x && lm.points[1][0] < fa.box.x + fa.box.w,
      embedDim: ea.length,
      sameSynthetic: sim(ea, eb), sameAugmented: sim(ea, ea2),
      different: eg.map((e: Float32Array) => sim(ea, e)),
      differentPairs: eg.flatMap((e1: Float32Array, i: number) => eg.slice(i + 1).map((e2: Float32Array) => sim(e1, e2))),
      threshold: kit.DEFAULT_THRESHOLD,
    };
  });
  console.log(JSON.stringify(r));
  results.sanity = r;
  expect(r.groupFaces).toBe(4);
  expect(r.landmarkCount).toBe(478);
  expect(r.landmarkNoFace).toBe(478);
  expect(r.noseInBox).toBe(true);
  expect(r.embedDim).toBe(128);
  expect(r.sameAugmented).toBeGreaterThan(r.threshold);
  expect(r.sameSynthetic).toBeGreaterThan(r.threshold);
  for (const d of [...r.different, ...r.differentPairs]) expect(d).toBeLessThan(r.threshold);
  expect(bad).toEqual([]);
});

test("quality checks pass a good selfie and fail bad ones", async ({ page }) => {
  const bad = guardNetwork(page);
  await open(page, ["quality"]);
  const r = await page.evaluate(async () => {
    const { kit, H } = window as any;
    const a = await H.load("/test/fixtures/face-a.webp");
    const variant = (f: (g: OffscreenCanvasRenderingContext2D) => void, w = 800, h = 800) => {
      const c = new OffscreenCanvas(w, h); const g = c.getContext("2d")!; f(g); return c.transferToImageBitmap();
    };
    const cases: Record<string, ImageBitmap> = {
      good: a,
      blurry: variant((g) => { g.filter = "blur(6px)"; g.drawImage(a, 0, 0); }),
      dark: variant((g) => { g.filter = "brightness(0.3)"; g.drawImage(a, 0, 0); }),
      cutOff: variant((g) => { g.fillStyle = "#777"; g.fillRect(0, 0, 800, 800); g.drawImage(a, -260, 0); }),
      tooClose: variant((g) => { g.drawImage(a, 200, 120, 360, 480, 0, 0, 800, 800); }),
      tilted: variant((g) => { g.translate(400, 400); g.rotate(Math.PI / 6); g.drawImage(a, -400, -400); }),
      small: variant((g) => { g.fillStyle = "#777"; g.fillRect(0, 0, 800, 800); g.drawImage(a, 340, 340, 120, 120); }),
      group: await H.load("/test/fixtures/group.webp"),
      empty: variant((g) => { g.fillStyle = "#888"; g.fillRect(0, 0, 800, 800); }),
    };
    const out: Record<string, unknown> = {};
    for (const [k, img] of Object.entries(cases)) {
      const t0 = performance.now();
      const q = await kit.quality(img);
      out[k] = { passed: q.passed, failed: q.failed, checks: q.checks, tips: q.tips, ms: Math.round(performance.now() - t0) };
    }
    return out;
  });
  console.log(JSON.stringify(r, null, 1));
  results.quality = r;
  const q = r as any;
  expect(q.good.passed).toBe(true);
  expect(q.blurry.failed).toContain("sharpness");
  expect(q.dark.failed).toContain("brightness");
  expect(q.dark.failed, "a dark but sharp face fails only the light check").not.toContain("sharpness");
  expect(q.cutOff.failed).toContain("inFrame");
  expect(q.tooClose.failed).toContain("inFrame");
  expect(q.good.checks.inFrame).toBe(true);
  expect(q.tilted.failed).toContain("roll");
  expect(q.small.failed).toContain("faceSizePx");
  expect(q.group.failed).toContain("faceCount");
  expect(q.empty.failed).toContain("faceCount");
  expect(bad).toEqual([]);
});

test("redact draws over every face", async ({ page }) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const { kit, H, FK } = window as any;
    const group = await H.load("/test/fixtures/group.webp");
    const faces = await kit.detect(group);
    const out: Record<string, number[]> = {};
    for (const style of ["blur", "pixelate", "box"]) {
      const c = new OffscreenCanvas(group.width, group.height); const g = c.getContext("2d")!;
      g.drawImage(group, 0, 0);
      const before = faces.map((f: any) => g.getImageData(f.box.x, f.box.y, f.box.w, f.box.h).data);
      FK.redact(c, faces, { style, pad: 0.2 });
      out[style] = faces.map((f: any, i: number) => {
        const after = g.getImageData(f.box.x, f.box.y, f.box.w, f.box.h).data;
        let diff = 0; for (let j = 0; j < after.length; j += 4) diff += Math.abs(after[j] - before[i][j]);
        return Math.round(diff / (after.length / 4));
      });
    }
    return out;
  });
  console.log(JSON.stringify(r));
  for (const v of Object.values(r).flat()) expect(v).toBeGreaterThan(5);
});

test("metadata: read, strip, re-read", async ({ page }) => {
  const bad = guardNetwork(page);
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const blob = await (await fetch("/test/fixtures/with-metadata.jpg")).blob();
    const before = await FK.readMetadata(blob);
    const out: Record<string, unknown> = { before: { gps: before.gps, camera: before.camera, date: String(before.date), keys: Object.keys(before.raw).length } };
    for (const type of ["image/jpeg", "image/png", "image/webp"]) {
      const clean = await FK.stripMetadata(blob, { type });
      const after = await FK.readMetadata(clean);
      const bytes = new Uint8Array(await clean.arrayBuffer());
      const text = new TextDecoder("latin1").decode(bytes);
      out[type] = {
        type: clean.type, size: clean.size, hasMetadata: after.hasMetadata, keys: Object.keys(after.raw),
        markers: ["Exif\0", "http://ns.adobe.com/xap", "Photoshop 3.0", "TestCam", "Fixture", "8BIM", "eXIf", "iTXt"].filter((m) => text.includes(m)),
      };
    }
    return out;
  });
  console.log(JSON.stringify(r, null, 1));
  results.metadata = r;
  const m = r as any;
  expect(m.before.gps.latitude).toBeCloseTo(46.52, 2);
  expect(m.before.camera.make).toBe("TestCam");
  for (const t of ["image/jpeg", "image/png", "image/webp"]) {
    expect(m[t].type).toBe(t);
    expect(m[t].hasMetadata).toBe(false);
    expect(m[t].markers).toEqual([]);
  }
  expect(bad).toEqual([]);
});

test("worker client works and transfers no image off the page", async ({ page }) => {
  const bad = guardNetwork(page);
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  const r = await page.evaluate(async (backend) => {
    const { createFaceKitWorker } = await import("/dist/client.js" as any);
    const kit = await createFaceKitWorker({ assetsBase: "/examples/face-kit/", backend, features: ["detect", "embed"] });
    const group = await (await fetch("/test/fixtures/group.webp")).blob();
    const faces = await kit.detect(group);
    const e = await kit.embed(group, faces[0]);
    const meta = await kit.readMetadata(await (await fetch("/test/fixtures/with-metadata.jpg")).blob());
    kit.dispose();
    return { faces: faces.length, dim: e.length, gps: !!meta.gps, backend: kit.backend };
  }, BACKEND());
  console.log(JSON.stringify(r));
  expect(r).toMatchObject({ faces: 4, dim: 128, gps: true });
  expect(bad).toEqual([]);
});

test("network guard blocks MediaPipe usage logging", async ({ page }) => {
  const bad = guardNetwork(page);
  await open(page, ["detect", "landmarks"]);
  const r = await page.evaluate(async () => {
    const { kit, H, FK } = window as any;
    const a = await H.load("/test/fixtures/face-a.webp");
    const [f] = await kit.detect(a);
    await kit.landmarks(a, f);
    kit.dispose(); // MediaPipe flushes its log queue on close
    await new Promise((r) => setTimeout(r, 1500));
    let direct = "";
    try { await fetch("https://odml.pa.googleapis.com/v1/log", { method: "POST", body: "x" }); direct = "sent"; } catch (e: any) { direct = String(e.message); }
    return { blocked: FK.blockedRequests(), direct };
  });
  console.log(JSON.stringify(r));
  expect(r.direct).toContain("blocked");
  expect(bad).toEqual([]);
});

test("quality engine adapter for <face-capture>", async ({ page }) => {
  await open(page, ["quality"]);
  const r = await page.evaluate(async () => {
    const { kit, H, FK } = window as any;
    const engine = FK.createQualityEngine(kit);
    const good = await engine.checkImage(await H.load("/test/fixtures/face-a.webp"));
    const group = await engine.checkImage(await H.load("/test/fixtures/group.webp"));
    engine.setThresholds({ minFacePx: 2000 });
    const strict = await engine.checkImage(await H.load("/test/fixtures/face-a.webp"));
    return {
      good: { passed: good.passed, ids: good.checks.map((c: any) => c.id), face: !!good.face, w: good.width },
      group: { passed: group.passed, failed: group.checks.filter((c: any) => !c.passed).map((c: any) => c.id), faceCount: group.faceCount },
      strict: strict.checks.find((c: any) => c.id === "faceSize"),
      methods: ["checkImage", "checkVideoFrame", "setThresholds", "dispose"].every((m) => typeof engine[m] === "function"),
    };
  });
  console.log(JSON.stringify(r));
  expect(r.methods).toBe(true);
  expect(r.good.passed).toBe(true);
  expect(r.good.ids).toEqual(["singleFace", "faceSize", "inFrame", "brightness", "sharpness", "pose", "eyesOpen"]);
  expect(r.group.failed).toContain("singleFace");
  expect(r.strict.passed).toBe(false);
});

test("lossless metadata strip: JPEG, PNG, WebP keep image bytes and pixels", async ({ page }) => {
  const bad = guardNetwork(page);
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const pixels = async (b: Blob) => {
      const bmp = await createImageBitmap(b, { imageOrientation: "from-image" } as any);
      const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext("2d")!;
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
      let h = 0; for (let i = 0; i < d.length; i += 97) h = (h * 31 + d[i]) >>> 0;
      return { w: bmp.width, h: bmp.height, hash: h, len: d.length };
    };
    // The compressed image data must be copied byte for byte: three 8 KB windows from the
    // original's image data (25%, 50%, 70% into the file) must appear unchanged in the output.
    const latin = (x: Uint8Array) => new TextDecoder("latin1").decode(x);
    const sameData = (a: Uint8Array, b: Uint8Array) => {
      const bs = latin(b);
      return [0.25, 0.5, 0.7].every((f) => { const o = Math.floor(a.length * f); return bs.includes(latin(a.subarray(o, o + 8192))); });
    };
    const out: Record<string, unknown> = {};
    for (const f of ["with-metadata.jpg", "with-metadata.png", "with-metadata.webp", "rotated-gps.jpg"]) {
      const blob = await (await fetch("/test/fixtures/" + f)).blob();
      const before = await FK.readMetadata(blob);
      const clean = await FK.stripMetadata(blob);
      const after = await FK.readMetadata(clean);
      const a = new Uint8Array(await blob.arrayBuffer()), b = new Uint8Array(await clean.arrayBuffer());
      const text = new TextDecoder("latin1").decode(b);
      const p1 = await pixels(blob), p2 = await pixels(clean);
      const lossy = await FK.stripMetadata(blob, { lossless: false });
      out[f] = {
        type: clean.type, bytesBefore: a.length, bytesAfter: b.length, lossyBytes: lossy.size,
        before: { has: before.hasMetadata, gps: !!before.gps }, after: { has: after.hasMetadata, keys: Object.keys(after.raw), gps: !!after.gps },
        markers: ["http://ns.adobe.com/xap", "Photoshop 3.0", "TestCam", "Fixture", "8BIM", "eXIf", "iTXt", "tEXt", "GPS"].filter((m) => text.includes(m)),
        samePixels: p1.hash === p2.hash && p1.w === p2.w && p1.h === p2.h, size: [p2.w, p2.h],
        sameImageData: sameData(a, b),
      };
    }
    let threw = "";
    try { await FK.stripMetadata(new Blob([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0])], { type: "image/gif" }), { lossless: true }); } catch (e: any) { threw = e.message; }
    out.gifLosslessError = threw;
    return out;
  });
  console.log(JSON.stringify(r, null, 1));
  const m = r as any;
  for (const f of ["with-metadata.jpg", "with-metadata.png", "with-metadata.webp", "rotated-gps.jpg"]) {
    expect(m[f].before.has, f).toBe(true);
    expect(m[f].after.has, f).toBe(false);
    expect(m[f].after.gps, f).toBe(false);
    expect(m[f].markers, f).toEqual([]);
    expect(m[f].samePixels, f).toBe(true);
    expect(m[f].sameImageData, f).toBe(true);
    expect(m[f].bytesAfter, f).toBeLessThan(m[f].bytesBefore);
  }
  expect(m["with-metadata.webp"].before.gps).toBe(true);
  expect(m["rotated-gps.jpg"].after.keys).toEqual(["Orientation"]);
  expect(m["rotated-gps.jpg"].size).toEqual([800, 800]);
  expect(m.gifLosslessError).toContain("lossless");
  expect(bad).toEqual([]);
});


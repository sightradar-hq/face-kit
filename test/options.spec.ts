import { test, expect } from "@playwright/test";

// Options as strings, the way WordPress localized scripts and HTML attributes pass them.
test("numeric options given as strings behave like numbers; bad values throw clearly", async ({ page }) => {
  test.skip(test.info().project.name !== "wasm");
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  const r = await page.evaluate(async () => {
    const { FK, H } = window as any;
    const kit = await FK.createFaceKit({ assetsBase: "/examples/face-kit/", features: ["detect", "quality", "embed"], numThreads: "1", backend: "wasm" });
    const group = await H.load("/test/fixtures/group.webp");
    const a = await H.load("/test/fixtures/face-a.webp");
    const b = await H.load("/test/fixtures/face-b.webp");
    const errors: Record<string, string> = {};
    const err = async (k: string, fn: () => unknown) => { try { await fn(); errors[k] = "no error"; } catch (e: any) { errors[k] = `${e.name}: ${e.message}`; } };

    // detect
    const dNum = await kit.detect(group, { minFacePx: 20, minScore: 0.6, nmsIou: 0.3, maxTiles: 36, tiles: "auto", blazeface: false });
    const dStr = await kit.detect(group, { minFacePx: "20", minScore: "0.6", nmsIou: "0.3", maxTiles: "36", tiles: "auto", blazeface: "false" });
    const dSources = [...new Set(dStr.map((f: any) => f.source))];
    await err("detect minFacePx", () => kit.detect(group, { minFacePx: "twenty" }));

    // redact: pixels of a string-option run must equal the numeric run
    const draw = (opts: any) => {
      const c = new OffscreenCanvas(group.width, group.height); const g = c.getContext("2d")!;
      g.drawImage(group, 0, 0); FK.redact(c, dNum, opts);
      return g.getImageData(0, 0, c.width, c.height).data;
    };
    const same = (x: Uint8ClampedArray, y: Uint8ClampedArray) => x.length === y.length && x.every((v, i) => v === y[i]);
    const redact: Record<string, boolean> = {};
    for (const style of ["blur", "pixelate", "box"]) {
      redact[style] = same(draw({ style, pad: 0.25, strength: 0.3, blocks: 10 }), draw({ style, pad: "0.25", strength: "0.3", blocks: "10" }));
    }
    // A pad of "0.25" must not grow the box ~10x: the far corner of the image stays untouched.
    const c = new OffscreenCanvas(group.width, group.height); const g = c.getContext("2d")!;
    g.drawImage(group, 0, 0); const before = g.getImageData(0, 0, 10, 10).data.slice();
    FK.redact(c, [{ x: 600, y: 600, w: 80, h: 80 }], { style: "box", pad: "0.25" });
    const cornerKept = same(before, g.getImageData(0, 0, 10, 10).data);
    const clampC = new OffscreenCanvas(200, 200); const cg = clampC.getContext("2d")!;
    cg.fillStyle = "#fff"; cg.fillRect(0, 0, 200, 200);
    FK.redact(clampC, [{ x: 90, y: 90, w: 10, h: 10 }], { style: "box", pad: "50" }); // clamped to 2: 30x30 box
    const px = (x: number, y: number) => cg.getImageData(x, y, 1, 1).data[0];
    const clamped = { inside: px(75, 75), outside: px(60, 60) };
    await err("redact pad", () => FK.redact(new OffscreenCanvas(10, 10), [{ x: 1, y: 1, w: 2, h: 2 }], { pad: "abc" }));
    await err("redact style", () => FK.redact(new OffscreenCanvas(10, 10), [], { style: "smudge" }));

    // quality thresholds
    const qNum = await kit.quality(a, { thresholds: { minFacePx: 120, maxYaw: 20, maxBlink: 0.5 } });
    const qStr = await kit.quality(a, { thresholds: { minFacePx: "120", maxYaw: "20", maxBlink: "0.5" } });
    const qBig = await kit.quality(a, { thresholds: { minFacePx: "2000" } });
    await err("quality maxYaw", () => kit.quality(a, { thresholds: { maxYaw: "abc" } }));
    const engine = FK.createQualityEngine(kit, { minFacePx: "112" });
    engine.setThresholds({ minFacePx: "2000", maxYaw: "25" });
    const eRep = await engine.checkImage(a);

    // similarity threshold
    const [fa] = await kit.detect(a); const [fb] = await kit.detect(b);
    const ea = await kit.embed(a, fa), eb = await kit.embed(b, fb);
    const same1 = FK.isSamePerson(ea, eb, "0.363"), same2 = FK.isSamePerson(ea, eb, "0.99");
    await err("threshold", () => FK.isSamePerson(ea, eb, "high"));

    // stripMetadata
    const jpg = await (await fetch("/test/fixtures/with-metadata.jpg")).blob();
    const lossyStr = await FK.stripMetadata(jpg, { lossless: "false", quality: "0.5" });
    const lossyNum = await FK.stripMetadata(jpg, { lossless: false, quality: 0.5 });
    await err("strip quality", () => FK.stripMetadata(jpg, { lossless: false, quality: "best" }));

    return {
      detect: { num: dNum.length, str: dStr.length, sources: dSources, boxesEqual: JSON.stringify(dNum.map((f: any) => f.box)) === JSON.stringify(dStr.map((f: any) => f.box)) },
      redact, cornerKept, clamped,
      quality: { same: JSON.stringify(qNum.checks) === JSON.stringify(qStr.checks) && qNum.passed === qStr.passed, bigFailed: qBig.failed },
      engine: { minFacePx: engine.thresholds.minFacePx, maxYaw: engine.thresholds.maxYaw, sizeFailed: !eRep.checks.find((x: any) => x.id === "faceSize").passed },
      sim: { same1, same2 },
      strip: { sizes: [lossyStr.size, lossyNum.size] },
      errors,
    };
  });
  console.log(JSON.stringify(r, null, 1));
  expect(r.detect.str).toBe(4);
  expect(r.detect.boxesEqual).toBe(true);
  expect(r.detect.sources).toEqual(["yunet"]);
  expect(r.redact).toEqual({ blur: true, pixelate: true, box: true });
  expect(r.cornerKept).toBe(true);
  expect(r.clamped.inside).toBe(0);
  expect(r.clamped.outside).toBe(255);
  expect(r.quality.same).toBe(true);
  expect(r.quality.bigFailed).toContain("faceSizePx");
  expect(r.engine).toEqual({ minFacePx: 2000, maxYaw: 25, sizeFailed: true });
  expect(r.sim).toEqual({ same1: true, same2: false });
  expect(r.strip.sizes[0]).toBe(r.strip.sizes[1]);
  for (const k of ["detect minFacePx", "redact pad", "redact style", "quality maxYaw", "threshold", "strip quality"]) {
    expect(r.errors[k], k).toMatch(/^TypeError: face-kit: option "/);
  }
});

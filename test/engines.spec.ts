import { test, expect } from "@playwright/test";

// Runs in Chromium, Firefox and WebKit: npx playwright test engines.spec --project=wasm --project=firefox --project=webkit

test.beforeEach(async ({ page }) => {
  await page.goto(`/test/harness.html${process.env.FK_DIST ? "?dist=" + process.env.FK_DIST : ""}`);
  await page.waitForFunction(() => (window as any).HREADY === true);
});

test("detect, landmarks, quality and embed work, on the page and in the worker", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK, H } = window as any;
    const kit = await FK.createFaceKit({ assetsBase: "/examples/face-kit/", features: ["detect"] });
    const group = await H.load("/test/fixtures/group.webp");
    const a = await H.load("/test/fixtures/face-a.webp");
    const faces = await kit.detect(group);
    const main = (await kit.detect(a)).sort((x: any, y: any) => y.box.w - x.box.w)[0];
    let lm: any = null, lmError = "";
    try { lm = await kit.landmarks(a, main); } catch (e: any) { lmError = e.message; }
    const q = await kit.quality(a);
    const e = await kit.embed(a, main);
    const caps = kit.capabilities;
    kit.dispose();
    const { createFaceKitWorker } = await import(((window as any).DIST + "/client.js") as string);
    const wk = await createFaceKitWorker({ assetsBase: "/examples/face-kit/" });
    const blob = await (await fetch("/test/fixtures/group.webp")).blob();
    const wf = await wk.detect(blob);
    const wcaps = await wk.capabilities();
    wk.dispose();
    return { faces: faces.length, points: lm?.points.length, lmError, q: q.checks, unavailable: q.unavailable, e: e.length, caps, wf: wf.length, wcaps };
  });
  console.log(JSON.stringify(r));
  expect(r.faces).toBeGreaterThanOrEqual(4);
  expect(r.wf).toBe(r.faces);
  expect(r.e).toBe(128);
  // The same photo must get about the same sharpness in every browser, or a threshold means nothing.
  expect(r.q.sharpness).toBeGreaterThan(170);
  expect(r.q.sharpness).toBeLessThan(260);
  if (r.caps.landmarks.available) expect(r.points).toBe(478);
});

// Safari has no ctx.filter. Setting it there just adds a plain property to the context,
// so a check that reads the value back passes while nothing is blurred.
for (const missing of [false, true]) {
  test(`redact blur really hides the face${missing ? " when ctx.filter does nothing" : ""}`, async ({ page }) => {
    const r = await page.evaluate(async (missing) => {
      if (missing) {
        delete (CanvasRenderingContext2D.prototype as any).filter;
        if (typeof OffscreenCanvasRenderingContext2D !== "undefined") delete (OffscreenCanvasRenderingContext2D.prototype as any).filter;
      }
      const { FK } = window as any;
      const out: Record<string, number> = {};
      for (const kind of ["element", "offscreen"]) {
        const W = 400, H = 400;
        const c: any = kind === "element" ? Object.assign(document.createElement("canvas"), { width: W, height: H }) : new OffscreenCanvas(W, H);
        const g = c.getContext("2d");
        // 10 px checkerboard: strong detail that any real blur flattens.
        for (let y = 0; y < H; y += 10) for (let x = 0; x < W; x += 10) { g.fillStyle = (x + y) % 20 ? "#000" : "#fff"; g.fillRect(x, y, 10, 10); }
        const std = () => {
          const d = g.getImageData(120, 120, 160, 160).data;
          let s = 0, s2 = 0; const n = d.length / 4;
          for (let i = 0; i < d.length; i += 4) { s += d[i]; s2 += d[i] * d[i]; }
          return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2));
        };
        const before = std();
        FK.redact(c, [{ x: 100, y: 100, w: 200, h: 200 }], { style: "blur", pad: 0 });
        out[kind + "Before"] = before;
        out[kind] = std();
        // nothing outside the box changes
        const o = g.getImageData(0, 0, 90, 90).data;
        out[kind + "Outside"] = [...o].filter((v, i) => i % 4 === 0 && v !== 0 && v !== 255).length;
      }
      return out;
    }, missing);
    console.log(JSON.stringify(r));
    for (const k of ["element", "offscreen"]) {
      expect(r[k + "Before"]).toBeGreaterThan(100);
      expect(r[k]).toBeLessThan(25);
      expect(r[k + "Outside"]).toBe(0);
    }
  });
}

test("redact blur leaves no trace of the original where the photo's edge cuts the face", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const paint = (detail: boolean) => {
      const c = new OffscreenCanvas(400, 400);
      const g = c.getContext("2d")!;
      g.fillStyle = "#808080"; g.fillRect(0, 0, 400, 400);
      // A one-pixel black and white pattern on the photo's edge: any see-through shows up as contrast.
      if (detail) for (let y = 0; y < 200; y++) { g.fillStyle = y % 2 ? "#000" : "#fff"; g.fillRect(0, y, 200, 1); }
      FK.redact(c, [{ x: 0, y: 0, w: 200, h: 200 }], { style: "blur", pad: 0 });
      return g.getImageData(0, 40, 1, 100).data;
    };
    const d = paint(true);
    let max = 0;
    for (let i = 4; i < d.length; i += 4) max = Math.max(max, Math.abs(d[i] - d[i - 4]));
    return { maxStep: max };
  });
  console.log(JSON.stringify(r));
  expect(r.maxStep).toBeLessThan(12);
});

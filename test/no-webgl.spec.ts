import { test, expect, type Page } from "@playwright/test";

// Chromium with WebGL off: MediaPipe cannot start, face-kit must still detect with YuNet.
test.use({ launchOptions: { executablePath: process.env.CHROME_PATH || undefined, args: ["--disable-webgl", "--disable-3d-apis"] } });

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

test("detect falls back to YuNet, landmarks and pose report unavailable", async ({ page }) => {
  test.skip(test.info().project.name !== "wasm");
  const bad = guardNetwork(page);
  // Chromium's flags only switch off WebGL for <canvas>; OffscreenCanvas keeps it. Remove both,
  // as in browsers with no GPU access (where MediaPipe fails with "reading activeTexture").
  await page.addInitScript(() => {
    for (const C of [HTMLCanvasElement, OffscreenCanvas]) {
      const orig = C.prototype.getContext;
      (C.prototype as any).getContext = function (type: string, ...rest: any[]) {
        if (/webgl/i.test(String(type))) return null;
        return (orig as any).call(this, type, ...rest);
      };
    }
  });
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  const r = await page.evaluate(async () => {
    const { FK, H } = window as any;
    const webglHere = !!document.createElement("canvas").getContext("webgl");
    const kit = await FK.createFaceKit({ assetsBase: "/examples/face-kit/", features: ["detect"] });
    const group = await H.load("/test/fixtures/group.webp");
    const faces = await kit.detect(group);
    let lmError = "";
    try { await kit.landmarks(group, faces[0]); } catch (e: any) { lmError = `${e.name}: ${e.code}: ${e.message}`; }
    const q = await kit.quality(await H.load("/test/fixtures/face-a.webp"));
    const engine = FK.createQualityEngine(kit);
    const rep = await engine.checkImage(await H.load("/test/fixtures/face-a.webp"));
    // The worker client, as the portal uses it.
    const { createFaceKitWorker } = await import("/dist/client.js" as any);
    const wk = await createFaceKitWorker({ assetsBase: "/examples/face-kit/", backend: "wasm", features: ["detect"], workerUrl: "/test/no-webgl-worker.js" });
    const wf = await wk.detect(await (await fetch("/test/fixtures/group.webp")).blob());
    let wErr = "";
    try { await wk.landmarks(await (await fetch("/test/fixtures/face-a.webp")).blob()); } catch (e: any) { wErr = `${e.name}: ${e.code}`; }
    const wcaps = await wk.capabilities();
    wk.dispose();
    return {
      webglHere, caps: kit.capabilities, faces: faces.length, sources: [...new Set(faces.map((f: any) => f.source))],
      lmError, quality: { passed: q.passed, complete: q.complete, unavailable: q.unavailable, failed: q.failed },
      engine: { passed: rep.passed, pose: rep.checks.find((c: any) => c.id === "pose") },
      worker: { faces: wf.length, err: wErr, caps: wcaps },
    };
  });
  console.log(JSON.stringify(r, null, 1));
  expect(r.webglHere).toBe(false);
  expect(r.caps.webgl).toBe(false);
  expect(r.caps.blazeface.available).toBe(false);
  expect(r.faces).toBe(4);
  expect(r.sources).toEqual(["yunet"]);
  expect(r.lmError).toContain("FaceKitUnavailableError: FACEKIT_UNAVAILABLE");
  expect(r.quality.complete).toBe(false);
  expect(r.quality.unavailable).toEqual(["yaw", "pitch", "roll", "eyesOpen"]);
  expect(r.quality.passed).toBe(true);
  expect(r.engine.passed).toBe(true);
  expect(r.engine.pose.skipped).toBe(true);
  expect(r.worker.faces).toBe(4);
  expect(r.worker.err).toBe("FaceKitUnavailableError: FACEKIT_UNAVAILABLE");
  expect(r.worker.caps.blazeface.available).toBe(false);
  expect(bad).toEqual([]);
});

test("MediaPipe failing after the WebGL probe passes still leaves detect working", async ({ page }) => {
  test.skip(test.info().project.name !== "wasm");
  // Only WebGL 2 removed: the probe finds WebGL 1, but MediaPipe needs WebGL 2 and fails at run time.
  await page.addInitScript(() => {
    for (const C of [HTMLCanvasElement, OffscreenCanvas]) {
      const orig = C.prototype.getContext;
      (C.prototype as any).getContext = function (type: string, ...rest: any[]) {
        if (type === "webgl2") return null;
        return (orig as any).call(this, type, ...rest);
      };
    }
  });
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  const r = await page.evaluate(async () => {
    const { FK, H } = window as any;
    const kit = await FK.createFaceKit({ assetsBase: "/examples/face-kit/", features: ["detect"] });
    const faces = await kit.detect(await H.load("/test/fixtures/group.webp"));
    let lmError = "";
    try { await kit.landmarks(await H.load("/test/fixtures/face-a.webp")); } catch (e: any) { lmError = e.code ?? e.message; }
    const q = await kit.quality(await H.load("/test/fixtures/face-a.webp"));
    return { caps: kit.capabilities, faces: faces.length, lmError, complete: q.complete, passed: q.passed };
  });
  console.log(JSON.stringify(r));
  expect(r.faces).toBe(4);
  // Whatever MediaPipe does without WebGL 2, nothing obscure reaches the caller.
  if (r.caps.blazeface.available === false) expect(r.caps.blazeface.reason).toBeTruthy();
  if (r.caps.landmarks.available === false) {
    expect(r.lmError).toBe("FACEKIT_UNAVAILABLE");
    expect(r.complete).toBe(false);
  }
});

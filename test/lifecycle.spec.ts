import { test, expect, type Page } from "@playwright/test";

// Starting, stopping, failing and sharing. FK_DIST=/old/dist runs the same tests on another build.
const Q = process.env.FK_DIST ? "?dist=" + process.env.FK_DIST : "";
const ASSETS = process.env.FK_ASSETS ?? "/examples/face-kit/";

test.beforeEach(async ({ page }) => open(page));
async function open(page: Page) {
  await page.goto("/test/harness.html" + Q);
  await page.waitForFunction(() => (window as any).HREADY === true);
  await page.evaluate((a) => {
    (window as any).ASSETS = a;
    // A call that never settles must fail the test quickly, not hang it.
    (window as any).within = (p: Promise<any>, ms = 8000) =>
      Promise.race([p.then((v) => ({ ok: v }), (e) => ({ error: String(e?.message ?? e), code: e?.code, name: e?.name })), new Promise((r) => setTimeout(() => r({ hung: true }), ms))]);
  }, ASSETS);
}

test("creating and disposing kits many times does not take away the page's own WebGL", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK, H, ASSETS } = window as any;
    const own = document.createElement("canvas");
    const gl = own.getContext("webgl")!;
    let lost = false;
    own.addEventListener("webglcontextlost", () => (lost = true));
    const bmp = await H.load("/test/fixtures/face-a.webp");
    const counts: number[] = [];
    for (let i = 0; i < 24; i++) {
      const kit = await FK.createFaceKit({ assetsBase: ASSETS });
      counts.push((await kit.detect(bmp, { tiles: false })).length);
      kit.dispose();
    }
    await new Promise((r) => setTimeout(r, 200));
    return { lost: lost || gl.isContextLost(), counts: [...new Set(counts)] };
  });
  expect(r.counts).toHaveLength(1);
  expect(r.lost).toBe(false);
});

test("many calls at once give the same answers as one at a time", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK, H, ASSETS } = window as any;
    const kit = await FK.createFaceKit({ assetsBase: ASSETS });
    const imgs = await Promise.all(["face-a", "group", "face-b"].map((n) => H.load(`/test/fixtures/${n}.webp`)));
    const key = (f: any[]) => f.map((x) => Object.values(x.box).map((n: any) => n.toFixed(1)).join()).sort().join("|");
    const one: string[] = [];
    for (const i of imgs) one.push(key(await kit.detect(i)));
    const all = await Promise.all([...imgs, ...imgs, ...imgs].map((i) => kit.detect(i)));
    return all.map(key).every((k: string, i: number) => k === one[i % 3]);
  });
  expect(r).toBe(true);
});

test("dispose while a detect is running lets it finish; later calls are refused", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK, H, ASSETS, within } = window as any;
    const kit = await FK.createFaceKit({ assetsBase: ASSETS });
    const { canvas } = await H.composite(kit, { W: 2400, H: 1800, sizes: [48, 96], perSize: 4 });
    const running = within(kit.detect(canvas));
    await new Promise((r) => setTimeout(r, 30));
    kit.dispose();
    kit.dispose();
    return { running: await running, later: await within(kit.detect(canvas)) };
  });
  expect(r.running.ok?.length).toBeGreaterThanOrEqual(8);
  expect(r.later.error).toContain("disposed");
});

test("worker client: dispose settles running and later calls", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { H, ASSETS, DIST, within } = window as any;
    const { createFaceKitWorker } = await import(DIST + "/client.js");
    const kit = await createFaceKitWorker({ assetsBase: ASSETS });
    const running = within(kit.detect(await H.load("/test/fixtures/group.webp")));
    kit.dispose();
    return { running: await running, later: await within(kit.detect(await H.load("/test/fixtures/face-a.webp"))) };
  });
  expect(r.running.hung).toBeUndefined();
  expect(r.later.hung).toBeUndefined();
  expect(r.later.error).toContain("disposed");
});

test("worker client takes images and canvases from the page", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { ASSETS, DIST, within } = window as any;
    const { createFaceKitWorker } = await import(DIST + "/client.js");
    const kit = await createFaceKitWorker({ assetsBase: ASSETS });
    const img = new Image();
    img.src = "/test/fixtures/group.webp"; // not loaded yet on purpose
    const a = await within(kit.detect(img));
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext("2d")!.drawImage(img, 0, 0);
    const o = new OffscreenCanvas(c.width, c.height);
    o.getContext("2d")!.drawImage(img, 0, 0);
    const out = [a, await within(kit.detect(c)), await within(kit.detect(o))];
    kit.dispose();
    return out.map((x: any) => x.ok?.length ?? x);
  });
  expect(r[0]).toBeGreaterThanOrEqual(4);
  expect(r[1]).toBe(r[0]);
  expect(r[2]).toBe(r[0]);
});

test("wrong assetsBase: a clear error, on the page and in the worker, and no worker left behind", async ({ page }) => {
  await page.route("**/spa/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>app</title>" }));
  const r = await page.evaluate(async () => {
    const { FK, DIST, ASSETS, within } = window as any;
    const { createFaceKitWorker } = await import(DIST + "/client.js");
    return {
      missing: await within(FK.createFaceKit({ assetsBase: "/nope/" })),
      spa: await within(FK.createFaceKit({ assetsBase: "/spa/" })),
      worker: await within(createFaceKitWorker({ assetsBase: "/nope/" })),
      workerModels: await within(createFaceKitWorker({ assetsBase: "/nope/", workerUrl: ASSETS + "face-kit.worker.js" })),
      after: (await within(FK.createFaceKit({ assetsBase: ASSETS }))).ok ? "works" : "broken",
    };
  });
  expect(r.missing.error).toMatch(/could not load .*\/nope\/models\/yunet.*404/);
  expect(r.spa.error).toMatch(/HTML page.*face-kit-assets/);
  expect(r.worker.error).toMatch(/could not load .*face-kit\.worker\.js/);
  expect(r.workerModels.error).toMatch(/404/);
  expect(r.workerModels.code).toBe("FACEKIT_ASSET");
  expect(r.after).toBe("works");
  await expect.poll(() => page.workers().length).toBe(0);
});

test("a model that fails to download once is tried again", async ({ page, browserName }) => {
  test.skip(browserName === "firefox", "MediaPipe 1.5 aborts in headless Linux Firefox, also without face-kit");
  let fail = true;
  await page.route("**/*.{tflite,task}", (r) => (fail ? r.abort() : r.continue()));
  const first = await page.evaluate(async () => {
    const { FK, H, ASSETS, within } = window as any;
    const w = window as any;
    w.kit = await FK.createFaceKit({ assetsBase: ASSETS });
    w.bmp = await H.load("/test/fixtures/face-a.webp");
    const f = await w.kit.detect(w.bmp);
    return { faces: f.length, caps: w.kit.capabilities, lm: await within(w.kit.landmarks(w.bmp)) };
  });
  expect(first.faces).toBeGreaterThan(0);
  expect(first.caps.blazeface.available).toBe(false);
  expect(first.lm.error).toContain("could not load");
  fail = false;
  const second = await page.evaluate(async () => {
    const w = window as any;
    await w.kit.detect(w.bmp);
    return { lm: (await w.kit.landmarks(w.bmp))?.points.length, caps: w.kit.capabilities };
  });
  expect(second.lm).toBe(478);
  expect(second.caps.blazeface.available).toBe(true);
});

test("two copies of face-kit on one page work at the same time", async ({ page, browserName }) => {
  test.skip(browserName === "firefox", "MediaPipe 1.5 aborts in headless Linux Firefox, also without face-kit");
  const r = await page.evaluate(async () => {
    const { H, ASSETS, DIST, within } = window as any;
    const [A, B] = await Promise.all([import(DIST + "/standalone/face-kit.js?copy=1"), import(DIST + "/standalone/face-kit.js?copy=2")]);
    const bmp = await H.load("/test/fixtures/face-a.webp");
    const run = async (K: any) => {
      const kit = await K.createFaceKit({ assetsBase: ASSETS, features: ["detect", "landmarks"] });
      return [(await kit.detect(bmp)).length, (await kit.landmarks(bmp))?.points.length, kit.capabilities.blazeface.available];
    };
    return Promise.all([within(run(A), 20000), within(run(B), 20000)]);
  });
  expect(r[0].ok?.slice(1)).toEqual([478, true]);
  expect(r[1].ok).toEqual(r[0].ok);
});

test("a worker started from a blob: URL can use a root-relative assetsBase", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { ASSETS, DIST, within } = window as any;
    const src = `import { createFaceKit } from "${location.origin}${DIST}/standalone/face-kit.js";
      try { const k = await createFaceKit({ assetsBase: "${ASSETS}" });
        const b = await (await fetch("${location.origin}/test/fixtures/group.webp")).blob();
        postMessage((await k.detect(b)).length); } catch (e) { postMessage(String(e.message)); }`;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })), { type: "module" });
    return within(new Promise((res) => (w.onmessage = (e) => res(e.data))), 15000);
  });
  expect(r.ok).toBeGreaterThanOrEqual(4);
});

test("stripMetadata: a damaged JPEG that browsers still show is re-encoded, and see-through areas turn white, not black", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK, within } = window as any;
    const buf = new Uint8Array(await (await fetch("/test/fixtures/with-metadata.jpg")).arrayBuffer());
    // Stray bytes between two header blocks: every browser skips them and shows the photo.
    const at = 4 + (buf[4] << 8) + buf[5];
    const cut = new Uint8Array(buf.length + 3);
    cut.set(buf.subarray(0, at));
    cut.set([0, 0, 0], at);
    cut.set(buf.subarray(at), at + 3);
    const bad = new Blob([cut], { type: "image/jpeg" });
    const shows = await within(createImageBitmap(bad).then((b) => b.width));
    const cleaned = await within(FK.stripMetadata(bad));
    const meta = cleaned.ok ? await FK.readMetadata(cleaned.ok) : null;
    const strict = await within(FK.stripMetadata(bad, { lossless: true }));
    const c = new OffscreenCanvas(40, 40);
    c.getContext("2d")!.fillRect(0, 0, 10, 10);
    const png = await c.convertToBlob();
    const jpg = await FK.stripMetadata(png, { type: "image/jpeg" });
    const b = await createImageBitmap(jpg);
    const o = new OffscreenCanvas(40, 40);
    const g = o.getContext("2d")!;
    g.drawImage(b, 0, 0);
    return { shows, cleaned: cleaned.ok ? cleaned.ok.size : cleaned, has: meta?.hasMetadata, gps: meta?.gps, strict, corner: [...g.getImageData(30, 30, 1, 1).data], black: [...g.getImageData(4, 4, 1, 1).data] };
  });
  expect(r.shows.ok).toBeGreaterThan(0);
  expect(r.cleaned).toBeGreaterThan(1000);
  expect(r.has).toBe(false);
  expect(r.strict.error).toBeTruthy();
  expect(r.corner[0]).toBeGreaterThan(245);
  expect(r.black[0]).toBeLessThan(20);
});

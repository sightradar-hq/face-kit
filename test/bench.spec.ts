import { test, expect, type Page } from "@playwright/test";
import { execSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";

// Benchmarks. Run: npx playwright test bench --project=wasm (and --project=webgpu)
const BACKEND = () => (test.info().project.name.startsWith("webgpu") ? "webgpu" : "wasm") as "wasm" | "webgpu";
const PROJECT = () => test.info().project.name;
// The test boxes have no GPU, so WebGPU runs on SwiftShader (software) and is far too slow to benchmark there.
// Run this file with --project=webgpu only on a machine with a real GPU (BENCH_WEBGPU=1).
test.beforeEach(({}, info) => {
  info.skip(info.project.name === "webgpu" && !process.env.BENCH_WEBGPU, "WebGPU benchmarks need a real GPU");
});
const out: Record<string, unknown> = {};
const save = () => {
  mkdirSync("bench/out", { recursive: true });
  writeFileSync(`bench/out/bench-${PROJECT()}.json`, JSON.stringify(out, null, 2));
};

function chromeRssMb(): number {
  try {
    const s = execSync("ps -eo rss,comm | grep -i chrom | awk '{s+=$1} END {print s}'").toString().trim();
    return Math.round(Number(s) / 1024);
  } catch { return -1; }
}

async function open(page: Page, features: string[]) {
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["data:", "blob:"].includes(u.protocol) && (u.hostname !== "localhost" || r.method() !== "GET")) throw new Error("unexpected request " + r.url());
  });
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  return page.evaluate(async ({ backend, features }) => {
    const t0 = performance.now();
    (window as any).kit = await (window as any).FK.createFaceKit({ assetsBase: "/examples/face-kit/", backend, features });
    return { backend: (window as any).kit.backend, loadMs: Math.round(performance.now() - t0), gpu: !!(navigator as any).gpu };
  }, { backend: BACKEND(), features });
}

test("recall on synthetic group photos", async ({ page }) => {
  out.load = await open(page, ["detect"]);
  const r = await page.evaluate(async () => {
    const { kit, H } = window as any;
    const sizes = [12, 16, 20, 24, 32, 48, 64, 96, 128, 200];
    const configs: Record<string, any> = {
      "default (tiles auto, minFacePx 20)": {},
      "tiles auto, minFacePx 12": { minFacePx: 12 },
      "no tiles (one 640 px pass + BlazeFace)": { tiles: false, minFacePx: 12 },
      "tiles, YuNet only": { blazeface: false, minFacePx: 12 },
    };
    const res: Record<string, any> = {};
    for (const [name, opts] of Object.entries(configs)) {
      const per: Record<number, { found: number; total: number }> = {};
      let extra = 0, ms = 0, n = 0;
      for (let seed = 1; seed <= 5; seed++) {
        const { canvas, truth } = await H.composite(kit, { W: 4000, H: 3000, sizes, perSize: 5, seed });
        const bmp = canvas.transferToImageBitmap();
        const t0 = performance.now();
        const faces = await kit.detect(bmp, opts);
        ms += performance.now() - t0; n++;
        const s = H.score(truth, faces);
        extra += s.extra;
        for (const [k, v] of Object.entries(s.per) as any) {
          per[k] ??= { found: 0, total: 0 };
          per[k].found += v.found; per[k].total += v.total;
        }
        bmp.close();
      }
      const found = Object.values(per).reduce((a, p) => a + p.found, 0);
      const total = Object.values(per).reduce((a, p) => a + p.total, 0);
      res[name] = { recall: +(found / total).toFixed(3), found, total, extraBoxes: extra, msPerImage: Math.round(ms / n),
        bySize: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, `${v.found}/${v.total}`])) };
    }
    return res;
  });
  console.log(JSON.stringify(r, null, 1));
  out.recall = r;
  save();
});

test("speed per 12 MP photo", async ({ page }) => {
  out.loadAll = await open(page, ["detect", "landmarks", "embed"]);
  const r = await page.evaluate(async () => {
    const { kit, H, FK } = window as any;
    const { canvas } = await H.composite(kit, { W: 4000, H: 3000, sizes: [24, 48, 96, 200], perSize: 5, seed: 9 });
    const jpeg: Blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    const bmp = await createImageBitmap(jpeg);
    const time = async (fn: () => Promise<unknown>, runs = 5) => {
      await fn(); // warm-up
      const t: number[] = [];
      for (let i = 0; i < runs; i++) { const t0 = performance.now(); await fn(); t.push(performance.now() - t0); }
      t.sort((a, b) => a - b);
      return Math.round(t[Math.floor(t.length / 2)]);
    };
    const faces = await kit.detect(bmp);
    const small = await H.load("/test/fixtures/face-a.webp");
    const [fa] = await kit.detect(small);
    return {
      image: "4000x3000 (12 MP), 20 faces",
      facesFound: faces.length,
      "decode JPEG blob (createImageBitmap)": await time(async () => (await createImageBitmap(jpeg)).close()),
      "detect default (tiles auto, minFacePx 20)": await time(() => kit.detect(bmp)),
      "detect minFacePx 40": await time(() => kit.detect(bmp, { minFacePx: 40 })),
      "detect no tiles": await time(() => kit.detect(bmp, { tiles: false })),
      "detect from JPEG blob (decode + detect)": await time(() => kit.detect(jpeg)),
      "landmarks, one face (800 px photo)": await time(() => kit.landmarks(small, fa)),
      "embed, one face (800 px photo)": await time(() => kit.embed(small, fa)),
      "embed, one face (12 MP photo)": await time(() => kit.embed(bmp, faces[0])),
      "quality (800 px selfie)": await time(() => kit.quality(small)),
      "redact blur, 20 faces on 12 MP canvas": await time(async () => { const c = new OffscreenCanvas(4000, 3000); c.getContext("2d")!.drawImage(bmp, 0, 0); FK.redact(c, faces, { style: "blur" }); }),
      "stripMetadata 12 MP JPEG, lossless": await time(() => FK.stripMetadata(jpeg)),
      "stripMetadata 12 MP JPEG, re-encode": await time(() => FK.stripMetadata(jpeg, { lossless: false })),
      backend: kit.backend,
    };
  });
  console.log(JSON.stringify(r, null, 1));
  out.speed = r;
  save();
});

test("memory over 200 photos", async ({ page }) => {
  test.setTimeout(30 * 60_000);
  await open(page, ["detect"]);
  const rss: Record<number, number> = { 0: chromeRssMb() };
  const heap: Record<number, number> = {};
  // 8 distinct 12 MP JPEGs, cycled: decode, detect, blur, re-encode. Like a 200-photo batch in a blur tool.
  await page.evaluate(async () => {
    const { kit, H } = window as any;
    (window as any).jpegs = [];
    for (let i = 0; i < 8; i++) {
      const { canvas } = await H.composite(kit, { W: 4000, H: 3000, sizes: [24, 48, 96], perSize: 6, seed: 100 + i });
      (window as any).jpegs.push(await canvas.convertToBlob({ type: "image/jpeg", quality: 0.88 }));
    }
  });
  const t0 = Date.now();
  let faces = 0;
  for (let i = 1; i <= 200; i++) {
    faces += await page.evaluate(async (i) => {
      const { kit, FK, jpegs } = window as any;
      const blob = jpegs[i % jpegs.length];
      const bmp = await createImageBitmap(blob);
      const f = await kit.detect(bmp);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      c.getContext("2d")!.drawImage(bmp, 0, 0);
      bmp.close();
      FK.redact(c, f, { style: "pixelate" });
      await c.convertToBlob({ type: "image/jpeg", quality: 0.85 });
      return f.length;
    }, i);
    if (i % 50 === 0) {
      rss[i] = chromeRssMb();
      heap[i] = await page.evaluate(() => { (globalThis as any).gc?.(); return Math.round(((performance as any).memory?.usedJSHeapSize ?? 0) / 1048576); });
    }
  }
  const r = { photos: 200, size: "4000x3000 JPEG", facesFound: faces, seconds: Math.round((Date.now() - t0) / 1000), chromeRssMb: rss, jsHeapMb: heap };
  console.log(JSON.stringify(r));
  out.memory = r;
  save();
  expect(rss[200]).toBeLessThan(rss[50] * 1.5 + 200);
});

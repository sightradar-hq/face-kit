import { test } from "@playwright/test";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";

// Recall on real photos from a public face-detection validation set (not shipped, not named).
// Needs bench/data/real/list.json + images under bench/data/real/images/. Run with EVAL_REAL=1.
test("recall on real photos", async ({ page }) => {
  test.skip(!process.env.EVAL_REAL || !existsSync("bench/data/real/list.json"), "EVAL_REAL not set");
  test.setTimeout(120 * 60_000);
  const list = JSON.parse(readFileSync("bench/data/real/list.json", "utf8"));
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  await page.evaluate(async () => {
    (window as any).kit = await (window as any).FK.createFaceKit({ assetsBase: "/examples/face-kit/", backend: "wasm" });
  });
  const configs: Record<string, object> = {
    "tiles auto, minFacePx 10": { minFacePx: 10 },
    "tiles auto, minFacePx 20": { minFacePx: 20 },
    "one pass (tiles false)": { tiles: false, minFacePx: 10 },
  };
  const bucket = (w: number) => (w < 10 ? "<10" : w < 16 ? "10-15" : w < 24 ? "16-23" : w < 32 ? "24-31" : w < 64 ? "32-63" : w < 128 ? "64-127" : "128+");
  const res: Record<string, any> = {};
  for (const [name, opts] of Object.entries(configs)) {
    const per: Record<string, { found: number; total: number }> = {};
    let detections = 0, matched = 0, ms = 0;
    for (const item of list) {
      const r = await page.evaluate(async ({ file, boxes, opts }) => {
        const { kit, FK } = window as any;
        const bmp = await createImageBitmap(await (await fetch("/bench/data/real/images/" + file)).blob());
        const t0 = performance.now();
        const faces = await kit.detect(bmp, opts);
        const ms = performance.now() - t0;
        bmp.close();
        const used = new Set<number>();
        const hits = boxes.map(([x, y, w, h]: number[]) => {
          let best = 0, bi = -1;
          faces.forEach((f: any, i: number) => { const v = FK.iou({ x, y, w, h }, f.box); if (v > best) { best = v; bi = i; } });
          if (best >= 0.4) used.add(bi);
          return best >= 0.4;
        });
        return { hits, n: faces.length, used: used.size, ms };
      }, { ...item, opts });
      item.boxes.forEach((b: number[], i: number) => {
        const k = bucket(b[2]);
        per[k] ??= { found: 0, total: 0 };
        per[k].total++;
        if (r.hits[i]) per[k].found++;
      });
      detections += r.n; matched += r.used; ms += r.ms;
    }
    const sum = (f: (k: string) => boolean) => {
      const ks = Object.keys(per).filter(f);
      const found = ks.reduce((a, k) => a + per[k].found, 0), total = ks.reduce((a, k) => a + per[k].total, 0);
      return { recall: +(found / total).toFixed(3), found, total };
    };
    res[name] = {
      images: list.length,
      msPerImage: Math.round(ms / list.length),
      all: sum(() => true),
      "faces >= 16 px": sum((k) => !["<10", "10-15"].includes(k)),
      "faces >= 32 px": sum((k) => ["32-63", "64-127", "128+"].includes(k)),
      bySize: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, `${v.found}/${v.total} (${((100 * v.found) / v.total).toFixed(1)}%)`])),
      detections, unmatchedDetections: detections - matched,
    };
    console.log(name, JSON.stringify(res[name]));
  }
  mkdirSync("bench/out", { recursive: true });
  writeFileSync("bench/out/eval-real.json", JSON.stringify(res, null, 2));
});

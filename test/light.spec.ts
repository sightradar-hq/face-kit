import { test, expect } from "@playwright/test";

// The light check must judge the light, not the skin. Faces are synthetic; darker skin is made by
// multiplying the face area and leaving the rest of the photo alone.
const Q = process.env.FK_DIST ? "?dist=" + process.env.FK_DIST : "";

test("light check: dark skin in good light passes, any skin in poor light fails", async ({ page }) => {
  await page.goto("/test/harness.html" + Q);
  await page.waitForFunction(() => (window as any).HREADY === true);
  const r = await page.evaluate(async (assets) => {
    const { FK, H } = window as any;
    const kit = await FK.createFaceKit({ assetsBase: assets, features: ["quality"] });
    const engine = FK.createQualityEngine(kit);
    const out: any = {};
    for (const name of ["face-a", "face-b"]) {
      const src = await H.load(`/test/fixtures/${name}.webp`);
      const box = (await kit.detect(src)).sort((a: any, b: any) => b.box.w - a.box.w)[0].box;
      const make = (skin: string | null, light: number, backdrop = false) => {
        const c = new OffscreenCanvas(src.width, src.height), g = c.getContext("2d")!;
        g.drawImage(src, 0, 0);
        g.globalCompositeOperation = "multiply";
        if (skin) {
          g.fillStyle = skin;
          g.beginPath();
          g.ellipse(box.x + box.w / 2, box.y + box.h / 2, box.w * 0.62, box.h * 0.62, 0, 0, Math.PI * 2);
          g.fill();
        }
        const v = Math.round(255 * light);
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect(0, 0, c.width, c.height);
        return c;
      };
      const DARK = "rgb(125,92,80)", MID = "rgb(180,145,130)";
      const cases: Record<string, OffscreenCanvas> = {
        "light skin, good light": make(null, 1), "medium skin, good light": make(MID, 1), "dark skin, good light": make(DARK, 1),
        "light skin, 2 stops down": make(null, 0.53), "dark skin, 2 stops down": make(DARK, 0.53),
        "light skin, dark room": make(null, 0.25), "dark skin, dark room": make(DARK, 0.25),
      };
      for (const [k, c] of Object.entries(cases)) {
        const q = await kit.quality(c);
        const rep = await engine.checkImage(c);
        out[`${name}: ${k}`] = { dark: q.failed.includes("brightness"), engineDark: !rep.checks.find((x: any) => x.id === "brightness").passed, mean: q.checks.brightness, highlight: q.highlight, scene: q.sceneWhite, clippedLow: +q.clippedLow.toFixed(2) };
        if (k === "dark skin, good light") {
          out[name + ": caller limit"] = {
            kept: (await kit.quality(c, { thresholds: { minBrightness: 90 } })).failed.includes("brightness"),
            hard: (await kit.quality(c, { thresholds: { minSceneWhite: 256 } })).failed.includes("brightness"),
          };
        }
      }
    }
    return out;
  }, process.env.FK_ASSETS ?? "/examples/face-kit/");
  for (const [k, v] of Object.entries<any>(r)) console.log(k.padEnd(36), JSON.stringify(v));
  for (const [k, v] of Object.entries<any>(r)) {
    if (k.includes("caller limit")) {
      expect(v, k).toEqual({ kept: false, hard: true });
      continue;
    }
    expect(v.dark, k).toBe(!k.includes("good light"));
    expect(v.engineDark, k).toBe(!k.includes("good light"));
  }
});

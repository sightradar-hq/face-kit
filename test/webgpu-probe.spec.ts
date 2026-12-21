import { test } from "@playwright/test";

// Step-by-step WebGPU check with timings (the test boxes have no GPU: WebGPU runs on SwiftShader).
test("webgpu probe", async ({ page }) => {
  test.skip(test.info().project.name !== "webgpu");
  page.on("console", (m) => console.log("page:", m.text()));
  await page.goto("/test/harness.html");
  await page.waitForFunction(() => (window as any).HREADY === true);
  const r = await page.evaluate(async () => {
    const log: Record<string, number | string> = {};
    let t = performance.now();
    const lap = (k: string) => { log[k] = Math.round(performance.now() - t); console.log(k, log[k]); t = performance.now(); };
    const a = await (navigator as any).gpu?.requestAdapter();
    log.adapter = a ? (a.info?.vendor ?? "") + " " + (a.info?.architecture ?? "") + " " + (a.info?.description ?? "") : "none";
    const { FK, H } = window as any;
    const kit = await FK.createFaceKit({ assetsBase: "/examples/face-kit/", backend: "webgpu", features: [] });
    lap("create");
    await kit.load(["detect"]);
    lap("load detect");
    const g = await H.load("/test/fixtures/group.webp");
    const f1 = await kit.detect(g, { blazeface: false });
    lap("first detect (900 px)");
    const f2 = await kit.detect(g, { blazeface: false });
    lap("second detect (900 px)");
    log.faces = f2.length;
    await kit.load(["embed"]);
    lap("load embed");
    await kit.embed(g, f2[0]);
    lap("first embed");
    await kit.embed(g, f2[0]);
    lap("second embed");
    log.backend = kit.backend;
    return log;
  });
  console.log(JSON.stringify(r));
});

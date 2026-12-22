import { test, expect } from "@playwright/test";

// The default cover must look soft and face-shaped, and must still hide the person. Synthetic faces only.
const Q = process.env.FK_DIST ? "?dist=" + process.env.FK_DIST : "";
test.beforeEach(async ({ page }) => {
  await page.goto("/test/harness.html" + Q);
  await page.waitForFunction(() => (window as any).HREADY === true);
});

for (const style of ["blur", "pixelate"]) for (const strength of ["soft", "strong"]) {
  test(`${style}, ${strength}: a face model cannot match the person, small, large or tilted, also after sharpening`, async ({ page }) => {
    const r = await page.evaluate(async ([style, strength, assets]) => {
      const { FK, H } = window as any;
      const kit = await FK.createFaceKit({ assetsBase: assets, features: ["detect", "embed"] });
      const out: Record<string, number> = {}, floor: Record<string, number> = {};
      const scale = (b: any, k: number, deg = 0) => {
        const c = new OffscreenCanvas(Math.round(b.width * k), Math.round(b.height * k)), g = c.getContext("2d")!;
        g.fillStyle = "#667"; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = "high";
        g.translate(c.width / 2, c.height / 2); g.rotate((deg * Math.PI) / 180); g.drawImage(b, -c.width / 2, -c.height / 2, c.width, c.height);
        return c;
      };
      for (const name of ["face-a", "face-b", "group"]) {
        const src = await H.load(`/test/fixtures/${name}.webp`);
        for (const [label, k, deg] of [["1x", 1, 0], ["small", 0.22, 0], ["large", 2, 0], ["tilted", 1, 25]] as [string, number, number][]) {
          const pic = scale(src, k, deg);
          const all = await kit.detect(pic, { minFacePx: 12 });
          const faces = name === "group" ? all : all.slice().sort((a: any, b: any) => b.box.w - a.box.w).slice(0, 1);
          const before = await Promise.all(faces.map((f: any) => kit.embed(pic, f)));
          // What a flat patch of one colour scores, with nothing of the face left: this model's noise.
          let flat = -1;
          for (let i = 0; i < faces.length; i++) {
            const f = scale(pic, 1);
            FK.redact(f, all, { style: "box", shape: "face", color: "#a07860" });
            flat = Math.max(flat, kit.similarity(before[i], await kit.embed(f, faces[i])));
            FK.redact(f, all, { style: "box", color: "#a07860" });
            flat = Math.max(flat, kit.similarity(before[i], await kit.embed(f, faces[i])));
          }
          FK.redact(pic, all, { style, strength });
          const sharp = scale(pic, 1), g = sharp.getContext("2d")!;
          for (let t = 0; t < 2; t++) {
            const soft = new OffscreenCanvas(pic.width, pic.height), s = soft.getContext("2d")!;
            (s as any).filter = `blur(${faces[0].box.w * 0.12}px)`; s.drawImage(sharp, 0, 0);
            const A = g.getImageData(0, 0, pic.width, pic.height), B = s.getImageData(0, 0, pic.width, pic.height);
            for (let i = 0; i < A.data.length; i++) if (i % 4 !== 3) A.data[i] += 2.5 * (A.data[i] - B.data[i]);
            g.putImageData(A, 0, 0);
          }
          let worst = -1;
          for (let i = 0; i < faces.length; i++) worst = Math.max(worst, kit.similarity(before[i], await kit.embed(pic, faces[i])), kit.similarity(before[i], await kit.embed(sharp, faces[i])));
          out[`${name} ${label}`] = +worst.toFixed(2);
          floor[`${name} ${label}`] = +flat.toFixed(2);
        }
      }
      return { out, floor };
    }, [style, strength, process.env.FK_ASSETS ?? "/examples/face-kit/"] as const);
    console.log(style, strength, JSON.stringify(r.out), "flat patch", JSON.stringify(r.floor));
    // Blur, the default, stays under the match limit. Blocks may reach what a featureless patch scores, not more.
    for (const [k, v] of Object.entries(r.out)) expect(v, k).toBeLessThan(style === "blur" ? 0.363 : Math.max(0.363, r.floor[k] + 0.05));
  });
}

for (const style of ["blur", "pixelate"]) test(`${style}: only the face changes: hair, background and the corners of the box stay sharp, with no visible edge`, async ({ page }) => {
  const r = await page.evaluate(async (style) => {
    const { FK } = window as any;
    const W = 600, H = 700;
    // Fine stripes everywhere: any pixel that is touched loses contrast.
    const make = () => { const c = new OffscreenCanvas(W, H), g = c.getContext("2d")!; for (let y = 0; y < H; y += 2) { g.fillStyle = y % 4 ? "#9a8070" : "#a68c7c"; g.fillRect(0, y, W, 2); } return c; };
    const kp = (deg: number) => [[-45, -50], [45, -50], [0, 0], [-30, 60], [30, 60]].map(([x, y]) => { const a = (deg * Math.PI) / 180; return [300 + x * Math.cos(a) - y * Math.sin(a), 350 + x * Math.sin(a) + y * Math.cos(a)]; });
    const face = (deg: number, w: number, h: number) => ({ box: { x: 300 - w / 2, y: 350 - h / 2, w, h }, score: 0.9, source: "yunet", keypoints: kp(deg) });
    const orig = make().getContext("2d")!.getImageData(0, 0, W, H).data;
    const changed = (c: OffscreenCanvas) => { const d = c.getContext("2d")!.getImageData(0, 0, W, H).data; return (x: number, y: number) => { const i = (Math.round(y) * W + Math.round(x)) * 4; return Math.abs(d[i] - orig[i]); }; };
    // Contrast between two neighbouring stripes: 12 in the photo, 0 where it is covered.
    const stripes = (c: OffscreenCanvas) => { const d = c.getContext("2d")!.getImageData(0, 0, W, H).data; return (x: number, y: number) => { const i = (Math.round(y) * W + Math.round(x)) * 4; return Math.abs(d[i] - d[i + W * 8]); }; };
    const up = make(); FK.redact(up, [face(0, 200, 260)], { style });
    const u = changed(up);
    const d = up.getContext("2d")!.getImageData(0, 0, W, H).data;
    let step = 0; // largest jump between neighbours along a row through the middle, stripes are horizontal
    for (let x = 100; x < 500; x++) { const i = (350 * W + x) * 4; step = Math.max(step, Math.abs(d[i] - d[i - 4])); }
    const o45 = FK.faceOval(face(45, 236, 236)), oSide = FK.faceOval({ ...face(0, 200, 260), keypoints: undefined });
    const tilted = make(); FK.redact(tilted, [face(40, 235, 240)], { style });
    const ts = stripes(tilted), a = (40 * Math.PI) / 180, o = FK.faceOval(face(40, 235, 240));
    const along = (k: number, axis: "x" | "y", t = changed(tilted)) => axis === "x" ? t(300 + k * o.rx * Math.cos(a), 350 + k * o.rx * Math.sin(a)) : t(300 - k * o.ry * Math.sin(a), 350 + k * o.ry * Math.cos(a));
    return {
      centre: stripes(up)(300, 350), corners: [[201, 221], [399, 221], [201, 479], [399, 479]].map(([x, y]) => u(x, y)), outside: [u(300, 350 - 191), u(300 + 147, 350), u(300 - 147, 350)], step,
      angle45: Math.round((o45.angle * 180) / Math.PI), ratio45: +(o45.rx / o45.ry).toFixed(2), upright: [oSide.rx, oSide.ry, oSide.angle],
      tiltedInside: [along(0.95, "x", ts), along(-0.95, "x", ts), along(0.95, "y", ts), along(-0.95, "y", ts)], tiltedOutside: [along(1.72, "x"), along(1.72, "y"), along(-1.72, "y")],
    };
  }, style);
  console.log(JSON.stringify(r));
  expect(r.centre).toBeLessThanOrEqual(1);
  expect(Math.max(...r.corners)).toBeLessThanOrEqual(1);
  expect(Math.max(...r.outside)).toBeLessThanOrEqual(1);
  expect(r.step).toBeLessThanOrEqual(2);
  expect(r.angle45).toBe(45);
  expect(r.ratio45).toBeCloseTo(0.76, 1);
  expect(r.upright).toEqual([100, 130, 0]);
  expect(Math.max(...r.tiltedInside)).toBeLessThanOrEqual(1);
  expect(Math.max(...r.tiltedOutside)).toBeLessThanOrEqual(1);
});

for (const style of ["blur", "pixelate", "box"]) test(`${style}: an area drawn by hand is covered to its corners; a thin one hides the text in it`, async ({ page }) => {
  const r = await page.evaluate(async (style) => {
    const { FK } = window as any;
    const c = new OffscreenCanvas(500, 300), g = c.getContext("2d")!;
    g.fillStyle = "#fff"; g.fillRect(0, 0, 500, 300); g.fillStyle = "#000"; g.font = "bold 30px sans-serif";
    g.fillText("KA 05 MX 1234", 100, 130);
    for (let x = 0; x < 500; x += 4) g.fillRect(x, 200, 2, 80);
    const std = (x: number, y: number, w: number, h: number) => { const d = g.getImageData(x, y, w, h).data; let s = 0, q = 0, n = w * h; for (let i = 0; i < d.length; i += 4) { s += d[i]; q += d[i] ** 2; } return Math.sqrt(Math.max(0, q / n - (s / n) ** 2)); };
    const before = std(100, 105, 230, 27);
    FK.redact(c, [{ x: 95, y: 102, w: 240, h: 34 }, { x: 100, y: 210, w: 200, h: 60 }], { strength: "strong", style });
    return { before, text: std(110, 105, 200, 27), corners: [[101, 211], [294, 211], [101, 264], [294, 264]].map(([x, y]) => std(x, y, 6, 5)), away: std(400, 210, 60, 50) };
  }, style);
  console.log(JSON.stringify(r));
  expect(r.before).toBeGreaterThan(80);
  expect(r.text).toBeLessThan(style === "pixelate" ? 26 : 16);
  expect(Math.max(...r.corners)).toBeLessThan(style === "pixelate" ? 30 : 12);
  expect(r.away).toBeGreaterThan(120);
});

test("touching faces blend, a face cut by the photo's edge is covered, see-through parts stay see-through", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const c = new OffscreenCanvas(400, 300), g = c.getContext("2d")!;
    for (let y = 0; y < 300; y += 2) { g.fillStyle = y % 4 ? "#404040" : "#c0c0c0"; g.fillRect(0, y, 400, 2); }
    const f = (x: number, y: number) => ({ box: { x, y, w: 100, h: 130 }, score: 0.9, source: "yunet" });
    FK.redact(c, [f(100, 80), f(200, 80), f(-50, 80)]);
    const d = g.getImageData(0, 0, 400, 300).data;
    const contrast = (x: number, y0: number, y1: number) => { let m = 0; for (let y = y0; y < y1; y++) m = Math.max(m, Math.abs(d[(y * 400 + x) * 4] - d[((y - 1) * 400 + x) * 4])); return m; };
    const t = new OffscreenCanvas(200, 200), tg = t.getContext("2d")!;
    tg.fillStyle = "#a08070"; tg.beginPath(); tg.ellipse(100, 100, 45, 60, 0, 0, 7); tg.fill();
    FK.redact(t, [{ box: { x: 50, y: 35, w: 100, h: 130 }, score: 1, source: "yunet" }]);
    const p = (x: number, y: number) => [...tg.getImageData(x, y, 1, 1).data];
    return { seam: contrast(200, 130, 160), edge: contrast(0, 120, 170), centre: p(100, 100), clear: p(100, 25)[3], corner: p(50, 40)[3] };
  });
  console.log(JSON.stringify(r));
  expect(r.seam).toBeLessThan(12);
  expect(r.edge).toBeLessThan(12);
  expect(r.centre[3]).toBe(255);
  expect(Math.abs(r.centre[0] - 160)).toBeLessThan(6);
  expect(r.clear).toBe(0);
  expect(r.corner).toBe(0);
});

test("drawing state left on the canvas does not move or weaken the cover", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const run = (style: string, dirty: boolean) => {
      const c = new OffscreenCanvas(300, 300), g: any = c.getContext("2d")!;
      for (let y = 0; y < 300; y += 2) { g.fillStyle = y % 4 ? "#404040" : "#c0c0c0"; g.fillRect(0, y, 300, 2); }
      if (dirty) { g.translate(150, 150); g.rotate(1); g.scale(0.5, 0.5); g.globalAlpha = 0.3; g.globalCompositeOperation = "multiply"; g.shadowColor = "red"; g.shadowBlur = 9; g.filter = "invert(1)"; }
      FK.redact(g, [{ box: { x: 100, y: 80, w: 100, h: 130 }, score: 1, source: "yunet" }], { style });
      const kept = !dirty || g.globalAlpha.toFixed(1) === "0.3";
      return { d: g.getImageData(0, 0, 300, 300).data, kept };
    };
    return Object.fromEntries(["blur", "pixelate", "box"].map((s) => { const a = run(s, false), b = run(s, true); return [s, { same: a.d.every((v: number, i: number) => v === b.d[i]), kept: b.kept }]; }));
  });
  expect(r).toEqual({ blur: { same: true, kept: true }, pixelate: { same: true, kept: true }, box: { same: true, kept: true } });
});

test("a small preview and a large export of the same photo look the same", async ({ page }) => {
  const r = await page.evaluate(async (assets) => {
    const { FK, H } = window as any;
    const kit = await FK.createFaceKit({ assetsBase: assets, features: ["detect"] });
    const src = await H.load("/test/fixtures/group.webp");
    const faces = await kit.detect(src);
    const S = 225, out: Record<string, number> = {};
    const at = (k: number) => { const c = new OffscreenCanvas(900 * k, 900 * k), g = c.getContext("2d")!; g.imageSmoothingQuality = "high"; g.drawImage(src, 0, 0, c.width, c.height); return c; };
    const to = (c: OffscreenCanvas) => { let cur: any = c; while (cur.width > S) { const n = new OffscreenCanvas(cur.width / 2, cur.height / 2); n.getContext("2d")!.drawImage(cur, 0, 0, n.width, n.height); cur = n; } return cur.getContext("2d").getImageData(0, 0, S, S).data; };
    for (const strength of ["soft", "strong"]) {
      const [small, large] = [0.25, 2].map((k) => { const c = at(k); FK.redact(c, faces.map((f: any) => ({ ...f, box: { x: f.box.x * k, y: f.box.y * k, w: f.box.w * k, h: f.box.h * k }, keypoints: f.keypoints.map((p: any) => [p[0] * k, p[1] * k]) })), { strength }); return to(c); });
      let sum = 0, n = 0;
      for (const f of faces) { const o = FK.faceOval(f); for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (Math.hypot((x * 4 - o.cx) / o.rx, (y * 4 - o.cy) / o.ry) < 1) { const i = (y * S + x) * 4; sum += Math.abs(small[i] - large[i]); n++; } }
      out[strength] = +(sum / n).toFixed(2);
    }
    return out;
  }, process.env.FK_ASSETS ?? "/examples/face-kit/");
  console.log(JSON.stringify(r));
  for (const v of Object.values(r)) expect(v as number).toBeLessThan(3);
});

test("a face that cannot be covered is an error, never skipped", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const c = new OffscreenCanvas(200, 200), g = c.getContext("2d")!;
    g.fillStyle = "#888"; g.fillRect(0, 0, 200, 200); g.fillStyle = "#fff"; g.fillRect(80, 80, 10, 10);
    const before = g.getImageData(0, 0, 200, 200).data;
    const good = { box: { x: 60, y: 60, w: 60, h: 80 } };
    const err = (f: any[]) => { try { FK.redact(c, f); return "no error"; } catch (e: any) { return e.message; } };
    const errors = [{ box: { x: NaN, y: 1, w: 5, h: 5 } }, { x: 1, y: 1, w: 0, h: 9 }, { x: 1, y: 1, w: 9 }, null].map((f) => err([good, f]));
    const untouched = g.getImageData(0, 0, 200, 200).data.every((v, i) => v === before[i]);
    return { errors, untouched, outside: err([{ box: { x: 900, y: 900, w: 60, h: 80 } }]) };
  });
  for (const e of r.errors) expect(e).toContain("cannot cover face 1");
  expect(r.untouched).toBe(true);
  expect(r.outside).toBe("no error");
});

test("margin widens every shape; a face without keypoints gets an upright oval", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const out: Record<string, number[]> = {};
    for (const style of ["blur", "pixelate", "box"]) for (const shape of ["face", "area"]) {
      out[`${style} ${shape}`] = [0, 0.25, 0.6].map((margin) => {
        const c = new OffscreenCanvas(500, 500), g = c.getContext("2d")!;
        for (let y = 0; y < 500; y += 2) { g.fillStyle = y % 4 ? "#404040" : "#c0c0c0"; g.fillRect(0, y, 500, 2); }
        FK.redact(c, [{ box: { x: 200, y: 180, w: 100, h: 140 } }], { style, shape, margin });
        const d = g.getImageData(0, 0, 500, 500).data;
        let x = 250; // how far to the right the stripes are gone
        while (x < 499 && Math.abs(d[(250 * 500 + x) * 4] - d[(252 * 500 + x) * 4]) < 60) x++;
        return x - 250;
      });
    }
    return out;
  });
  console.log(JSON.stringify(r));
  for (const [k, [face, head, wide]] of Object.entries<number[]>(r)) {
    // Half the box is 50 px. A face without keypoints has the larger margin already; the solid box too, when it is an oval.
    const base = k.includes("face") ? 75 : 50;
    expect(face, k).toBeGreaterThanOrEqual(base);
    expect(head, k).toBeGreaterThanOrEqual(base + 24);
    expect(wide, k).toBeGreaterThanOrEqual(base + 59);
    expect(face, k).toBeLessThan(base * (k.startsWith("pixelate") ? 1.75 : 1.55)); // whole blocks reach a little further
  }
});

test("tiny faces keep a smallest blur and block, scaled for an export", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const left = (style: string, unit?: number) => {
      const c = new OffscreenCanvas(60, 60), g = c.getContext("2d")!;
      for (let y = 0; y < 60; y += 4) for (let x = 0; x < 60; x += 4) { g.fillStyle = (x + y) % 8 ? "#222" : "#ddd"; g.fillRect(x, y, 4, 4); }
      FK.redact(c, [{ box: { x: 22, y: 20, w: 16, h: 20 } }], { style, strength: "strong", unit });
      const d = g.getImageData(25, 24, 10, 12).data; let lo = 255, hi = 0;
      for (let i = 0; i < d.length; i += 4) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); }
      return hi - lo;
    };
    return { blur: left("blur"), blur2: left("blur", 2), pixelate: left("pixelate"), pixelate2: left("pixelate", 2) };
  });
  console.log(JSON.stringify(r));
  expect(r.blur).toBeLessThan(40);
  expect(r.blur2).toBeLessThanOrEqual(r.blur);
  expect(r.pixelate).toBeLessThan(110);
});

test("800 faces in a 3200 px photo, on a page canvas", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK, H } = window as any;
    const src = await H.load("/test/fixtures/group.webp");
    const c = document.createElement("canvas"); c.width = 3200; c.height = 2400;
    const g = c.getContext("2d")!;
    const faces: any[] = [];
    for (let y = 0; y < 20; y++) for (let x = 0; x < 40; x++) { g.drawImage(src, 100, 60, 240, 340, x * 80, y * 120, 80, 120); faces.push({ box: { x: x * 80 + 14, y: y * 120 + 22, w: 52, h: 72 } }); }
    const out: Record<string, number> = {};
    for (const style of ["blur", "pixelate", "box"]) { const t = performance.now(); FK.redact(c, faces, { style }); g.getImageData(0, 0, 1, 1); out[style] = Math.round(performance.now() - t); }
    return out;
  });
  console.log("ms", JSON.stringify(r));
  for (const [k, v] of Object.entries<number>(r)) expect(v, k).toBeLessThan(4000);
});

test("a turned head is covered further than a front view, soft is the default, and the old names still work", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const face = (gap: number | null, w = 100, h = 130) => ({ box: { x: 200, y: 185, w, h }, keypoints: gap === null ? undefined : [[250 - gap / 2, 230], [250 + gap / 2, 230], [250, 255], [235, 285], [265, 285]] });
    const reach = (f: any, strength?: string) => {
      const c = new OffscreenCanvas(500, 500), g = c.getContext("2d")!;
      for (let y = 0; y < 500; y += 2) { g.fillStyle = y % 4 ? "#404040" : "#c0c0c0"; g.fillRect(0, y, 500, 2); }
      g.fillStyle = "#000"; g.fillRect(240, 215, 40, 12); // something for the levels to differ on
      FK.redact(c, [f], { strength });
      const d = g.getImageData(0, 0, 500, 500).data;
      let x = 250; while (x < 499 && Math.abs(d[(250 * 500 + x) * 4] - d[(252 * 500 + x) * 4]) < 20) x++;
      return { x: x - 250, sum: d.reduce((s, v, i) => (s * 31 + v * (i % 7)) >>> 0, 0) };
    };
    const soft = reach(face(45), "soft");
    return {
      margins: [45, 42, 37, 32, 20, null].map((g) => +FK.turnMargin(face(g)).toFixed(3)), tall: +FK.turnMargin(face(42, 130, 100)).toFixed(3),
      front: reach(face(45)).x, turned: reach(face(30)).x, unknown: reach(face(null)).x,
      same: [undefined, "light", "medium"].every((s) => reach(face(45), s).sum === soft.sum), other: reach(face(45), "strong").sum !== soft.sum,
    };
  });
  console.log(JSON.stringify(r));
  const [front, , mid, turned] = r.margins;
  expect(front).toBe(0.05);
  expect(turned).toBeGreaterThanOrEqual(0.15);
  expect(mid).toBeCloseTo((front + turned) / 2, 2);
  expect(r.margins).toEqual([front, front, mid, turned, turned, turned]);
  expect(r.tall).toBe(front);
  expect(r.front).toBeGreaterThanOrEqual(58);
  expect(r.front).toBeLessThan(72);
  expect(r.turned).toBeGreaterThan(r.front + 8);
  expect(r.unknown).toBe(r.turned);
  expect(r.same).toBe(true);
  expect(r.other).toBe(true);
});

test("strong evens out the light of the face; the rim still follows the photo", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { FK } = window as any;
    const lit = (strength: string, even?: number) => {
      const c = new OffscreenCanvas(400, 400), g = c.getContext("2d")!;
      const grad = g.createLinearGradient(140, 0, 260, 0); grad.addColorStop(0, "#402010"); grad.addColorStop(1, "#e0b090");
      g.fillStyle = "#3a5a7a"; g.fillRect(0, 0, 400, 400);
      g.fillStyle = grad; g.beginPath(); g.ellipse(200, 200, 75, 95, 0, 0, 7); g.fill();
      FK.redact(c, [{ box: { x: 140, y: 122, w: 120, h: 156 }, keypoints: [[172, 170], [228, 170], [200, 200], [180, 235], [220, 235]] }], { strength, even });
      const at = (x: number, y: number) => g.getImageData(x, y, 1, 1).data[0];
      return { across: at(230, 200) - at(170, 200), away: at(20, 200) };
    };
    return { none: lit("soft", 0), soft: lit("soft"), strong: lit("strong"), all: lit("strong", 1) };
  });
  console.log(JSON.stringify(r));
  expect(r.soft.across).toBeLessThan(r.none.across);
  expect(r.strong.across).toBeLessThan(r.soft.across * 0.6);
  expect(Math.abs(r.all.across)).toBeLessThanOrEqual(3);
  expect(r.soft.away).toBe(0x3a);
});

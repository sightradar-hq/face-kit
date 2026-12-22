// Test helpers exposed on window.H. Everything uses synthetic sample faces.
// ?dist=/old/dist tests another build, to check that a test fails without its fix.
const DIST = new URLSearchParams(location.search).get("dist") ?? "/dist";
const FK = await import(DIST + "/standalone/face-kit.js");
window.DIST = DIST;
window.FK = FK;

const load = async (url) => createImageBitmap(await (await fetch(url)).blob());

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Source faces: bitmap + reference box, found by the kit on the large originals. */
async function sources(kit) {
  if (window.__src) return window.__src;
  const out = [];
  for (const name of ["face-a", "face-b", "group"]) {
    const bmp = await load(`/test/fixtures/${name}.webp`);
    const faces = await kit.detect(bmp, { minFacePx: 60 });
    // Single-portrait samples have blurred people in the background: use only their main face.
    const use = name === "group" ? faces : faces.sort((a, b) => b.box.w - a.box.w).slice(0, 1);
    for (const f of use) out.push({ bmp, box: f.box, name });
  }
  return (window.__src = out);
}

function background(g, W, H, r) {
  const grad = g.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, `hsl(${r() * 360},30%,${30 + r() * 30}%)`);
  grad.addColorStop(1, `hsl(${r() * 360},30%,${30 + r() * 30}%)`);
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 60; i++) {
    g.fillStyle = `hsla(${r() * 360},25%,${20 + r() * 60}%,0.5)`;
    g.fillRect(r() * W, r() * H, 20 + r() * W * 0.2, 20 + r() * H * 0.2);
  }
}

/**
 * A synthetic "group photo": face crops (with hair and shoulders) pasted on a busy background,
 * on a jittered grid, at the given face sizes. Returns the canvas and the true face boxes.
 */
async function composite(kit, { W = 4000, H = 3000, sizes = [16, 24, 32, 48, 64, 96, 160], perSize = 8, seed = 1 } = {}) {
  const src = await sources(kit);
  const r = rng(seed);
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext("2d");
  background(g, W, H, r);
  const items = [];
  for (const s of sizes) for (let i = 0; i < perSize; i++) items.push(s);
  items.sort(() => r() - 0.5);
  const cols = Math.ceil(Math.sqrt((items.length * W) / H));
  const rows = Math.ceil(items.length / cols);
  const cw = W / cols, ch = H / rows;
  const truth = [];
  items.forEach((size, i) => {
    const s = src[Math.floor(r() * src.length)];
    const k = size / s.box.w;
    const cx0 = (i % cols) * cw + cw / 2, cy0 = Math.floor(i / cols) * ch + ch / 2;
    const jitter = Math.max(0, Math.min(cw, ch) / 2 - size * 1.2);
    const cx = cx0 + (r() - 0.5) * jitter, cy = cy0 + (r() - 0.5) * jitter;
    // crop: face box grown 0.6x each side, clipped to the source
    const gx = s.box.w * 0.6, gy = s.box.h * 0.6;
    const sx = Math.max(0, s.box.x - gx), sy = Math.max(0, s.box.y - gy);
    const sw = Math.min(s.bmp.width, s.box.x + s.box.w + gx) - sx;
    const sh = Math.min(s.bmp.height, s.box.y + s.box.h + gy) - sy;
    const dx = cx - (s.box.x + s.box.w / 2 - sx) * k, dy = cy - (s.box.y + s.box.h / 2 - sy) * k;
    g.imageSmoothingQuality = "high";
    g.drawImage(s.bmp, sx, sy, sw, sh, dx, dy, sw * k, sh * k);
    truth.push({ x: dx + (s.box.x - sx) * k, y: dy + (s.box.y - sy) * k, w: s.box.w * k, h: s.box.h * k, size });
  });
  return { canvas: c, truth };
}

/** Recall per face size: a true face counts as found when a detection overlaps it with IoU >= 0.3. */
function score(truth, faces) {
  const used = new Set();
  const per = {};
  for (const t of truth) {
    let best = -1, bi = -1;
    faces.forEach((f, i) => { const v = FK.iou(t, f.box); if (v > best) { best = v; bi = i; } });
    const hit = best >= 0.3;
    if (hit) used.add(bi);
    per[t.size] ??= { found: 0, total: 0 };
    per[t.size].total++;
    if (hit) per[t.size].found++;
  }
  return { per, found: truth.length - Object.values(per).reduce((a, p) => a + p.total - p.found, 0), total: truth.length, extra: faces.length - used.size };
}

async function jsHeap() { return performance.memory?.usedJSHeapSize ?? 0; }

window.H = { load, sources, composite, score, rng, jsHeap };
window.HREADY = true;

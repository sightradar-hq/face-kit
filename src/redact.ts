import type { Box, Face, RedactOptions } from "./types.js";
import { makeCanvas, ctx2d, shrink, clamp, type Canvas2D, type AnyCanvas } from "./image.js";
import { num, oneOf } from "./options.js";

/** Where a face is and how it is turned: centre, half width, half height (canvas px) and tilt in radians. */
export interface FaceOval {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  angle: number;
}

export type RedactLevel = "soft" | "strong";

/**
 * The named strengths: blur as a share of the face's short side, how far the blur is mixed towards one even
 * tone, and pixel blocks across the covered face.
 *
 * "soft" is the default and looks natural. "strong" is smoother and more even. Pixel blocks should always be
 * used with "strong". For a sensitive photo use the solid box or pixel blocks.
 */
export const REDACT_LEVELS: Readonly<Record<RedactLevel, { blur: number; even: number; blocks: number }>> = Object.freeze({
  soft: { blur: 0.24, even: 0.25, blocks: 4 },
  strong: { blur: 0.3, even: 0.75, blocks: 3.5 },
});

/** Names up to 0.1.8. */
const OLD_NAMES: Record<string, RedactLevel> = { light: "soft", medium: "soft" };

/** Margin of a front view, and how much a fully turned head adds to it, as shares of the face box on every side. */
const FRONT_MARGIN = 0.05;
const TURN_MARGIN = 0.1;

/**
 * How much more than the face to cover, as a share of the box on every side. On a turned head the ear, beard
 * and hairline come into view, so the margin grows from FRONT_MARGIN by up to TURN_MARGIN. The
 * sign of a turn is that the eyes come closer together.
 * Without eye positions the turn is unknown, and the larger margin is used.
 */
export function turnMargin(f: Pick<Face, "box"> & { keypoints?: Face["keypoints"] }): number {
  const k = f.keypoints;
  const most = FRONT_MARGIN + TURN_MARGIN;
  if (!k || k.length < 2) return most;
  const gap = Math.hypot(k[1][0] - k[0][0], k[1][1] - k[0][1]) / Math.min(f.box.w, f.box.h);
  return Number.isFinite(gap) ? FRONT_MARGIN + TURN_MARGIN * clamp((0.42 - gap) / 0.1, 0, 1) : most;
}

/** Typical width / height of a face from ear to ear and brow to chin. */
const FACE_RATIO = 0.76;

/**
 * The oval of a face, turned with the head. The tilt comes from the line between the eyes together with
 * the line from the eyes to the mouth: on a side view the eyes are close together and say little, and the
 * second line takes over. The detector's box is upright, so for a tilted head it is wider than the face;
 * the oval is the one that would give this box when turned.
 */
export function faceOval(f: Pick<Face, "box"> & { keypoints?: Face["keypoints"] }): FaceOval {
  const { x, y, w, h } = f.box;
  const o: FaceOval = { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, angle: 0 };
  const k = f.keypoints;
  if (!k || k.length < 5 || !k.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return o;
  const [re, le, , rm, lm] = k;
  const ex = le[0] - re[0], ey = le[1] - re[1];
  const mx = (rm[0] + lm[0] - re[0] - le[0]) / 2, my = (rm[1] + lm[1] - re[1] - le[1]) / 2;
  const dx = ex + my, dy = ey - mx; // the eyes-to-mouth line, turned a quarter, points along the eye line
  if (Math.hypot(dx, dy) < 0.15 * Math.min(w, h)) return o; // the points disagree: keep it upright
  o.angle = Math.atan2(dy, dx);
  const c2 = Math.cos(o.angle) ** 2, s2 = 1 - c2;
  // A turned oval's upright box obeys W²+H² = 4(rx²+ry²) at any angle, which gives the size. The box also
  // gives the shape, but not near 45° (it is square there), so lean on the typical shape around it.
  const q = (w * w) / (h * h);
  const den = c2 - q * s2;
  const solved = Math.abs(den) > 0.05 ? Math.sqrt(Math.max(0, (q * c2 - s2) / den)) : FACE_RATIO;
  const sure = Math.cos(2 * o.angle) ** 2;
  const r = clamp(FACE_RATIO + (solved - FACE_RATIO) * sure, 0.62, 1.1);
  o.ry = Math.sqrt((w * w + h * h) / (4 * (1 + r * r)));
  o.rx = r * o.ry;
  return o;
}

/** Short side of the working copy, in cells: plenty for a blur this strong. Crowds use fewer, to stay fast. */
const cellsFor = (faces: number) => (faces > 40 ? 16 : 32);

/** Smallest blur and block, in pixels (times `unit`), so a tiny face does not stay readable. */
const MIN_BLUR = 2.5;
const MIN_BLOCK = 4;
/** Width of the soft edge around pixel blocks, in face sizes. */
const BLOCK_EDGE = 0.08;

const smooth = (t: number) => { const v = clamp(t, 0, 1); return v * v * (3 - 2 * v); };

const kernels = new Map<number, Float32Array>();
function gaussian(exact: number): Float32Array {
  const sigma = Math.round(exact * 20) / 20;
  const known = kernels.get(sigma);
  if (known) return known;
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  if (kernels.size < 200) kernels.set(sigma, k);
  return k;
}

/** Blur one channel plane in place, rows then columns. Outside the plane counts as 0 (the weight plane does too). */
function blurPlane(p: Float32Array, w: number, h: number, k: Float32Array): void {
  const r = (k.length - 1) / 2;
  const line = new Float32Array(Math.max(w, h));
  const pass = (n: number, start: number, step: number) => {
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) v += p[start + j * step] * k[j - i + r];
      line[i] = v;
    }
    for (let i = 0; i < n; i++) p[start + i * step] = line[i];
  };
  for (let y = 0; y < h; y++) pass(w, y * w, 1);
  for (let x = 0; x < w; x++) pass(h, x, w);
}

/** Blur the colours of a small copy, each cell counting by `weight`. Returns three planes. */
function weightedBlur(px: Uint8ClampedArray, weight: Float32Array, w: number, h: number, sigma: number): Float32Array[] {
  const kernel = gaussian(Math.max(0.6, sigma));
  const sum = Float32Array.from(weight);
  blurPlane(sum, w, h, kernel);
  return [0, 1, 2].map((c) => {
    const p = new Float32Array(w * h);
    for (let i = 0; i < p.length; i++) p[i] = px[i * 4 + c] * weight[i];
    blurPlane(p, w, h, kernel);
    for (let i = 0; i < p.length; i++) p[i] /= Math.max(sum[i], 1e-6);
    return p;
  });
}

/**
 * Mix the inner blur towards one tone: the face's own average colour, a little lighter at the top and darker
 * at the bottom and sides. That shading is the same for everyone, so the face still looks round, but the light
 * and colour that belong to this person are gone. `even` 0 keeps the blur, 1 leaves only the average.
 */
function evenTone(px: Uint8ClampedArray, skin: Float32Array, d: Float32Array, strong: Float32Array[], w: number, h: number, region: Box, even: number, down: Dist): void {
  const mean = [0, 0, 0];
  let t = 0;
  for (let i = 0; i < w * h; i++) {
    if (d[i] > 1) continue;
    t += skin[i];
    for (let c = 0; c < 3; c++) mean[c] += px[i * 4 + c] * skin[i];
  }
  if (!t) return;
  for (let i = 0; i < w * h; i++) {
    const v = clamp(down(region.x + ((i % w) + 0.5) / w * region.w, region.y + (Math.floor(i / w) + 0.5) / h * region.h), -1.4, 1.4);
    const shade = 1.05 - 0.09 * v - 0.09 * Math.min(d[i], 1.4) ** 2;
    for (let c = 0; c < 3; c++) strong[c][i] += (Math.min(255, (mean[c] / t) * shade) - strong[c][i]) * even;
  }
}

type Dist = (x: number, y: number) => number;

/** One face or area: where to read a small copy, and how to turn it into the cover. */
interface Job {
  region: Box;
  /** Size of the small copy. */
  w: number;
  h: number;
  dist: Dist;
  paint(px: Uint8ClampedArray): void;
}

/**
 * Blur an area with a soft edge. All of the work is arithmetic on a small copy, so the result is the same
 * in browsers without canvas filters (Safari). `dist` is 1 on the outline of the face or area; the photo is
 * fully replaced up to `full` and untouched from `edge` on.
 *
 * The blur is equally strong all over. On a face the middle takes its colour mostly from the face; towards
 * the outline it eases into the colours that are really there (hair, neck, background), so there is no patch
 * of skin colour with a visible edge.
 */
function softBlur(px: Uint8ClampedArray, w: number, h: number, region: Box, sigma: number, isFace: boolean, dist: Dist, full: number, edge: number, even: number, down: Dist): void {
  const n = w * h;
  const d = new Float32Array(n), opaque = new Float32Array(n), skin = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    d[i] = dist(region.x + ((i % w) + 0.5) / w * region.w, region.y + (Math.floor(i / w) + 0.5) / h * region.h);
    opaque[i] = px[i * 4 + 3] / 255;
    skin[i] = opaque[i] * (isFace ? 1 - 0.85 * smooth((d[i] - 0.8) / 0.4) : 1);
  }
  const strong = weightedBlur(px, skin, w, h, sigma);
  if (isFace && even > 0) evenTone(px, skin, d, strong, w, h, region, even, down);
  const around = isFace ? weightedBlur(px, opaque, w, h, sigma) : strong;
  for (let i = 0; i < n; i++) {
    const rim = smooth((d[i] - 0.8) / 0.4);
    const see = edge > full ? 1 - smooth((d[i] - full) / (edge - full)) : 1;
    const a = see * Math.min(1, opaque[i] * 8);
    for (let c = 0; c < 3; c++) px[i * 4 + c] = strong[c][i] + (around[c][i] - strong[c][i]) * rim;
    px[i * 4 + 3] = a * 255;
  }
}

/** Samples per block side. */
const PER_BLOCK = 4;

/** Average each block, and calm the contrast between neighbours: it alone can give a face away. */
function blockColours(px: Uint8ClampedArray, nx: number, ny: number): { colour: Float32Array[]; there: Float32Array } {
  const mean = new Uint8ClampedArray(nx * ny * 4);
  const there = new Float32Array(nx * ny);
  const stride = nx * PER_BLOCK;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let r = 0, g = 0, b = 0, t = 0;
    for (let y = 0; y < PER_BLOCK; y++) for (let x = 0; x < PER_BLOCK; x++) {
      const p = ((j * PER_BLOCK + y) * stride + i * PER_BLOCK + x) * 4, a = px[p + 3];
      r += px[p] * a; g += px[p + 1] * a; b += px[p + 2] * a; t += a;
    }
    const o = (j * nx + i) * 4;
    if (t) { mean[o] = r / t; mean[o + 1] = g / t; mean[o + 2] = b / t; }
    there[j * nx + i] = t / (255 * PER_BLOCK * PER_BLOCK);
  }
  return { colour: weightedBlur(mean, there, nx, ny, 1), there };
}

/** Longest side of the picture the blocks are drawn in; a larger face is scaled up from it. */
const BLOCK_ART = 900;

/** Square blocks, cut to the face or area with a short soft edge, so none sticks out over hair or background. */
function blockArt(px: Uint8ClampedArray, nx: number, ny: number, grid: Box, size: number, region: Box, dist: Dist, full: number, edge: number): ImageData {
  const { colour, there } = blockColours(px, nx, ny);
  const k = Math.min(1, BLOCK_ART / Math.max(region.w, region.h));
  const w = Math.max(1, Math.round(region.w * k)), h = Math.max(1, Math.round(region.h * k));
  const out = new ImageData(w, h);
  for (let y = 0, p = 0; y < h; y++) {
    const cy = region.y + ((y + 0.5) / h) * region.h;
    const row = clamp(Math.floor((cy - grid.y) / size), 0, ny - 1) * nx;
    for (let x = 0; x < w; x++, p += 4) {
      const cx = region.x + ((x + 0.5) / w) * region.w;
      const d = dist(cx, cy);
      if (d >= edge && edge > full) continue;
      const i = row + clamp(Math.floor((cx - grid.x) / size), 0, nx - 1);
      if (!there[i]) continue;
      out.data[p] = colour[0][i]; out.data[p + 1] = colour[1][i]; out.data[p + 2] = colour[2][i];
      out.data[p + 3] = edge > full ? 255 * (1 - smooth((d - full) / (edge - full))) : 255;
    }
  }
  return out;
}

/** Read the small copies of all jobs with a single read-back from the canvas, then paint them. */
function runJobs(g: Canvas2D, jobs: Job[]): void {
  if (!jobs.length) return;
  const W = Math.max(1024, ...jobs.map((j) => j.w));
  const at: [number, number][] = [];
  let x = 0, y = 0, row = 0;
  for (const j of jobs) {
    if (x + j.w > W) { x = 0; y += row; row = 0; }
    at.push([x, y]);
    x += j.w; row = Math.max(row, j.h);
  }
  const atlas = makeCanvas(W, y + row);
  const ag = ctx2d(atlas, false);
  ag.imageSmoothingEnabled = true;
  ag.imageSmoothingQuality = "medium";
  jobs.forEach((j, i) => {
    const { region: r, w, h } = j;
    let src = g.canvas as CanvasImageSource, sx = r.x, sy = r.y, sw = r.w, sh = r.h;
    // A big shrink goes in halves, see shrink(); the last step lands on the shared canvas.
    if (sw > 2 * w || sh > 2 * h) {
      src = shrink(src, sx, sy, sw, sh, Math.min(Math.ceil(sw), 2 * w), Math.min(Math.ceil(sh), 2 * h)) as CanvasImageSource;
      sx = sy = 0; sw = Math.min(Math.ceil(sw), 2 * w); sh = Math.min(Math.ceil(sh), 2 * h);
    }
    ag.drawImage(src, sx, sy, sw, sh, at[i][0], at[i][1], w, h);
  });
  const all = ag.getImageData(0, 0, W, y + row).data;
  jobs.forEach((j, i) => {
    const px = new Uint8ClampedArray(j.w * j.h * 4);
    for (let q = 0; q < j.h; q++) {
      const o = ((at[i][1] + q) * W + at[i][0]) * 4;
      px.set(all.subarray(o, o + j.w * 4), q * j.w * 4);
    }
    // A browser that runs out of canvas memory draws nothing and says nothing. Never take that for a cover.
    if (px.every((v, k) => k % 4 !== 3 || v === 0) && hasPixels(g, j.region)) throw new Error("face-kit: redact could not read the photo, so a face is not covered");
    j.paint(px);
  });
}

function hasPixels(g: Canvas2D, r: Box): boolean {
  const x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y));
  const w = Math.min(g.canvas.width, Math.ceil(r.x + r.w)) - x, h = Math.min(g.canvas.height, Math.ceil(r.y + r.h)) - y;
  return w > 0 && h > 0 && g.getImageData(x, y, w, h).data.some((v, i) => i % 4 === 3 && v > 0);
}

/**
 * Hide faces on a canvas in place, synchronously. Pure drawing: no models, works on the page or in a worker.
 * Accepts a canvas or its 2D context. Boxes are in canvas pixels.
 *
 * A Face (from detect), or { box } with or without keypoints, gets a soft oval that follows the face and its
 * tilt, and reaches further on a turned head (see turnMargin). A plain Box, such as an area somebody drew by hand, is covered all the way to its corners, with a
 * soft edge around it.
 *
 * Throws when a face cannot be covered (a box that is not a real box, a canvas that cannot be read) instead
 * of skipping it. A box that lies fully outside the canvas needs no cover.
 */
export function redact(target: AnyCanvas | Canvas2D, faces: (Face | { box: Box; keypoints?: Face["keypoints"] } | Box)[], opts: RedactOptions = {}): void {
  const g: Canvas2D = "getContext" in target ? ctx2d(target as AnyCanvas, false) : (target as Canvas2D);
  const W = g.canvas.width, H = g.canvas.height;
  const style = oneOf("style", opts.style, ["blur", "pixelate", "box"] as const, "blur");
  const wanted = oneOf("shape", opts.shape, ["auto", "face", "area", "rect", "ellipse"] as const, "auto");
  const pad = num("pad", opts.pad, 0.2, 0, 2);
  const margin = num("margin", opts.margin, 0, 0, 5);
  const unit = num("unit", opts.unit, 1, 0.01, 1000);
  const name = typeof opts.strength === "string" ? OLD_NAMES[opts.strength] ?? opts.strength : opts.strength;
  const named = typeof name === "string" && name in REDACT_LEVELS ? REDACT_LEVELS[name as RedactLevel] : undefined;
  const level = named ?? REDACT_LEVELS.soft;
  const strength = named ? named.blur : num("strength", name, level.blur, 0.01, 2);
  const even = num("even", opts.even, level.even, 0, 1);
  const blocks = num("blocks", opts.blocks, level.blocks, 2, 256);
  // Check everything before drawing anything.
  faces.forEach((f, i) => {
    const b = f && ("box" in f ? f.box : f);
    if (!b || ![b.x, b.y, b.w, b.h].every(Number.isFinite) || b.w <= 0 || b.h <= 0) {
      throw new TypeError(`face-kit: redact cannot cover face ${i}: its box is ${JSON.stringify(b)}`);
    }
  });
  const cells = cellsFor(faces.length);

  const draw = (fn: () => void) => {
    g.save();
    // Whatever the app drew with before must not move or thin out the cover: boxes are in canvas pixels.
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    g.shadowColor = "transparent";
    if ("filter" in g) (g as any).filter = "none";
    try { fn(); } finally { g.restore(); }
  };

  // Faces that overlap must not read each other's uncovered pixels, so they go in different rounds. All of
  // a round is read at once, and each face takes the first round without a neighbour in it.
  const rounds: Job[][] = [];
  const add = (j: Job) => {
    const r = j.region;
    const free = rounds.find((round) => !round.some(({ region: o }) => r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h));
    if (free) free.push(j);
    else rounds.push([j]);
  };

  for (const f of faces) {
    const face = "box" in f ? f : { box: f };
    const b = face.box;
    const shape = wanted !== "auto" ? wanted : style === "box" ? "rect" : "box" in f ? "face" : "area";
    const o: FaceOval = shape === "face" ? faceOval(face) : { cx: b.x + b.w / 2, cy: b.y + b.h / 2, rx: b.w / 2, ry: b.h / 2, angle: 0 };
    // Strength follows the face, not the margin. A long thin area (a name, a number plate) is hidden by its
    // length: its short side is only as tall as the letters.
    const short = 2 * (shape === "area" ? Math.max(Math.min(o.rx, o.ry), Math.max(o.rx, o.ry) / 3) : Math.min(o.rx, o.ry));
    const grow = 1 + 2 * (margin + (shape === "face" ? turnMargin(face) : 0));
    o.rx *= grow;
    o.ry *= grow;
    const cos = Math.cos(o.angle), sin = Math.sin(o.angle);
    // How far the cover reaches, in face sizes: full, then faded out. Hard shapes have no fade.
    const hard = shape === "rect" || shape === "ellipse";
    const full = hard ? 1 + 2 * pad : shape === "face" ? 1 + 0.5 * pad : 1;
    // Blocks are cut with a short edge: a long fade would show half-transparent squares.
    const edge = hard ? full : style === "pixelate" ? full + BLOCK_EDGE : shape === "face" ? 1 + 1.5 * pad : 1 + Math.max(0.05, pad);
    const square = shape === "rect" || shape === "area";
    const dist: Dist = (x, y) => {
      const u = ((x - o.cx) * cos + (y - o.cy) * sin) / o.rx, v = ((y - o.cy) * cos - (x - o.cx) * sin) / o.ry;
      if (!square) return Math.hypot(u, v);
      // Rounded only outside the box: 1 on its outline, corners included.
      const p = Math.max(Math.abs(u) - 1, 0), q = Math.max(Math.abs(v) - 1, 0);
      return p || q ? 1 + Math.hypot(p, q) : Math.max(Math.abs(u), Math.abs(v));
    };
    const reach = (r: number) => square ? { x: o.rx * r, y: o.ry * r }
      : { x: r * Math.hypot(o.rx * cos, o.ry * sin), y: r * Math.hypot(o.rx * sin, o.ry * cos) };
    const half = reach(edge);
    const x = Math.max(0, Math.floor(o.cx - half.x)), y = Math.max(0, Math.floor(o.cy - half.y));
    const region: Box = { x, y, w: Math.min(W, Math.ceil(o.cx + half.x)) - x, h: Math.min(H, Math.ceil(o.cy + half.y)) - y };
    if (region.w < 1 || region.h < 1) continue; // outside the canvas
    const outline = () => {
      g.beginPath();
      if (square) g.rect(o.cx - o.rx * full, o.cy - o.ry * full, 2 * o.rx * full, 2 * o.ry * full);
      else g.ellipse(o.cx, o.cy, o.rx * full, o.ry * full, o.angle, 0, Math.PI * 2);
    };
    if (style === "box") {
      draw(() => { g.fillStyle = opts.color ?? "#000"; outline(); g.fill(); });
    } else if (style === "pixelate") {
      const s = Math.max(2, Math.round(Math.max(MIN_BLOCK * unit, (short * (1 + 1.5 * pad)) / blocks)));
      const nx = 2 * Math.ceil(half.x / s) + 1, ny = 2 * Math.ceil(half.y / s) + 1;
      const grid: Box = { x: Math.round(o.cx - (nx * s) / 2), y: Math.round(o.cy - (ny * s) / 2), w: nx * s, h: ny * s };
      add({ region: grid, w: nx * PER_BLOCK, h: ny * PER_BLOCK, dist, paint: (px) => draw(() => {
        const art = blockArt(px, nx, ny, grid, s, region, dist, full, edge);
        const c = makeCanvas(art.width, art.height);
        ctx2d(c, false).putImageData(art, 0, 0);
        if (hard) { outline(); g.clip(); }
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = "high";
        g.drawImage(c as CanvasImageSource, 0, 0, art.width, art.height, region.x, region.y, region.w, region.h);
      }) });
    } else {
      const k = Math.min(1, cells / short);
      const w = Math.max(2, Math.round(region.w * k)), h = Math.max(2, Math.round(region.h * k));
      add({ region, w, h, dist, paint: (px) => draw(() => {
        softBlur(px, w, h, region, Math.max(MIN_BLUR * unit, short * strength) * k, shape === "face", dist, full, edge, even, (x, y) => ((y - o.cy) * cos - (x - o.cx) * sin) / o.ry);
        const small = makeCanvas(w, h);
        ctx2d(small, false).putImageData(new ImageData(px as any, w, h), 0, 0);
        if (hard) { outline(); g.clip(); }
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = "high";
        g.drawImage(small as CanvasImageSource, 0, 0, w, h, region.x, region.y, region.w, region.h);
      }) });
    }
  }
  for (const round of rounds) runJobs(g, round);
}

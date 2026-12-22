/** Anything face-kit accepts as an image. */
export type ImageInput =
  | ImageBitmap
  | Blob
  | ImageData
  | HTMLImageElement
  | HTMLCanvasElement
  | OffscreenCanvas
  | HTMLVideoElement
  | VideoFrame;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A detected face. Coordinates are pixels in the original image. */
export interface Face {
  box: Box;
  /** Detector confidence, 0..1. */
  score: number;
  /**
   * Five points in this order: right eye, left eye, nose tip, right mouth corner,
   * left mouth corner ("right" is the person's right, which is on the image's left).
   */
  keypoints: [number, number][];
  /** Which detector found it. "blazeface" faces have estimated mouth corners. */
  source: "yunet" | "blazeface";
}

export type Feature = "detect" | "landmarks" | "quality" | "embed";
export type Backend = "auto" | "wasm" | "webgpu";

export interface FaceKitOptions {
  /** URL prefix where `npx face-kit-assets <dir>` copied the files. Default "/face-kit/". */
  assetsBase?: string;
  /** Models to load up front. Anything else loads the first time you use it. Default ["detect"]. */
  features?: Feature[];
  /** ONNX Runtime backend for YuNet and SFace. "auto" (default) currently means WASM; "webgpu" uses WebGPU when an adapter exists, else WASM. */
  backend?: Backend;
  /** WASM threads for ONNX Runtime. Default 1 (needs cross-origin isolation for more). */
  numThreads?: number;
  /**
   * Blocks MediaPipe's built-in usage logging to Google. "auto" (default) is "strict" in a worker
   * (only your own origin and assetsBase's origin) and "telemetry" on the main thread (only known
   * telemetry hosts). false turns it off.
   */
  networkGuard?: "auto" | "strict" | "telemetry" | false;
}

export interface DetectOptions {
  /** Smallest face you care about, in original-image pixels. Default 20. */
  minFacePx?: number;
  /** "auto" tiles large images so small faces are found; false runs one downscaled pass. Default "auto". */
  tiles?: "auto" | false;
  /** Minimum detector score. Default 0.6. */
  minScore?: number;
  /** Also run BlazeFace full-range and merge its boxes. Default true. */
  blazeface?: boolean;
  /** IoU above which two boxes are the same face. Default 0.3. */
  nmsIou?: number;
  /** Upper bound on YuNet tiles for one image. Default 36. */
  maxTiles?: number;
}

export interface LandmarksResult {
  /** 478 points [x, y, z]. x and y are pixels in the original image; z uses the same scale as x (smaller = closer to camera). */
  points: [number, number, number][];
  /** 52 blendshape scores by name, 0..1 (eyeBlinkLeft, jawOpen, ...). */
  blendshapes?: Record<string, number>;
  /** 4x4 face transformation matrix, column-major (as MediaPipe returns it). */
  matrix: number[];
  /** Head pose in degrees derived from the matrix: 0,0,0 faces the camera. */
  pose: { yaw: number; pitch: number; roll: number };
}

export interface QualityThresholds {
  faceCount: number; // exact number of faces wanted, default 1
  minFacePx: number; // shorter side of the face, forehead to chin, default 80
  maxFaceRatio: number; // largest share of the frame width or height the face box may take (too close), default 0.85
  minSharpness: number; // Laplacian variance on a 128 px crop of the inner face normalised to a fixed contrast, default 15
  /**
   * Mean luma of the face, 0..255, default 70. A face under it fails only when the whole picture is dim
   * too (see minSceneWhite), because darker skin is under it in perfectly good light.
   */
  minBrightness: number;
  /**
   * The picture counts as dim when 99% of it is darker than this, default 140. 256 makes minBrightness a
   * hard limit for every photo; that fails many people with darker skin, so avoid it.
   */
  minSceneWhite: number;
  minHighlight: number; // the brightest 5% of the face must reach this, default 60
  maxClippedLow: number; // largest share of face pixels that may be black (<= 8), default 0.2
  maxBrightness: number; // default 210
  maxYaw: number; // degrees, default 20
  maxPitch: number; // default 25
  maxRoll: number; // default 25
  maxBlink: number; // eyeBlink blendshape score, default 0.5
}

export interface QualityChecks {
  /** Faces clearly in the shot (at least 35% of the main face's width); background faces are ignored. */
  faceCount: number;
  faceSizePx: number;
  /** False when the face is cut off by an image edge or fills more than maxFaceRatio of the frame. */
  inFrame: boolean;
  sharpness: number;
  brightness: number;
  yaw: number;
  pitch: number;
  roll: number;
  eyesOpen: boolean;
  /** Not measured yet in this version. */
  occlusion?: number;
}

export interface QualityResult {
  passed: boolean;
  checks: QualityChecks;
  /** Which checks failed, by name. */
  failed: (keyof QualityChecks)[];
  /**
   * Checks that could not run in this browser (pose and eyes-open need MediaPipe landmarks,
   * which need WebGL). They are skipped, not failed; `passed` covers the other checks only.
   */
  unavailable: (keyof QualityChecks)[];
  /** False when some checks were unavailable. */
  complete: boolean;
  /** Short, user-facing advice for each failed check. */
  tips: string[];
  /** The face the checks were run on (the largest one). */
  face?: Face;
  /** Faces that count for faceCount. */
  faces: Face[];
  /** Image size the checks ran on. */
  width: number;
  height: number;
  /** Luma that 95% of the face's pixels stay under, and that 99% of the whole picture stays under (what the light check uses). */
  highlight: number;
  sceneWhite: number;
  /** Share of face pixels blown out (>= 250) or crushed (<= 8). */
  clippedHigh: number;
  clippedLow: number;
  /** Blink blendshape scores, 0 open .. 1 closed (the subject's left and right eye). */
  eyeBlinkLeft: number;
  eyeBlinkRight: number;
  /** "cut" when an image edge cuts the face, "close" when it fills too much of the frame. */
  frame: "ok" | "cut" | "close";
}

export interface RedactOptions {
  /** "blur" (default) is soft and face-shaped. "pixelate" uses square blocks, cut to the shape of the face; use it with strength: "strong". "box" is a solid box. */
  style?: "blur" | "pixelate" | "box";
  /**
   * How far past the face the cover reaches. Default 0.2: fully covered to 1 + pad/2 = 1.1 times the face and its margin,
   * faded out by 1 + 1.5 pad = 1.3 times. For the hard shapes "rect" and "ellipse", the box grows by this
   * fraction of its size on every side.
   */
  pad?: number;
  /** Cover more than the face: the oval, area or box grows by this fraction of its size on every side, before `pad`. Default 0. A face already gets a small margin, larger on a turned head (see turnMargin); this is added to it. */
  margin?: number;
  /**
   * Canvas pixels per preview pixel, for the smallest blur (2.5 px) and block (4 px) on tiny faces. Default 1.
   * When a photo is shown small and exported larger, pass export width / preview width for the export, so
   * tiny faces look the same in both.
   */
  unit?: number;
  /**
   * How the blur looks: "soft" (default) looks natural, "strong" is smoother and more even. It also sets the size
   * of the pixel blocks: always use "strong" with style "pixelate". For a sensitive photo use the solid box, which
   * keeps nothing of the covered area, or pixel blocks.
   * "light" and "medium" are old names for "soft". A number sets the blur itself (its standard deviation, as a
   * fraction of the face's short side; soft is 0.24, strong 0.3). Smaller numbers blur less.
   */
  strength?: number | "soft" | "strong" | "light" | "medium";
  /** How far the blur of a face is mixed towards one even skin tone, 0 to 1. Default 0.25 for "soft", 0.75 for "strong". */
  even?: number;
  /** Pixelate: blocks across the covered face. Default 4 for "soft", 3.5 for "strong". More blocks hide less. */
  blocks?: number;
  /** Fill colour (box). Default "#000". */
  color?: string;
  /**
   * "auto" (default): "face" for a Face from detect, "area" for a plain Box, "rect" for the solid box.
   * "face": an oval turned with the head. "area": the whole box, corners included, with a soft edge.
   * "rect" and "ellipse": hard edges, not turned.
   */
  shape?: "auto" | "face" | "area" | "rect" | "ellipse";
}

export interface ImageMetadata {
  /**
   * File type by its first bytes, whatever its name says. "unknown" means the file is not a photo
   * face-kit knows (text, a video, an empty or damaged file): hasMetadata is then false, but that
   * does not mean the file is clean.
   */
  format: import("./lossless.js").ImageFormat;
  gps?: { latitude: number; longitude: number; altitude?: number };
  camera?: { make?: string; model?: string; lens?: string; software?: string };
  date?: Date;
  /** Every tag exifr found (EXIF, GPS, XMP, IPTC, ICC), keyed by tag name. */
  raw: Record<string, unknown>;
  /** True when the file has any EXIF, GPS, XMP or IPTC data other than the image orientation. */
  hasMetadata: boolean;
}

export interface StripOptions {
  /**
   * true: cut the metadata out without re-encoding (JPEG, PNG, WebP only; throws otherwise).
   * false: always re-encode through a canvas.
   * Default: lossless when the format allows it and `type` is unset or the same, else re-encode.
   */
  lossless?: boolean;
  /** Output type. Default: same as input for JPEG/PNG/WebP, else image/jpeg. A different type forces a re-encode. */
  type?: "image/jpeg" | "image/png" | "image/webp";
  /** Encoder quality for JPEG/WebP, 0..1. Default 0.92. */
  quality?: number;
}

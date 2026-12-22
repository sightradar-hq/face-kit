export interface Capability {
  /** true once loaded, false when it cannot run here, undefined while not tried yet. */
  available: boolean | undefined;
  /** Why it is unavailable. */
  reason?: string;
}

export interface Capabilities {
  webgl: boolean;
  blazeface: Capability;
  landmarks: Capability;
}

/** Thrown when a feature cannot run in this browser (for example no WebGL for MediaPipe). */
export class FaceKitUnavailableError extends Error {
  readonly code = "FACEKIT_UNAVAILABLE";
  constructor(readonly feature: string, readonly reason: string) {
    super(`face-kit: ${feature} is not available in this browser: ${reason}`);
    this.name = "FaceKitUnavailableError";
  }
}


/** Thrown when a model or runtime file could not be downloaded. Trying again later can work. */
export class FaceKitAssetError extends Error {
  readonly code = "FACEKIT_ASSET";
  constructor(readonly url: string, readonly reason: string) {
    super(`face-kit: could not load ${url}: ${reason}`);
    this.name = "FaceKitAssetError";
  }
}

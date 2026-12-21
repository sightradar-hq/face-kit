/**
 * The <face-capture> element moved to its own package so only one library registers the tag:
 * npm install sightradar-face-capture (https://github.com/sightradar-hq/face-capture).
 * To run it on face-kit's engine, use createQualityEngine from "sightradar-face-kit/engine".
 */
export const FACE_CAPTURE_MOVED =
  "face-kit no longer ships <face-capture>. Use the sightradar-face-capture package; createQualityEngine from sightradar-face-kit/engine plugs face-kit into it.";
if (typeof console !== "undefined") console.warn(FACE_CAPTURE_MOVED);

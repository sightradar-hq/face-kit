// Removes WebGL from OffscreenCanvas in this worker (like a browser with no GPU access).
const orig = OffscreenCanvas.prototype.getContext;
OffscreenCanvas.prototype.getContext = function (type, ...rest) {
  if (/webgl/i.test(String(type))) return null;
  return orig.call(this, type, ...rest);
};

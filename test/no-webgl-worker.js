// Test-only worker: no WebGL, then face-kit's normal worker. Static imports run in order.
import "./no-webgl-patch.js";
import "/examples/face-kit/face-kit.worker.js";

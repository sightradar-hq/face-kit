/**
 * Ready-made module worker. Start it with `createFaceKitWorker()` from "sightradar-face-kit/client",
 * or load `face-kit.worker.js` from your assets folder yourself.
 */
import { installNetworkGuard } from "./guard.js";
import { createFaceKit, type FaceKit } from "./kit.js";
import { readMetadata, stripMetadata } from "./metadata.js";

installNetworkGuard("strict");

let kit: Promise<FaceKit> | undefined;

const methods: Record<string, (...a: any[]) => any> = {
  async init(opts) {
    kit = createFaceKit(opts);
    const k = await kit;
    return { backend: k.backend, DEFAULT_THRESHOLD: k.DEFAULT_THRESHOLD, capabilities: k.capabilities };
  },
  async detect(img, o) { return (await need()).detect(img, o); },
  async landmarks(img, f) { return (await need()).landmarks(img, f); },
  async quality(img, o) { return (await need()).quality(img, o); },
  async embed(img, f) { return (await need()).embed(img, f); },
  async load(f) { await (await need()).load(f); return (await need()).backend; },
  async capabilities() { return (await need()).capabilities; },
  readMetadata: (b) => readMetadata(b),
  stripMetadata: (b, o) => stripMetadata(b, o),
  blocked: async () => (await import("./guard.js")).blockedRequests(),
  async dispose() { (await kit)?.dispose(); kit = undefined; },
};

function need(): Promise<FaceKit> {
  if (!kit) throw new Error("face-kit worker: call init first");
  return kit;
}

self.onmessage = async (e: MessageEvent) => {
  const { id, method, args } = e.data ?? {};
  if (typeof id !== "number" || !(method in methods)) return;
  try {
    const result = await methods[method](...(args ?? []));
    const transfer = result instanceof Float32Array ? [result.buffer] : [];
    (self as any).postMessage({ id, result }, transfer);
  } catch (err: any) {
    (self as any).postMessage({ id, error: String(err?.message ?? err), code: err?.code, feature: err?.feature, reason: err?.reason, url: err?.url });
  }
};

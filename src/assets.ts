import { FaceKitAssetError } from "./errors.js";

/** Base for relative asset paths. A worker started from a blob: URL has no usable path, so use its origin. */
export function pageBase(): string | undefined {
  if (typeof document !== "undefined") return document.baseURI;
  const l = globalThis.location;
  if (!l) return undefined;
  return l.protocol === "blob:" || l.protocol === "data:" ? l.origin + "/" : l.href;
}

/** Absolute assets URL with a trailing slash. */
export function resolveBase(assetsBase: string | undefined): string {
  let base = assetsBase || "/face-kit/";
  if (!base.endsWith("/")) base += "/";
  return new URL(base, pageBase()).href;
}

const HINT = "Copy the files with `npx face-kit-assets <public folder>` and point assetsBase at them.";

/** Fetch a model file. Fails with a clear message when the server answers with an error or an HTML page. */
export async function fetchAsset(url: string): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new FaceKitAssetError(url, `the request failed (${String((e as any)?.message ?? e)})`);
  }
  if (!res.ok) throw new FaceKitAssetError(url, `the server answered ${res.status}. ${HINT}`);
  // Dev servers and single-page apps answer unknown paths with index.html and status 200.
  if (/text\/html/i.test(res.headers.get("content-type") ?? "")) {
    throw new FaceKitAssetError(url, `the server sent an HTML page, so the file is not there. ${HINT}`);
  }
  try {
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    throw new FaceKitAssetError(url, `the download was cut off (${String((e as any)?.message ?? e)})`);
  }
}

/**
 * Network guard. @mediapipe/tasks-vision sends usage logs (no image data) to a Google endpoint
 * every 60 s, with no option to turn it off. face-kit blocks that so "nothing leaves your device" stays true.
 *
 * - "strict": fetch, XMLHttpRequest, sendBeacon, WebSocket and EventSource may only reach the page's
 *   own origin (plus origins you allow, and data:/blob: URLs). Default inside a Web Worker.
 * - "telemetry": only known telemetry hosts are blocked; your app's other requests are untouched.
 *   Default on the main thread, so face-kit does not break your own analytics or API calls.
 * - false: no guard.
 */
export type GuardMode = "strict" | "telemetry" | false;

const TELEMETRY = [/(^|\.)odml\.pa\.googleapis\.com$/i, /(^|\.)play\.googleapis\.com$/i, /(^|\.)firebaselogging(-pa)?\.googleapis\.com$/i];

interface GuardState {
  mode: Exclude<GuardMode, false>;
  allow: Set<string>;
  blocked: string[];
}

const KEY = "__faceKitNetworkGuard";

function state(): GuardState | undefined {
  return (globalThis as any)[KEY];
}

/** True when the URL may be requested under the current guard. */
export function isAllowed(url: string | URL): boolean {
  const s = state();
  if (!s) return true;
  let u: URL;
  try {
    u = new URL(String(url), globalThis.location?.href);
  } catch {
    return true; // let the platform raise its own error
  }
  if (u.protocol === "data:" || u.protocol === "blob:") return true;
  if (TELEMETRY.some((re) => re.test(u.hostname))) return false;
  if (s.mode === "telemetry") return true;
  return u.origin === globalThis.location?.origin || s.allow.has(u.origin);
}

function block(url: string) {
  const s = state();
  if (s && s.blocked.length < 100) s.blocked.push(url);
}

/** URLs the guard refused so far (for tests and transparency). */
export function blockedRequests(): string[] {
  return [...(state()?.blocked ?? [])];
}

export function isWorker(): boolean {
  return typeof (globalThis as any).WorkerGlobalScope !== "undefined" && globalThis instanceof (globalThis as any).WorkerGlobalScope;
}

/**
 * Install the guard once per JavaScript realm (page, worker or offscreen document).
 * Calling it again can only widen the allow list or move from "telemetry" to "strict".
 */
export function installNetworkGuard(mode: GuardMode | "auto" = "auto", allowOrigins: string[] = []): void {
  if (mode === false) return;
  const m: "strict" | "telemetry" = mode === "auto" ? (isWorker() ? "strict" : "telemetry") : mode;
  const existing = state();
  if (existing) {
    if (m === "strict") existing.mode = "strict";
    for (const o of allowOrigins) existing.allow.add(o);
    return;
  }
  const s: GuardState = { mode: m, allow: new Set(allowOrigins), blocked: [] };
  (globalThis as any)[KEY] = s;
  const g = globalThis as any;

  if (typeof g.fetch === "function") {
    const orig = g.fetch.bind(g);
    g.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" || input instanceof URL ? String(input) : (input as Request).url;
      if (!isAllowed(url)) {
        block(url);
        return Promise.reject(new TypeError(`face-kit network guard blocked ${url}`));
      }
      return orig(input as any, init);
    };
  }
  if (typeof g.XMLHttpRequest === "function") {
    const open = g.XMLHttpRequest.prototype.open;
    g.XMLHttpRequest.prototype.open = function (method: string, url: string | URL, ...rest: any[]) {
      if (!isAllowed(url)) {
        block(String(url));
        throw new DOMException(`face-kit network guard blocked ${url}`, "SecurityError");
      }
      return open.call(this, method, url, ...rest);
    };
  }
  const nav = g.navigator;
  if (nav && typeof nav.sendBeacon === "function") {
    const beacon = nav.sendBeacon.bind(nav);
    try {
      nav.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
        if (!isAllowed(url)) { block(String(url)); return false; }
        return beacon(url, data);
      };
    } catch { /* read-only in some engines */ }
  }
  for (const name of ["WebSocket", "EventSource"]) {
    const C = g[name];
    if (typeof C !== "function") continue;
    const Wrapped = function (this: unknown, url: string | URL, ...rest: any[]) {
      const http = String(url).replace(/^ws/, "http");
      if (!isAllowed(http)) {
        block(String(url));
        throw new DOMException(`face-kit network guard blocked ${url}`, "SecurityError");
      }
      return new C(url, ...rest);
    } as any;
    Wrapped.prototype = C.prototype;
    Object.setPrototypeOf(Wrapped, C);
    g[name] = Wrapped;
  }
}

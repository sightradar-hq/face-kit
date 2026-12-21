/**
 * <face-capture> — a minimal camera selfie element that only lets the user take the photo
 * when face-kit's quality checks pass. Everything runs on the device.
 *
 *   <script type="module">import "sightradar-face-kit/capture";</script>
 *   <face-capture assets-base="/face-kit/" auto-capture></face-capture>
 *   el.addEventListener("capture", (e) => e.detail.blob)
 *
 * Attributes: assets-base, auto-capture (take it after 3 passing checks in a row),
 * interval (ms between checks, default 400), facing ("user" | "environment").
 * Events: "capture" {blob, quality}, "quality" {quality}, "error" {error}.
 * Parts for styling: video, tip, button.
 */
import { createFaceKitWorker, type FaceKitWorker } from "./client.js";
import type { QualityResult, QualityThresholds } from "./types.js";

const css = `
:host{display:inline-block;position:relative;max-width:100%;font:14px/1.4 system-ui,sans-serif}
video{display:block;width:100%;border-radius:12px;background:#111;transform:scaleX(-1)}
:host([facing=environment]) video{transform:none}
.bar{display:flex;gap:8px;align-items:center;margin-top:8px}
.tip{flex:1;color:#444}
.tip.ok{color:#0a7a3a}
button{padding:8px 14px;border-radius:8px;border:0;background:#111;color:#fff;cursor:pointer}
button:disabled{opacity:.4;cursor:not-allowed}
`;

export class FaceCaptureElement extends HTMLElement {
  thresholds: Partial<QualityThresholds> = {};
  private kit?: FaceKitWorker;
  private stream?: MediaStream;
  private timer?: number;
  private passes = 0;
  private last?: QualityResult;
  private video: HTMLVideoElement;
  private tip: HTMLElement;
  private button: HTMLButtonElement;

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${css}</style><video part="video" playsinline muted></video>
      <div class="bar"><span class="tip" part="tip">Starting camera…</span><button part="button" disabled>Take photo</button></div>`;
    this.video = root.querySelector("video")!;
    this.tip = root.querySelector(".tip")!;
    this.button = root.querySelector("button")!;
    this.button.addEventListener("click", () => this.capture());
  }

  async connectedCallback() {
    try {
      this.kit ??= await createFaceKitWorker({
        assetsBase: this.getAttribute("assets-base") ?? "/face-kit/",
        features: ["quality"],
      });
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: this.getAttribute("facing") ?? "user", width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      this.video.srcObject = this.stream;
      await this.video.play();
      this.tick();
    } catch (error) {
      this.tip.textContent = "Camera or face check is not available.";
      this.dispatchEvent(new CustomEvent("error", { detail: { error } }));
    }
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.kit?.dispose();
    this.kit = undefined;
  }

  private async tick() {
    if (!this.isConnected || !this.kit) return;
    try {
      if (this.video.videoWidth) {
        const frame = await createImageBitmap(this.video);
        const q = await this.kit.quality(frame, { thresholds: this.thresholds });
        this.last = q;
        this.passes = q.passed ? this.passes + 1 : 0;
        this.button.disabled = !q.passed;
        this.tip.textContent = q.passed ? "Looks good." : q.tips[0] ?? "";
        this.tip.classList.toggle("ok", q.passed);
        this.dispatchEvent(new CustomEvent("quality", { detail: { quality: q } }));
        if (q.passed && this.passes >= 3 && this.hasAttribute("auto-capture")) {
          await this.capture();
          return;
        }
      }
    } catch (error) {
      this.dispatchEvent(new CustomEvent("error", { detail: { error } }));
    }
    this.timer = setTimeout(() => this.tick(), Number(this.getAttribute("interval") ?? 400)) as unknown as number;
  }

  /** Take the photo now (only if the last check passed). Resolves to the JPEG blob. */
  async capture(): Promise<Blob | undefined> {
    if (!this.last?.passed) return undefined;
    const c = document.createElement("canvas");
    c.width = this.video.videoWidth;
    c.height = this.video.videoHeight;
    c.getContext("2d")!.drawImage(this.video, 0, 0);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
    if (!blob) return undefined;
    this.dispatchEvent(new CustomEvent("capture", { detail: { blob, quality: this.last } }));
    return blob;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("face-capture")) {
  customElements.define("face-capture", FaceCaptureElement);
}

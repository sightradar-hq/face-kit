import { defineConfig } from "@playwright/test";

const exe = process.env.CHROME_PATH || undefined;
const gpuArgs = ["--enable-unsafe-webgpu", "--enable-features=Vulkan,WebGPU", "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader", "--ignore-gpu-blocklist"];

export default defineConfig({
  testDir: "test",
  timeout: 15 * 60_000,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:4310", launchOptions: { executablePath: exe, args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"] } },
  webServer: { command: "node test/server.mjs 4310", url: "http://localhost:4310/package.json", reuseExistingServer: true },
  projects: [
    { name: "wasm", use: { browserName: "chromium" } },
    { name: "webgpu", use: { browserName: "chromium", launchOptions: { executablePath: exe, args: ["--enable-precise-memory-info", "--js-flags=--expose-gc", ...gpuArgs] } } },
  ],
});

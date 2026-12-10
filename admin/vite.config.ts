import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/admin/",
  build: { outDir: "../dist/admin", emptyOutDir: true },
  server: { host: "127.0.0.1", proxy: {
    "/api": "http://127.0.0.1:4747",
    "/": { target: "ws://127.0.0.1:4747", ws: true, bypass: req => req.headers.upgrade === "websocket" ? undefined : req.url },
  } },
  test: { environment: "jsdom", globals: false, include: ["src/**/*.test.{ts,tsx}"] },
});

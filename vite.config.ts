import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { mediaDevApi } from "./scripts/media-dev-plugin";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), mediaDevApi()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
});

import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const backend = process.env.PAPERREAD_BACKEND ?? "http://127.0.0.1:8000";

export default defineConfig({
  test: { include: ["src/**/*.test.{ts,tsx}"] },
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": backend } },
  build: { outDir: "dist", chunkSizeWarningLimit: 2000 },
});

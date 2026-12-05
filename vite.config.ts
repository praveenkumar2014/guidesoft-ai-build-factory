import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  root: path.resolve(__dirname, "frontend"),
  build: {
    outDir: path.resolve(__dirname, "dist/frontend"),
    emptyOutDir: true
  },
  server: {
    port: 4050,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4040",
        changeOrigin: true
      }
    }
  }
});

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  root: path.resolve(__dirname, "frontend"),
  base: "/",
  build: {
    outDir: path.resolve(__dirname, "dist/frontend"),
    emptyOutDir: true
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:4102",
        changeOrigin: true
      }
    }
  }
});

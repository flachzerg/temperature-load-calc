import {fileURLToPath, URL} from "node:url";
import {defineConfig} from "vite";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [tailwindcss()],
  resolve: {alias: {
    "@": fileURLToPath(new URL("./src", import.meta.url)),
    "@thermal-core": fileURLToPath(new URL("../packages/thermal-core/src", import.meta.url)),
  }},
  base: "/",
  build: {
    outDir: "../temperature_load/web/dist",
    emptyOutDir: false,
    rollupOptions: {output: {entryFileNames: "assets/workbench.js", assetFileNames: "assets/workbench.[ext]"}},
  },
});

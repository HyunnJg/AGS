import { defineConfig } from "vite";
export default defineConfig({
  build: {
    outDir: "../../dist/web", emptyOutDir: true,
    rollupOptions: { output: { entryFileNames: "app.js", assetFileNames: "app.[ext]" } },
  },
  worker: {rollupOptions:{output:{
    entryFileNames: chunk => chunk.name === "user-plugin.worker" ? "user-plugin-worker.js" : "display-worker.js",
    inlineDynamicImports:true,
  }}},
  esbuild: { jsx: "automatic" },
});

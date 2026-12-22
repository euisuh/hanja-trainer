import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { exportCjk } from "./scripts/export-cjk";

export default defineConfig(({ mode }) => {
  if (mode === "mobile" && !process.env.VITE_API_ORIGIN) {
    throw new Error("Set VITE_API_ORIGIN to the deployed Worker URL for a mobile build.");
  }
  return {
    plugins: [
      react(),
      {
        name: "export-cjk-dataset",
        apply: "build",
        generateBundle() {
          if (process.env.VITE_API_ORIGIN) return;
          this.emitFile({ type: "asset", fileName: "datasets/cjk-v1.json", source: JSON.stringify(exportCjk()) });
          this.emitFile({ type: "asset", fileName: "api/v1/openapi.yaml", source: readFileSync("docs/openapi.yaml") });
          this.emitFile({ type: "asset", fileName: "embed/hanja-card.js", source: readFileSync("scripts/hanja-card.js") });
        },
      },
      {
        name: "offline-shell",
        apply: "build",
        writeBundle(_options, bundle) {
          if (process.env.VITE_API_ORIGIN) return;
          const shell = ["/", ...Object.keys(bundle).filter((name) => /\.(?:js|css)$/u.test(name)).map((name) => `/${name}`)];
          const script = readFileSync("scripts/offline-shell.js", "utf8");
          const assets = JSON.stringify(shell);
          const version = createHash("sha256").update(script).update(assets).update(readFileSync("dist/client/index.html")).digest("hex").slice(0, 16);
          writeFileSync("dist/client/sw.js", script.replace("__VERSION__", version).replace('["__ASSETS__"]', assets));
        },
      },
    ],
    build: {
      outDir: "dist/client",
      emptyOutDir: true,
    },
  };
});

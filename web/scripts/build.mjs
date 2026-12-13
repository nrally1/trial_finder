// Builds the browser script, then bundles it with the pages into one small Worker file.
import { build } from "esbuild";
import { mkdirSync, statSync } from "node:fs";

mkdirSync("dist", { recursive: true });

await build({
  entryPoints: ["public/app.ts"], outfile: "dist/app.js.txt",
  bundle: true, minify: true, format: "iife", target: "es2020", logLevel: "warning",
});

await build({
  entryPoints: ["src/index.ts"], outfile: "dist/worker.js",
  bundle: true, minify: true, charset: "ascii", format: "esm", target: "es2022", platform: "neutral",
  loader: { ".html": "text", ".css": "text", ".txt": "text" }, logLevel: "warning",
});

for (const f of ["dist/app.js.txt", "dist/worker.js"]) console.log(f, statSync(f).size, "bytes");

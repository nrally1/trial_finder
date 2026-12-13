import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Lets tests import the pages as text, the same way esbuild bundles them for the Worker.
export default defineConfig({
  plugins: [{
    name: "text-files",
    enforce: "pre",
    load(id) {
      if (/\.(html|css|txt)$/.test(id)) {
        let text = "";
        try { text = readFileSync(id, "utf8"); } catch { text = "// not built"; }
        return `export default ${JSON.stringify(text)};`;
      }
    },
  }],
  test: { include: ["test/**/*.test.ts"] },
});

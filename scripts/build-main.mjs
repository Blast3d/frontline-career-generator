import { build } from "esbuild";
import fs from "node:fs";

fs.mkdirSync("dist-electron", { recursive: true });

await build({
  entryPoints: ["electron/main.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile: "dist-electron/main.cjs",
  external: ["electron", "sql.js"],
  sourcemap: false,
  logLevel: "info"
});

await build({
  entryPoints: ["electron/preload.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile: "dist-electron/preload.cjs",
  external: ["electron"],
  sourcemap: false,
  logLevel: "info"
});

console.log("Electron main + preload bundled.");

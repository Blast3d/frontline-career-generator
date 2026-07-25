import { spawn } from "node:child_process";
import http from "node:http";

const PORT = 5183;
const URL = `http://localhost:${PORT}`;

function wait(url, tries = 60) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      const req = http.get(url, (res) => { res.resume(); resolve(); });
      req.on("error", () => {
        if (left <= 0) return reject(new Error("Vite dev server did not start."));
        setTimeout(() => attempt(left - 1), 500);
      });
    };
    attempt(tries);
  });
}

const run = (cmd, args, env = {}) =>
  spawn(cmd, args, { stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, ...env } });

console.log("[dev] bundling electron main…");
await new Promise((res, rej) => {
  const p = run("node", ["scripts/build-main.mjs"]);
  p.on("exit", (c) => (c === 0 ? res() : rej(new Error("main build failed"))));
});

console.log("[dev] starting vite…");
const vite = run("npx", ["vite"]);

await wait(URL);
console.log("[dev] starting electron…");
const electron = run("npx", ["electron", "."], { FCG_DEV_SERVER: URL });

const stop = () => { vite.kill(); electron.kill(); process.exit(0); };
electron.on("exit", stop);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

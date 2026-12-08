// SPIKE: do not merge
// G1: build the app bundle, lay it out under a pinned runtime, run --version, doctor and the dashboard from it.
// usage: bun spike/split/g1.bundle.ts <workdir> <pinned-bun-binary> [port]
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { installApp, SPLIT_FLAGS } from "./split.stub.ts";

const [work, bun, port = "5791"] = Bun.argv.slice(2);
if (!work || !bun) throw new Error("usage: g1.bundle.ts <workdir> <bun> [port]");
const dirSize = (d: string): number => readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? dirSize(join(d, e.name)) : statSync(join(d, e.name)).size), 0);

const build = join(work, "build");
const t0 = performance.now();
// SPIKE_PREBUILT: a bundle built elsewhere (the Windows PC has no node_modules to build from).
const built = process.env.SPIKE_PREBUILT ?? build;
if (!process.env.SPIKE_PREBUILT) {
  const r = await (await import("./split.lib.ts")).buildApp(build);
  console.log(`build: ${(performance.now() - t0).toFixed(0)} ms, ${r.files} js/css outputs, JS+CSS ${(r.bytes / 1e6).toFixed(2)} MB`);
}
console.log(`bundle size on disk (with monaco): ${(dirSize(built) / 1e6).toFixed(2)} MB`);

const appDir = join(work, "app");
const exe = join(work, "runtime", process.platform === "win32" ? "bun.exe" : "bun");
mkdirSync(join(work, "runtime"), { recursive: true });
cpSync(bun, exe);
installApp(appDir, "3.18.0", built);

const home = join(work, "home");
mkdirSync(home, { recursive: true });
const env: Record<string, string> = {
  PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, CLAUDE_MANAGER_HOME: join(home, ".claude-manager"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
  ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot ?? "C:\\Windows" } : {}),
};
const cmd = (...a: string[]) => [exe, ...SPLIT_FLAGS, join(appDir, "current.js"), ...a];
const ver = Bun.spawnSync(cmd("--version"), { env, cwd: work });
console.log(`--version -> "${ver.stdout.toString().trim()}" exit ${ver.exitCode}`);
const doc = Bun.spawnSync(cmd("doctor"), { env, cwd: work });
console.log(`doctor -> exit ${doc.exitCode}, ${doc.stdout.toString().split("\n").length} lines, FAIL lines: ${doc.stdout.toString().split("\n").filter((l) => /^\s+FAIL/.test(l)).length}`);

const dash = Bun.spawn(cmd("dashboard", "--port", port), { env, cwd: work, stdout: "pipe", stderr: "pipe" });
try {
  const base = `http://127.0.0.1:${port}`;
  let html = "";
  for (let i = 0; i < 40 && !html; i++) {
    await Bun.sleep(250);
    html = await fetch(`${base}/`).then((x) => x.text()).catch(() => "");
  }
  const css = html.match(/href="\.\.\/([^"]+\.css)"/)?.[1];
  const js = html.match(/src="\.\.\/([^"]+\.js)"/)?.[1];
  const get = async (p: string) => {
    const res = await fetch(base + p);
    return { status: res.status, text: await res.text() };
  };
  const cssBody = css ? await get(`/${css}`) : { status: 0, text: "" };
  console.log(`GET / -> ${html.length} bytes; css ${css} ${cssBody.status} ${cssBody.text.length} B, '@tailwind' occurrences: ${cssBody.text.split("@tailwind").length - 1}, tailwind banner: ${cssBody.text.startsWith("/*! tailwindcss")}`);
  console.log(`GET /${js} -> ${(await get(`/${js}`)).status}`);
  for (const p of ["/assets/xterm.mjs", "/assets/monaco/workspace.monaco.js", "/assets/monaco/editor.worker.js"]) {
    const g = await get(p);
    console.log(`GET ${p} -> ${g.status} ${g.text.length} B`);
  }
  console.log(`monaco dir next to bundle: ${existsSync(join(built, "monaco"))}`);
} finally {
  dash.kill(9);
}

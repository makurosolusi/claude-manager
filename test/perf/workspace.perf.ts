#!/usr/bin/env bun
/**
 * Measures the Workspace page with a chat of 500 messages, in a real browser, on a copy of its own (perf.world.ts). By hand, not in CI:
 * milliseconds depend on the machine. The counts that must not grow are in test/web.workspace.light.test.tsx. Numbers of past runs: README.md.
 *
 *   bun scripts/build.ts --out dist/qa/claude-manager && bun test/perf/workspace.perf.ts --bin dist/qa/claude-manager
 *   [--dir <a folder outside any repository, emptied first>] [--port 47990] [--idle 120]
 */
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { longAnswer, PIECE_CHARS, STREAM_END, STREAM_START, TURNS } from "./perf.text.ts";
import { startWorld } from "./perf.world.ts";

const { values: opt } = parseArgs({ options: { bin: { type: "string" }, dir: { type: "string", default: join(realpathSync(tmpdir()), "cm-perf") }, port: { type: "string", default: "47990" }, idle: { type: "string", default: "120" } } });
if (!opt.bin) throw new Error("--bin <a built claude-manager> is needed: the page is measured as it ships, minified and with React's production build");
const IDLE_S = Number(opt.idle);
const OPENS = 5;
const STREAMS = 3;
const WAIT_MS = 90_000;
const COMPOSER = "textarea#workspace-composer";

/** The browser CLI of the machine this runs on (its own profile and session; never a window of the owner). */
async function browser(...args: string[]): Promise<string> {
  const p = Bun.spawn(["claude-manager", "browser", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = [await new Response(p.stdout).text(), await new Response(p.stderr).text(), await p.exited];
  if (code !== 0) throw new Error(`claude-manager browser ${args[0]} failed (exit ${code}): ${(err || out).slice(0, 400)}`);
  return out;
}
let session = "";
/** Runs `js` (an expression) in the page and returns its value. */
async function page<T>(js: string): Promise<T> {
  const out = await browser("eval", `"@@" + JSON.stringify(${js}) + "@@"`, "--session", session);
  const hit = /@@(.*)@@/s.exec(out)?.[1];
  if (hit === undefined) throw new Error(`the page gave no value for: ${js.slice(0, 120)}\n${out.slice(0, 300)}`);
  return JSON.parse(hit.includes('\\"') ? (JSON.parse(`"${hit}"`) as string) : hit) as T;
}
/** Runs an async function body in the page and waits for what it returns (kept on `window`, so no call stays open). */
async function job<T>(body: string): Promise<T> {
  await page(`(window.__perf = null, (async () => { ${body} })().then((v) => { window.__perf = { v }; }, (e) => { window.__perf = { error: String(e) }; }), 1)`);
  for (const end = Date.now() + WAIT_MS + IDLE_S * 1_000; Date.now() < end; await Bun.sleep(500)) {
    const r = await page<{ v?: T; error?: string } | null>("window.__perf");
    if (r?.error) throw new Error(`in the page: ${r.error}`);
    if (r) return r.v as T;
  }
  throw new Error(`the page did not finish: ${body.slice(0, 120)}`);
}

/** Put before each body. `busy()` measures how long the main thread cannot take an event: a message to itself, again and again; each gap over 1 ms is work. */
const HELPERS = `
  const ROWS = '[data-select-source="chat"] > li';
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const drawn = async () => { await frame(); await frame(); };
  const until = async (ok) => { const t = performance.now(); while (!ok()) { if (performance.now() - t > ${WAIT_MS}) throw new Error("waited too long for " + ok); await frame(); } };
  const busy = () => {
    const c = new MessageChannel(); let last = performance.now(), sum = 0, max = 0, on = true;
    c.port1.onmessage = () => { const now = performance.now(), gap = now - last; last = now; if (gap > 1) { sum += gap; if (gap > max) max = gap; } if (on) c.port2.postMessage(0); };
    c.port2.postMessage(0);
    return () => { on = false; return { sum, max }; };
  };`;

const median = (list: readonly number[]): number => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
const ms = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`;
const kb = (n: number) => `${Math.round(n / 1024)} KB`;

async function measure(url: string, long: string, short: string): Promise<[string, string][]> {
  const rows: [string, string][] = [];
  const goto = (id: string) => `location.hash = "#/workspace?chat=${id}";`;
  const send = async (text: string) => { await browser("fill", COMPOSER, text, "--session", session); await browser("press", "Enter", "--session", session); };
  session = /b-[0-9a-z]+-[0-9]+/.exec(await browser("open", `${url}/#/workspace?chat=${long}`, "--task", "measure the Workspace page"))?.[0] ?? "";
  if (!session) throw new Error("the browser gave no session id");
  await browser("set", "viewport", "1440", "900", "--session", session);
  await job(`${HELPERS} performance.setResourceTimingBufferSize(5000); await until(() => document.querySelectorAll(ROWS).length >= 1); await until(() => document.querySelector("${COMPOSER}")); return 1;`);

  const code = await page<{ name: string; size: number }[]>(`performance.getEntriesByType("resource").filter((r) => /\\.(js|css)(\\?|$)/.test(r.name)).map((r) => ({ name: new URL(r.name).pathname.split(".").pop(), size: r.decodedBodySize }))`);
  const size = (kind: string) => code.filter((c) => c.name === kind).reduce((n, c) => n + c.size, 0);
  rows.push(["Page code, script", `${kb(size("js"))} in ${code.filter((c) => c.name === "js").length} files`], ["Page code, style", kb(size("css"))]);

  await send("perf fill");
  await job(`${HELPERS} await until(() => document.querySelector('[data-select-source="chat"]').textContent.includes("Answer ${TURNS - 1}:")); await new Promise((r) => setTimeout(r, 2000)); return 1;`);
  const opens = await job<{ open: number; max: number; rows: number }[]>(`${HELPERS} const out = []; for (let i = 0; i < ${OPENS}; i++) {
    ${goto(short)} await until(() => document.querySelectorAll(ROWS).length > 0 && document.querySelectorAll(ROWS).length < 10); await new Promise((r) => setTimeout(r, 800));
    const stop = busy(); const t = performance.now(); ${goto(long)} await until(() => document.querySelectorAll(ROWS).length > ${TURNS}); await drawn();
    out.push({ open: performance.now() - t, max: stop().max, rows: document.querySelectorAll(ROWS).length }); await new Promise((r) => setTimeout(r, 500)); } return out;`);
  rows.push([`Open the long chat (${opens[0]!.rows} rows, median of ${OPENS})`, ms(median(opens.map((o) => o.open)))], ["  longest task while it opens", ms(median(opens.map((o) => o.max)))]);

  const keys = await job<number[]>(`${HELPERS} const box = document.querySelector("${COMPOSER}"); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; const out = []; box.focus();
    for (const c of "how does this list keep its order when a row is added") { const t = performance.now(); set.call(box, box.value + c); box.dispatchEvent(new InputEvent("input", { bubbles: true, data: c, inputType: "insertText" })); await null; await null; document.body.getBoundingClientRect(); out.push(performance.now() - t); await drawn(); }
    set.call(box, ""); box.dispatchEvent(new InputEvent("input", { bubbles: true })); return out;`);
  rows.push(["One key in the message box (median)", ms(median(keys))], ["  slowest key", ms(Math.max(...keys))]);

  const pieces = Math.ceil(longAnswer().length / PIECE_CHARS);
  const runs: { sum: number; max: number; wall: number }[] = [];
  for (let i = 0; i < STREAMS; i++) {
    const before = await page<number>(`document.querySelector('[data-select-source="chat"]').textContent.split("${STREAM_END}").length`);
    const run = job<{ sum: number; max: number; wall: number }>(`${HELPERS} const list = () => document.querySelector('[data-select-source="chat"]'); const tail = () => [...list().children].slice(-3).map((li) => li.textContent).join("");
      await until(() => tail().includes("${STREAM_START}") && !tail().includes("${STREAM_END}")); const t = performance.now(); const stop = busy();
      await until(() => tail().includes("${STREAM_END}") || list().textContent.split("${STREAM_END}").length > ${before}); const wall = performance.now() - t; return { ...stop(), wall };`);
    await Bun.sleep(700);
    await send(`perf stream ${i}`);
    runs.push(await run);
    await Bun.sleep(3_000);
  }
  rows.push([`One streamed piece (${pieces} pieces, median of ${STREAMS})`, `${(median(runs.map((r) => r.sum)) / pieces).toFixed(1)} ms of the main thread`], ["  the whole answer", `${ms(median(runs.map((r) => r.wall)))}, busy ${Math.round((median(runs.map((r) => r.sum / r.wall))) * 100)}%`], ["  longest task while it streams", ms(median(runs.map((r) => r.max)))]);

  rows.push(["Memory (JS heap)", await page<string>(`Math.round(performance.memory.usedJSHeapSize / 1048576) + " MB"`)]);
  const idle = await job<[string, number][]>(`await new Promise((r) => setTimeout(r, 5000)); performance.clearResourceTimings(); await new Promise((r) => setTimeout(r, ${IDLE_S * 1_000})); const n = {}; for (const r of performance.getEntriesByType("resource")) { const p = new URL(r.name).pathname.replace(/[0-9a-f-]{36}/, ":id"); n[p] = (n[p] ?? 0) + 1; } return Object.entries(n).sort((a, b) => b[1] - a[1]);`);
  const perMinute = (n: number) => ((n * 60) / IDLE_S).toFixed(1);
  rows.push(["Requests per minute, idle page", perMinute(idle.reduce((n, [, c]) => n + c, 0))], ...idle.map(([p, n]): [string, string] => [`  ${p}`, perMinute(n)]));
  return rows;
}

const world = await startWorld(resolve(opt.bin), resolve(opt.dir), Number(opt.port));
try {
  const rows = await measure(world.url, world.long, world.short);
  console.log(["| What | Number |", "|---|---|", ...rows.map(([a, b]) => `| ${a.trim() === a ? a : `- ${a.trim()}`} | ${b} |`)].join("\n"));
} finally {
  if (session) await browser("close", session).catch((e: unknown) => console.warn(`close ${session} by hand: ${(e as Error).message}`));
  await world.stop();
}

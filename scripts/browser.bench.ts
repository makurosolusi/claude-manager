// Manual benchmark of `claude-manager browser <verb>`: `bun scripts/browser.bench.ts [--real] [--n 20]`.
// Runs the real CLI as a child process per call (so startup is counted) on a local page, in a temp app home with its own
// profile and runtime dir; never touches ~/.claude-manager. Default binary is the test fake; --real copies the pinned
// agent-browser from ~/.claude-manager/browser/bin (read only) and drives a real headless Chrome.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentBrowserPath, shotsDir } from "../src/browser/browser.paths.ts";
import { AGENT_BROWSER_PIN } from "../src/browser/browser.pin.ts";
import { writeFakeAb, type FakeAb } from "../test/browser/fake.ab.helper.ts";
import { start } from "../test/browser/page.server.ts";

const DEFAULT_RUNS = 20;
/** `open` takes seconds on a real Chrome, so it gets fewer runs. */
const OPEN_RUNS = 5;
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const SELECTOR = "input[name=user]";

const args = process.argv.slice(2);
const real = args.includes("--real");
const nArg = args.indexOf("--n");
const runs = nArg >= 0 ? Number(args[nArg + 1]) : DEFAULT_RUNS;
if (!Number.isInteger(runs) || runs < 1) throw new Error(`--n needs a whole number of runs, got ${args[nArg + 1]}`);

const root = mkdtempSync(join(tmpdir(), "cmbench-"));
process.env.CLAUDE_MANAGER_HOME = join(root, "app");
let fake: FakeAb | undefined;
const opened: string[] = [];
const samples = new Map<string, number[]>();

/** The environment of a child CLI: this one's, minus anything that makes it an agent, with the temp home. */
function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_MANAGER_HOST_.*)$/.test(k)) env[k] = v;
  return { ...env, HOME: join(root, "home"), CLAUDE_MANAGER_HOME: join(root, "app"), ...fake?.env };
}

/** Runs one CLI call, records its wall time under `name` (when given) and returns its output; throws on a non-zero exit. */
async function cli(name: string | null, ...argv: string[]): Promise<string> {
  const t0 = performance.now();
  const p = Bun.spawn([process.execPath, CLI, "browser", ...argv], { env: childEnv(), stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const ms = performance.now() - t0;
  if (code !== 0) throw new Error(`browser ${argv.join(" ")} exited ${code}: ${(err || out).trim().slice(0, 300)}`);
  if (name) samples.set(name, [...(samples.get(name) ?? []), ms]);
  return out;
}

async function open(name: string | null, url: string): Promise<string> {
  const id = /opened (b-[a-z0-9-]+)/.exec(await cli(name, "open", url, "--profile", "bench"))?.[1];
  if (!id) throw new Error("open printed no session id");
  opened.push(id);
  return id;
}

/** Nearest-rank percentile of the samples, in ms. */
const pct = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(q * xs.length) - 1)]!;

async function measure(url: string): Promise<void> {
  for (let i = 0; i < Math.min(runs, real ? OPEN_RUNS : runs); i++) {
    const id = await open("open", url);
    await cli("close", "close", id);
    opened.pop();
  }
  const id = await open(null, url);
  await cli(null, "snapshot", "-i", "--session", id); // refs for the page
  for (let i = 0; i < runs; i++) {
    await cli("snapshot", "snapshot", "-i", "--session", id);
    await cli("get title", "get", "title", "--session", id);
    await cli("shot", "shot", "--session", id);
    await cli("click", "click", SELECTOR, "--session", id);
    await cli("fill", "fill", SELECTOR, `user${i}`, "--session", id);
  }
}

function report(): void {
  const rows = ["open", "snapshot", "get title", "shot", "click", "fill", "close"].filter((v) => samples.has(v));
  console.log(`${real ? "real agent-browser" : "fake agent-browser"}, ${runs} runs per verb (open: ${Math.min(runs, real ? OPEN_RUNS : runs)})`);
  console.log(`${"verb".padEnd(12)}${"p50 ms".padStart(9)}${"p95 ms".padStart(9)}${"n".padStart(5)}`);
  for (const v of rows) {
    const xs = samples.get(v)!;
    console.log(`${v.padEnd(12)}${pct(xs, 0.5).toFixed(0).padStart(9)}${pct(xs, 0.95).toFixed(0).padStart(9)}${String(xs.length).padStart(5)}`);
  }
}

const site = await start();
try {
  const target = agentBrowserPath(AGENT_BROWSER_PIN.version);
  mkdirSync(dirname(target), { recursive: true });
  mkdirSync(shotsDir(), { recursive: true }); // `browser shot` does not create it (a real agent-browser fails on a fresh home)
  if (real) {
    const source = join(homedir(), ".claude-manager", "browser", "bin", `agent-browser-${AGENT_BROWSER_PIN.version}`);
    if (!existsSync(source)) throw new Error(`${source} is not installed; run \`claude-manager browser install\` first`);
    copyFileSync(source, target);
  } else {
    fake = writeFakeAb(join(root, "fake"));
    copyFileSync(fake.bin, target);
  }
  await measure(`${site.url}/login`);
  report();
} finally {
  for (const id of opened) await cli(null, "close", id).catch((e: Error) => console.error(`could not close ${id}: ${e.message}`));
  fake?.stopAll();
  await site.stop();
  rmSync(root, { recursive: true, force: true });
}

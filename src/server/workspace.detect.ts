import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cwdsOf } from "../managers/live.claudes.scan.ts";
import { PS_TIMEOUT_MS } from "../machine/process.scan.ts";
import { inside } from "./workspace.path.ts";

// What the Workspace can preview in a project folder (phase 4 T4): dev scripts, a static entry and ports that listen from inside it.

export interface DetectScript { name: string; run: string; hmr: boolean }
export interface DetectPort { port: number; pid: number; name: string }
export interface Detect { scripts: DetectScript[]; staticEntry: string | null; ports: DetectPort[] }

/** Script names worth offering, in the order they are offered. */
const SCRIPT_ORDER = ["dev", "start", "serve", "preview"];
/** Dev servers that push changes to the page themselves; the preview must not also reload for them. */
const HMR_TOOLS = /\b(vite(?! preview)|next(?! start)|nuxt|astro|react-scripts|webpack(?:-dev-server| serve)|parcel|remix|svelte-kit|vinxi)\b/;
const STATIC_ENTRIES = ["index.html", "public/index.html", "dist/index.html", "build/index.html"];
/** Lockfile to the command that runs a script. */
const RUNNERS: [string, string][] = [["bun.lock", "bun run"], ["bun.lockb", "bun run"], ["pnpm-lock.yaml", "pnpm run"], ["yarn.lock", "yarn"]];

export function readScripts(root: string): DetectScript[] {
  let scripts: Record<string, unknown> = {};
  try {
    scripts = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`workspace: package.json in the project is unreadable, no scripts offered: ${(err as Error).message}`);
    return [];
  }
  const runner = RUNNERS.find(([lock]) => existsSync(join(root, lock)))?.[1] ?? "npm run";
  return SCRIPT_ORDER.filter((n) => typeof scripts[n] === "string").map((name) => ({ name, run: `${runner} ${name}`, hmr: HMR_TOOLS.test(scripts[name] as string) }));
}

export const staticEntryOf = (root: string): string | null => STATIC_ENTRIES.find((f) => existsSync(join(root, f))) ?? null;

/** `lsof -Fpcn` output of listening TCP sockets: one row per pid and port (wildcard, v4 and v6 binds collapse). */
export function parseListen(text: string): DetectPort[] {
  const out = new Map<string, DetectPort>();
  let pid = 0;
  let name = "";
  for (const line of text.split("\n")) {
    const tag = line[0];
    const rest = line.slice(1);
    if (tag === "p") pid = Number(rest);
    else if (tag === "c") name = rest;
    else if (tag === "n" && pid) {
      const port = Number(/:(\d+)$/.exec(rest)?.[1]);
      if (port) out.set(`${pid}:${port}`, { port, pid, name });
    }
  }
  return [...out.values()];
}

/** Listening ports whose process runs inside `root`. A machine without lsof (or Windows) answers none. */
export async function listeningPorts(root: string, selfPid = process.pid): Promise<DetectPort[]> {
  if (process.platform === "win32") return [];
  let text = "";
  try {
    const proc = Bun.spawn(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, stdout: "pipe", stderr: "ignore", timeout: PS_TIMEOUT_MS });
    text = await new Response(proc.stdout).text();
    await proc.exited; // lsof exits 1 when it could not read some process; what it printed is still right
  } catch (err) {
    console.warn(`workspace: lsof failed, no listening ports detected: ${(err as Error).message}`);
    return [];
  }
  const rows = parseListen(text).filter((r) => r.pid !== selfPid);
  let cwds: Map<number, string>;
  try {
    cwds = await cwdsOf([...new Set(rows.map((r) => r.pid))]);
  } catch (err) {
    console.warn(`workspace: process folders unreadable, no listening ports detected: ${(err as Error).message}`);
    return [];
  }
  return rows.filter((r) => {
    const cwd = cwds.get(r.pid);
    return cwd !== undefined && inside(root, cwd);
  }).sort((a, b) => a.port - b.port);
}

export async function detect(root: string, ports: (root: string) => Promise<DetectPort[]> = listeningPorts): Promise<Detect> {
  return { scripts: readScripts(root), staticEntry: staticEntryOf(root), ports: await ports(root) };
}

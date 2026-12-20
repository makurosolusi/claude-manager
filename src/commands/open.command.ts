import { launchHidden } from "../machine/launch.win.ts";
import { hidden } from "../machine/process.group.ts";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { runningDashboard } from "../control/control.call.ts";
import { type CliDeps, jsonErrors } from "../control/control.cli.ts";
import { linkFor, linkMap } from "../control/open.links.ts";
import { openDb } from "../db/db.schema.ts";
import { isHeadless } from "../machine/machine.headless.ts";
import { hookCommand } from "../policy/policy.hook.ts";
import { DEFAULT_DASHBOARD_PORT } from "../server/dashboard.api.ts";
import { tunnelHint } from "../server/dashboard.reach.ts";
import { serviceOp, serviceStatus } from "../service/service.manager.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager open <page> [--tab <tab>] [--project <dir>] [--start] [--print] [--json]
       claude-manager open agent <name> [--start] [--print] [--json]
       claude-manager open protection [--show <name=value>] [--start] [--print] [--json]
       claude-manager open --list [--json]

Open the dashboard at a page in your browser, and print its address. Pages: see --list; none = Workspace. Sidebar names work too: team, inbox, schedule, knowledge, activity, usage, devices, hire. A session,
manager, agent or brain page also takes which one (id or its start, name, or project folder).

Options:
  --tab <tab>           A tab of the page, e.g. open claude --tab memory
  --show <name=value>   A view of the page, e.g. open protection --show view=advanced
  --project <dir>       Filter the page to a project
  --print               Only print the address; open nothing, and start nothing unless --start is also given
  --start               Start the dashboard when it is not running (the default, except with --print)
  --list               Every page: what is there, where in the sidebar, which command does the same
  --json                {"ok":true,"url":...,"running":...,"opened":...}

When the dashboard is not running it is started first (one line says so); with --print alone nothing is started.
Exit codes: 0 done, 1 not found or not started, 2 wrong usage.`;

const START_WAIT_MS = 15_000;
const POLL_MS = 200;

/** Seams for tests: the browser, and starting the dashboard. */
export interface OpenDeps extends CliDeps { browse?: (url: string) => boolean | void; start?: () => Promise<void>; running?: typeof runningDashboard }

/** Seams for `browse`: platform, environment, the spawn and where a headless hint goes (stderr, so --json stays clean). */
export interface BrowseIo { platform?: NodeJS.Platform; env?: Record<string, string | undefined>; spawn?: (argv: string[]) => void; out?: (line: string) => void }

/**
 * The OS default browser, detached; the address is an argument, never shell text. On a headless machine nothing is spawned
 * (xdg-open has no display): the ssh tunnel hint is printed instead. Returns whether a browser was launched.
 */
export function browse(url: string, io: BrowseIo = {}): boolean {
  const platform = io.platform ?? process.platform;
  const env = io.env ?? process.env;
  if (isHeadless(platform, env)) {
    for (const line of tunnelHint(Number(new URL(url).port), env)) (io.out ?? console.error)(line);
    return false;
  }
  const argv = platform === "darwin" ? ["open", url] : platform === "win32" ? ["explorer", url] : ["xdg-open", url];
  (io.spawn ?? ((a) => Bun.spawn(a, { stdio: ["ignore", "ignore", "ignore"], ...hidden() }).unref()))(argv);
  return true;
}

/** The installed service when there is one, else a dashboard in its own session (Windows: launchHidden); returns once it has registered. */
async function startDashboard(running: typeof runningDashboard): Promise<void> {
  const port = (await loadConfig()).dashboardPort ?? DEFAULT_DASHBOARD_PORT;
  if ((await serviceStatus()).installed) await serviceOp("start", port);
  else {
    const { command, args } = hookCommand(process.execPath, false, ["dashboard"]);
    if (process.platform === "win32") await launchHidden([command, ...args], { cwd: process.cwd(), env: process.env, log: null });
    else Bun.spawn([command, ...args], { stdio: ["ignore", "ignore", "ignore"], detached: true }).unref();
  }
  for (const until = Date.now() + START_WAIT_MS; !running(); ) {
    if (Date.now() > until) throw new CliError("the dashboard did not start in time; run: claude-manager dashboard");
    await Bun.sleep(POLL_MS);
  }
}

/** Runs `claude-manager open ...`; returns the exit code. */
export async function runOpen(args: string[], deps: OpenDeps = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => void console.log(t));
  const running = deps.running ?? runningDashboard;
  return jsonErrors(args.includes("--json"), out, async () => {
    const bool = { type: "boolean", default: false } as const;
    const str = { type: "string" } as const;
    let parsed;
    try {
      parsed = parseArgs({ args, allowPositionals: true, options: { tab: str, show: str, project: str, print: bool, start: bool, list: bool, json: bool } });
    } catch (err) {
      throw new CliError(`open: ${(err as Error).message}\n\n${USAGE}`, 2);
    }
    const { values: v, positionals: [page, id, ...extra] } = parsed;
    if (extra.length || (v.list && page)) throw new CliError(`open: too many arguments\n\n${USAGE}`, 2);
    if (v.list) {
      const pages = await linkMap();
      if (v.json) out(JSON.stringify({ ok: true, pages }));
      else for (const p of pages) out(`${`${p.page}${p.needs ? ` <${p.needs}>` : ""}`.padEnd(28)} ${p.what}. Sidebar: ${p.sidebar}. Same: ${p.command}${p.tabs ? `. Tabs: ${p.tabs.join(", ")}` : ""}${p.params ? `. --show ${p.params.join(" | ")}` : ""}`);
      return 0;
    }
    const db = openDb();
    let hash: string;
    try {
      hash = await linkFor(db, { page, id, tab: v.tab, project: v.project, param: v.show });
    } finally {
      db.close();
    }
    let entry = running();
    let started = false;
    if (!entry && (!v.print || v.start)) { // --print alone never starts anything; --print --start still does (the native app relies on it)
      await (deps.start ?? (() => startDashboard(running)))();
      entry = running();
      started = true;
    }
    const url = `http://127.0.0.1:${entry?.port ?? (await loadConfig()).dashboardPort ?? DEFAULT_DASHBOARD_PORT}/${hash}`;
    const opened = !v.print && entry !== null && (deps.browse ?? browse)(url) !== false;
    if (v.json) out(JSON.stringify({ ok: true, url, running: entry !== null, opened }));
    else {
      if (started) out("The dashboard was not running; started it.");
      out(url);
      if (!entry) out("The dashboard is not running. Start it with: claude-manager dashboard");
    }
    return 0;
  });
}

export const openCommand: Command = { name: "open", summary: "Open the dashboard at a page, or list every page", usage: USAGE, run: (args) => runOpen(args) };

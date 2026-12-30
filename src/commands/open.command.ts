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
import { type AppWay, appWay, launch } from "./open.app.ts";

const USAGE = `Usage: claude-manager open <page> [--tab <tab>] [--project <dir>] [--start] [--print] [--json]
       claude-manager open agent <name> [--start] [--print] [--json]
       claude-manager open protection [--show <name=value>] [--start] [--print] [--json]
       claude-manager open --app [--json]
       claude-manager open --list [--json]

Open the dashboard at a page in your browser, and print its address. Pages: see --list; none = Workspace. Sidebar names work too: team, inbox, schedule, knowledge, activity, usage, devices, hire. A session,
manager, agent or brain page also takes which one (id or its start, name, or project folder).

Options:
  --tab <tab>           A tab of the page, e.g. open claude --tab memory
  --show <name=value>   A view of the page, e.g. open protection --show view=advanced
  --project <dir>       Filter the page to a project
  --print               Only print the address; open nothing, and start nothing unless --start is also given
  --start               Start the dashboard when it is not running (the default, except with --print)
  --app                 The whole dashboard as an app: the installed one, else a window without browser bars (Chrome, Edge or Brave), else
                        your browser. Always at the same address; takes no page
  --list               Every page: what is there, where in the sidebar, which command does the same
  --json                {"ok":true,"url":...,"running":...,"opened":...}

When the dashboard is not running it is started first (one line says so); with --print alone nothing is started.
Exit codes: 0 done, 1 not found or not started, 2 wrong usage.`;

const START_WAIT_MS = 15_000;
const POLL_MS = 200;
/** One question to the page; a busy dashboard gets asked again. */
const ASK_MS = 2_000;

/** Seams for tests: the browser, starting the dashboard, and for --app whether its page answers, how to show it and the spawn. */
export interface OpenDeps extends CliDeps {
  browse?: (url: string) => boolean | void; start?: () => Promise<void>; running?: typeof runningDashboard;
  answers?: (url: string) => Promise<boolean>; way?: (url: string) => Promise<AppWay>; launch?: (argv: string[]) => void; isHeadless?: () => boolean;
}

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

/**
 * The installed service when there is one (`alone` skips it), else a dashboard in its own session (Windows: launchHidden);
 * returns once it has registered.
 */
export async function startDashboard(running: typeof runningDashboard, opts: { alone?: boolean } = {}): Promise<void> {
  const port = (await loadConfig()).dashboardPort ?? DEFAULT_DASHBOARD_PORT;
  if (!opts.alone && (await serviceStatus()).installed) await serviceOp("start", port);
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

/** Waits until the page at `url` answers (a dashboard registers a moment before it serves); false when it does not in time. */
async function pageAnswers(url: string): Promise<boolean> {
  for (const until = Date.now() + START_WAIT_MS; Date.now() < until; await Bun.sleep(POLL_MS)) {
    // Refused or timed out is the answer "not yet", not an error.
    if (await fetch(url, { signal: AbortSignal.timeout(ASK_MS) }).then((r) => r.ok, () => false)) return true;
  }
  return false;
}

const OPENED = { installed: "Opened the installed app.", window: "Opened in its own window." } as const;

/** `open --app`: always the saved port, so an installed app and this command mean the same address; another copy on another port does not count. */
async function openApp(json: boolean, out: (t: string) => void, deps: OpenDeps): Promise<number> {
  const port = (await loadConfig()).dashboardPort ?? DEFAULT_DASHBOARD_PORT;
  const url = `http://127.0.0.1:${port}/`;
  const running = () => { const d = (deps.running ?? runningDashboard)(); return d?.port === port ? d : null; };
  const started = !running();
  if (started) await (deps.start ?? (() => startDashboard(running)))();
  if (!(await (deps.answers ?? pageAnswers)(url))) throw new CliError(`the dashboard at ${url} does not answer; see: claude-manager service status`, 1, "conflict");
  const say = (r: { way: AppWay["way"]; opened: boolean; text: string }) => {
    if (json) return out(JSON.stringify({ ok: true, url, running: true, opened: r.opened, way: r.way }));
    if (started) out("The dashboard was not running; started it.");
    out(r.text);
  };
  const plain = deps.browse ?? browse;
  if ((deps.isHeadless ?? (() => isHeadless(process.platform, process.env)))()) { say({ way: "browser", opened: plain(url) !== false, text: url }); return 0; }
  const way = await (deps.way ?? appWay)(url);
  if (way.way === "browser") say({ way: way.way, opened: plain(url) !== false, text: way.why });
  else {
    (deps.launch ?? launch)(way.argv);
    say({ way: way.way, opened: true, text: OPENED[way.way] });
  }
  return 0;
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
      parsed = parseArgs({ args, allowPositionals: true, options: { tab: str, show: str, project: str, print: bool, start: bool, list: bool, app: bool, json: bool } });
    } catch (err) {
      throw new CliError(`open: ${(err as Error).message}\n\n${USAGE}`, 2);
    }
    const { values: v, positionals: [page, id, ...extra] } = parsed;
    if (extra.length || (v.list && page)) throw new CliError(`open: too many arguments\n\n${USAGE}`, 2);
    if (v.app) {
      if (page || v.list || v.print || v.tab || v.show || v.project) throw new CliError(`open: --app opens the whole dashboard and takes no page or view\n\n${USAGE}`, 2);
      return openApp(v.json, out, deps);
    }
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

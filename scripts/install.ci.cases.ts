// The six cases of install.ci.ts (docs/plans/install-one-command-t2415.md, "The real-system trial"). Each brings the machine into
// its own "before" and makes sure of it, so that nothing a case before left behind can make it pass.
import { claudeKnownDirs, claudeNames } from "../src/claude/claude.bin.ts";
import { DEFAULT_DASHBOARD_PORT } from "../src/server/dashboard.api.ts";
import { DEFAULT_REPO, filePath, type ReleaseServer } from "./ci.release.serve.ts";
import { type Dashboard, type Env, type Machine, placesOf, type Ran } from "./install.ci.machine.ts";

const TOOL_MS = 60_000, VERSION_MS = 30_000, QUIET_MS = 30_000, LOOK_MS = 500, TRIES = 3, TRY_PAUSE_MS = 5_000;
/** A dashboard that was started may take UP_MS to answer; run again when all is well, the command may take AGAIN_MS. */
export const UP_MS = 60_000, AGAIN_MS = 15_000;
/** The version, the address and the service; on Windows two lines about PATH may follow. */
const LAST_LINES = 8;
/** A setting and a folder of the owner that an update must keep. The number is above every default. */
const SETTING = "hostMaxManagers", SETTING_VALUE = 13, CHAT_FOLDER = "install-ci-chat";
/** What the README's line for Windows is run in: Windows PowerShell 5.1, never `pwsh`. */
const PS51 = "powershell.exe";
/** How curl and PowerShell say that a server refused; else curl's own reason, such as a name it could not resolve. */
const HTTP_STATUS = /returned an? error: \(?(\d{3})|returned error: (\d{3})/, CURL_REASON = /curl: \(\d+\) .*/;
const GITHUB = "https://github.com";

export interface Trial {
  mac: Machine;
  server: ReleaseServer;
  /** The new release: its version, the name of its file, and the built program itself, which works also while nothing is installed. */
  version: string; asset: string; program: string;
  /** The environment of a person's own terminal. */
  env: Env;
  until: number;
  /** All that was run in this case and what it said. */
  notes: string[];
  /** The command this case is about, once it has run. */
  ran?: Ran;
}
/** `limitMs`: for a case that needs another limit than the usual one. */
export interface Case<T extends Trial = Trial> { n: number; name: string; expected: string; limitMs?: number; work(t: T): Promise<void> }
export type Fact = [ok: boolean, wrong: string];

const left = (t: Trial, most = Infinity) => {
  const ms = Math.min(most, t.until - t.mac.now());
  if (ms <= 0) throw new Error("the time of this case is used up");
  return ms;
};

export async function run(t: Trial, cmd: string[], most?: number, env = t.env): Promise<Ran> {
  const ran = await t.mac.run(cmd, { limitMs: left(t, most), env, cwd: t.mac.home });
  t.notes.push(`$ ${cmd.join(" ")}\n${ran.out.trimEnd()}\n(${ran.late ? "stopped at its limit" : `exit ${ran.code}`}, ${(ran.ms / 1000).toFixed(1)} s)`);
  return ran;
}
const ended = (r: Ran) => (r.late ? "did not end in time" : `ended with ${r.code}`);
const lastWords = (r: Ran) => r.out.trim().split("\n").at(-1) || "it said nothing";
export async function must(t: Trial, cmd: string[], most = TOOL_MS): Promise<Ran> {
  const r = await run(t, cmd, most);
  if (r.code !== 0 || r.late) throw new Error(`${cmd.join(" ")} ${ended(r)}: ${lastWords(r)}`);
  return r;
}

/** Every wrong thing at once: one push takes a quarter of an hour. */
export function expectAll(...facts: Fact[]): void {
  const wrong = facts.filter(([ok]) => !ok).map(([, text]) => text);
  if (wrong.length) throw new Error(wrong.join("; "));
}

export async function waitFor(t: Trial, what: string, most: number, ok: () => Promise<boolean>): Promise<void> {
  for (const until = t.mac.now() + left(t, most); !(await ok()); await t.mac.sleep(LOOK_MS)) if (t.mac.now() >= until) throw new Error(`${what}: not after ${most / 1000} s`);
}

const line = (t: Trial, base: string) => {
  const at = `${base}/${DEFAULT_REPO}/releases/latest/download`;
  return t.mac.platform === "win32" ? [PS51, "-NoProfile", "-Command", `irm ${at}/install.ps1 | iex`] : ["sh", "-c", `curl -fsSL ${at}/install.sh | sh`];
};

/** The owner's own line, with our server as host. `downloads`: how often the server was asked for the program meanwhile. */
async function command(t: Trial): Promise<Ran & { downloads: number }> {
  const path = filePath(`v${t.version}`, t.asset), before = t.server.count(path, "GET");
  const ran = await run(t, line(t, t.server.base), undefined, { ...t.env, CLAUDE_MANAGER_RELEASE_DOWNLOAD: t.server.base });
  const downloads = t.server.count(path, "GET") - before;
  t.notes.push(`The program was downloaded ${downloads} times.`);
  return { ...ran, downloads };
}

const theCommand = async (t: Trial) => (t.ran = await command(t)); // the one a case is about

export async function served(t: Trial): Promise<string | null> {
  const r = await t.mac.api("GET", "/api/session");
  return r ? String((r.body as { version?: unknown }).version) : null;
}
interface Service { installed: boolean; running: boolean; pid?: number }
export async function service(t: Trial): Promise<Service> {
  const { out } = await must(t, [t.program, "service", "status", "--json"]);
  const json = out.split("\n").find((l) => l.startsWith("{"));
  if (!json) throw new Error(`service status --json gave no JSON: ${out.trim()}`);
  return JSON.parse(json) as Service;
}
/** A pid alone is no identity: Windows gives a freed one to the next program. */
export const idOf = (d: Dashboard | undefined) => (d ? `${d.pid}@${d.startedAt}` : "none");
/** The dashboard on the port; of several entries the newest, since an older one can only be a pid that was given away. */
export async function serving(t: Trial): Promise<Dashboard | undefined> {
  return (await t.mac.dashboards()).filter((d) => d.port === DEFAULT_DASHBOARD_PORT).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
}
export const live = (t: Trial) => placesOf(t.mac).live;
/** What the installed program says it is; null when it does not run. */
export async function installedVersion(t: Trial): Promise<string | null> {
  const r = await run(t, [live(t), "-v"], VERSION_MS);
  return r.code === 0 ? r.out.trim() : null;
}

/** The service runs, and the dashboard that answers and the installed program are `version`. */
export async function runs(t: Trial, version: string): Promise<Fact[]> {
  const [now, state, program] = [await served(t), await service(t), await installedVersion(t)];
  return [
    [state.installed && state.running, `the service is ${state.installed ? "installed but not running" : "not installed"}`],
    [now === version, now === null ? `no dashboard answers on port ${DEFAULT_DASHBOARD_PORT}` : `the dashboard that answers is ${now}, not ${version}`],
    [program === version, `the installed program answers ${program ?? "nothing"} to -v, not ${version}`],
  ];
}

/** What must be true after the command, in every case. */
async function healthy(t: Trial, ran: Ran): Promise<Fact[]> {
  const end = ran.out.trim().split("\n").slice(-LAST_LINES).join("\n"), url = `http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}`;
  return [
    [ran.code === 0 && !ran.late, `the command ${ended(ran)}`],
    [end.includes(`claude-manager ${t.version} is ready`), `its last lines do not say that ${t.version} is ready`],
    [end.includes(`Dashboard: ${url}`), `its last lines do not name ${url}`], ...(await runs(t, t.version)),
  ];
}

/** All in order with the new version. When a case before left it otherwise the command puts it right, and that is told. */
async function inOrder(t: Trial): Promise<void> {
  const wrong = async () => (await runs(t, t.version)).filter(([ok]) => !ok).map(([, text]) => text).join("; ");
  if (!(await wrong())) return;
  t.notes.push("Before this case not all was in order, so the command is run once to get there.");
  await command(t);
  const still = await wrong();
  if (still) throw new Error(`before: a working ${t.version} could not be reached (${still})`);
}

export const quiet = (t: Trial, what: string) => waitFor(t, `before: ${what}, but a dashboard still answers`, QUIET_MS, async () => (await served(t)) === null);

/** Every `claude` that claude-manager would find: on PATH and where installers put it. */
async function claudes(t: Trial): Promise<string[]> {
  const { mac, env } = t, windows = mac.platform === "win32";
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
  const dirs = [...new Set([...path.split(windows ? ";" : ":").filter(Boolean), ...claudeKnownDirs(env as NodeJS.ProcessEnv, mac.home, mac.platform)])];
  const files = dirs.flatMap((d) => claudeNames(mac.platform, env as NodeJS.ProcessEnv).map((n) => `${d}${windows ? "\\" : "/"}${n}`));
  const there = await Promise.all(files.map((f) => mac.exists(f)));
  return files.filter((_, i) => there[i]);
}

async function hideClaude(t: Trial): Promise<void> {
  for (const path of await claudes(t)) {
    t.mac.say(`This image already has Claude Code at ${path}; it is put aside for this case.`);
    t.notes.push(`This image already had ${path}; it was put aside.`);
    if (t.mac.platform === "win32") await t.mac.rename(path, `${path}.aside`);
    else await must(t, ["sudo", "-n", "mv", path, `${path}.aside`]);
  }
  const still = await claudes(t);
  if (still.length) throw new Error(`before: Claude Code is still there: ${still.join(", ")}`);
}

/** Why the command left no Claude Code. A refused download has its own name: it is claude.ai's answer to this machine, not our fault. */
export function noClaude(out: string): string {
  const own = out.slice(out.lastIndexOf("Claude Code is not here yet") + 1); // what our own download said before is not about this
  const http = HTTP_STATUS.exec(own), status = http ? `HTTP ${http[1] ?? http[2]}` : CURL_REASON.exec(own)?.[0];
  return status ? `Claude Code could not be downloaded: ${status}` : `Claude Code was not installed: ${/Claude Code could not be installed.*/.exec(own)?.[0] ?? "the command does not say why"}`;
}

export async function fresh(t: Trial): Promise<void> {
  const { app, link } = placesOf(t.mac);
  for (const path of [app, link]) if (path && (await t.mac.exists(path))) throw new Error(`before: this machine is not a fresh one, ${path} is there`);
  if ((await served(t)) !== null) throw new Error("before: a dashboard already answers");
}

async function firstTime(t: Trial): Promise<void> {
  await fresh(t);
  await hideClaude(t);
  const ran = await theCommand(t);
  const [claude] = await claudes(t);
  const says = claude ? await run(t, [claude, "--version"], VERSION_MS) : null;
  expectAll([says?.code === 0 && /\d+\.\d+/.test(says.out), says ? `${claude} --version ${ended(says)}` : noClaude(ran.out)],
    ...(await healthy(t, ran)), [ran.downloads > 0, "the program was not downloaded from our server"]);
}

async function again(t: Trial): Promise<void> {
  await inOrder(t);
  const before = idOf(await serving(t));
  if (before === "none") throw new Error("before: the dashboard that answers is not in the list of dashboards");
  const ran = await theCommand(t);
  const after = idOf(await serving(t));
  expectAll(...(await healthy(t, ran)), [ran.downloads === 0, "the program was downloaded again"], [after === before, `the dashboard was ${before} and is now ${after}`],
    [ran.ms <= AGAIN_MS, `it took ${(ran.ms / 1000).toFixed(1)} s, more than ${AGAIN_MS / 1000} s`]);
}

async function stopped(t: Trial): Promise<void> {
  await inOrder(t);
  await must(t, [live(t), "service", "stop"]);
  await quiet(t, "the service was stopped");
  if ((await service(t)).running) throw new Error("before: the service still runs after `service stop`");
  const ran = await theCommand(t);
  expectAll(...(await healthy(t, ran)), [ran.downloads === 0, "the program was downloaded again"]);
}

/** Nothing of ours is left. The new program does it: Windows cannot delete the one that runs. */
export async function removeAll(t: Trial): Promise<void> {
  const { app, link, live: program } = placesOf(t.mac);
  // Each may have nothing to do or fail; what counts is what is there afterwards.
  for (const args of [["service", "uninstall"], ["host", "stop"], ["uninstall", "--purge-data"]]) await run(t, [t.program, ...args], TOOL_MS);
  const stray = (await served(t)) === null ? undefined : await serving(t);
  if (stray) await run(t, t.mac.platform === "win32" ? ["taskkill.exe", "/PID", String(stray.pid), "/F"] : ["kill", String(stray.pid)], TOOL_MS);
  await quiet(t, "everything was removed");
  if (await t.mac.exists(app)) t.notes.push(`uninstall --purge-data left ${app}; it is removed now.`);
  for (const path of [app, link]) if (path) await t.mac.remove(path);
  const state = await service(t);
  if (state.installed || state.running || (await t.mac.exists(program))) throw new Error("before: not everything could be removed");
}

/** The newest real release, by its own script from GitHub, with its service running. Returns its version. */
async function installOld(t: Trial): Promise<string> {
  for (let n = 1; ; n++) {
    const ran = await run(t, line(t, GITHUB));
    if (ran.code === 0 && !ran.late && (await t.mac.exists(live(t)))) break;
    if (n === TRIES) throw new Error(`before: the old release could not be installed, ${n} times: ${lastWords(ran)}`);
    await t.mac.sleep(TRY_PAUSE_MS);
  }
  if (!(await service(t)).running) await must(t, [live(t), "service", "install"]); // its script for Windows does not do it
  const old = await installedVersion(t);
  if (!old || Bun.semver.order(old, t.version) >= 0) throw new Error(`before: the old release is ${old ?? "not running"}, which is not older than ${t.version}`);
  await waitFor(t, `before: the dashboard of ${old} does not answer`, UP_MS, async () => (await served(t)) === old);
  return old;
}

async function kept(t: Trial, mark: string): Promise<Fact[]> {
  const { code, out } = await run(t, [live(t), "config", "get", SETTING, "--json"], TOOL_MS);
  const { roots = [] } = ((await t.mac.api("GET", "/api/workspace/roots"))?.body ?? {}) as { roots?: { openedAt?: string }[] };
  return [[code === 0 && (JSON.parse(out) as { setting: { value: unknown } }).setting.value === SETTING_VALUE, `the setting ${SETTING} is lost`], [roots.some((r) => r.openedAt === mark), "the chat folder is lost"]];
}

/** Sets the setting and opens the chat folder in the running dashboard of `old`. What comes back tells whether both are still there. */
export async function keepsake(t: Trial, old: string): Promise<() => Promise<Fact[]>> {
  await must(t, [live(t), "config", "set", SETTING, String(SETTING_VALUE)]);
  const folder = placesOf(t.mac).at(CHAT_FOLDER);
  await t.mac.mkdir(folder);
  const opened = await t.mac.api("POST", "/api/workspace/open", { path: folder });
  const mark = (opened?.body as { openedAt?: string } | undefined)?.openedAt;
  if (opened?.status !== 200 || !mark) throw new Error(`before: the chat folder could not be opened in ${old}: ${opened ? `${opened.status} ${JSON.stringify(opened.body)}` : "no answer"}`);
  if ((await kept(t, mark)).some(([ok]) => !ok)) throw new Error(`before: ${old} did not keep the setting and the chat folder`);
  return () => kept(t, mark);
}

async function update(t: Trial): Promise<void> {
  await removeAll(t);
  const old = await installOld(t);
  const still = await keepsake(t, old);
  const ran = await theCommand(t);
  expectAll(...(await healthy(t, ran)), [ran.out.includes(`Updating ${old} -> ${t.version}`), `it does not say "Updating ${old} -> ${t.version}"`], [ran.downloads > 0, "the program was not downloaded"], ...(await still()));
}

async function byHand(t: Trial): Promise<void> {
  await inOrder(t);
  await must(t, [live(t), "service", "uninstall"]);
  await quiet(t, "the service was uninstalled");
  await t.mac.remove(placesOf(t.mac).registry); // no dashboard runs now: an entry left over could only be a pid that was given away
  const hand = await t.mac.start([live(t), "dashboard"], { env: t.env, cwd: t.mac.home });
  try {
    await waitFor(t, "before: the dashboard started by hand does not answer", UP_MS, async () => (await served(t)) === t.version && !!(await serving(t)));
    const before = idOf(await serving(t));
    if (hand.ended() || (await service(t)).installed) throw new Error("before: the dashboard that answers is not the one started by hand");
    const ran = await theCommand(t);
    const [facts, state] = [await healthy(t, ran), await service(t)];
    const rest = (await t.mac.dashboards()).filter((d) => !hand.ended() || idOf(d) !== before);
    expectAll(...facts, [ran.downloads === 0, "the program was downloaded again"], [hand.ended(), "the dashboard started by hand still runs"],
      [rest.length === 1, `there are ${rest.length} dashboards: ${rest.map(idOf).join(", ") || "none"}`],
      [state.pid === undefined || rest.some((d) => d.pid === state.pid), `the dashboard is not the service's (pid ${state.pid})`]);
  } finally {
    t.notes.push(`The dashboard started by hand said:\n${(await hand.out()).trimEnd()}`);
  }
}

async function damaged(t: Trial): Promise<void> {
  await inOrder(t);
  // Windows refuses to write a program that runs, and the host runs the same one.
  if (t.mac.platform === "win32") {
    await must(t, [live(t), "service", "stop"]);
    await run(t, [live(t), "host", "stop"], TOOL_MS);
    await quiet(t, "the service was stopped");
  }
  await t.mac.halve(live(t));
  if ((await installedVersion(t)) !== null) throw new Error("before: the program still runs with half of its file");
  const ran = await theCommand(t);
  expectAll(...(await healthy(t, ran)), [ran.downloads > 0, "the program was not downloaded again"]);
}

export const CASES: readonly Case[] = [
  { n: 1, name: "nothing installed, no Claude Code", expected: "installed, the service runs, the dashboard answers, Claude Code is there", work: firstTime },
  { n: 2, name: "all is well already", expected: `nothing downloaded, the same dashboard process, at most ${AGAIN_MS / 1000} s`, work: again },
  { n: 3, name: "the service is stopped", expected: "nothing downloaded, the service runs, the dashboard answers", work: stopped },
  { n: 4, name: "the newest real release is installed", expected: "updated, the service runs the new version, setting and chat folder kept", work: update },
  { n: 5, name: "a dashboard started by hand, no service", expected: "one dashboard, the service's; the one started by hand is gone", work: byHand },
  { n: 6, name: "the program's file is cut in half", expected: "downloaded again, the dashboard answers", work: damaged },
];

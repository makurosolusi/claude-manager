// Hands-free on GitHub's own macOS machines (.github/workflows/desktop.yml), so no Mac of ours must be unlocked for it.
//   bun scripts/desktop.ci.ts plan         what the last commit asks for ("Desktop-Jobs: panels web install"): `jobs` for the matrix, `install`, `update`
//   bun scripts/desktop.ci.ts run <job>    makes the machine ready, runs one job, leaves its evidence in $RUNNER_TEMP/desktop-ci
// `run` writes permissions straight into macOS's own list. That is right only on a machine that is thrown away afterwards, so it
// refuses everywhere else. Exit: that of the sweep; 1 when a step failed or nothing was measured.
import { chmodSync } from "node:fs";
import { join } from "node:path";
import type { Api } from "../src/control/control.types.ts";
import { jobOf, planned, report, unmeasured, type VoiceRow } from "./desktop.ci.report.ts";
import { claudeShim, voice } from "./desktop.ci.voice.ts";
import type { Result } from "./desktop.sweep.judge.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

const ROOT = join(import.meta.dir, "..");
const COULD_NOT_RUN = 75;
const RETRIES = 3;
/** The sweep wants 60 s without input; a try right after the last one would be refused for that alone. */
const RETRY_PAUSE_MS = 65_000;
/** All the work of one job. The workflow's own limit is longer, so that a job that hangs still leaves its evidence. */
const JOB_MS = 140 * 60_000;
const TOOL_MS = 120_000, KILL_AFTER_MS = 30_000;
const DASHBOARD_MS = 60_000, GRANTS_MS = 60_000, LOOK_MS = 2_000;
/** Turning on signs the helper in a job of its own. */
const ENABLE_MS = 180_000, STATUS_MS = 15_000;
const LOG_TAIL = 100, ERROR_LINES = 5;
const EXECUTABLE = 0o755;

const TCC_DB = "/Library/Application Support/com.apple.TCC/TCC.db";
/** What starts every step of a job on GitHub's image; macOS asks its permission, not ours, for a program a test starts. */
const RUNNER_AGENT = "/opt/hca/hosted-compute-agent";
/** Reading and pressing, pictures, and sending events. */
const HELPER_SERVICES = ["kTCCServiceAccessibility", "kTCCServiceScreenCapture", "kTCCServicePostEvent"];
const BY_BUNDLE = 0, BY_PATH = 1;
/** Until then macOS does not ask again whether a program may take pictures without its picker. */
const FAR = "3024-01-01 00:00:00 +0000";
/** The dashboard's token: 32 bytes in hex (src/server/write.guard.ts). */
const TOKEN = /\b[0-9a-f]{64}\b/gi;

export interface Ran { code: number | null; out: string; err: string }
/** All that is not ours to decide. */
export interface Machine {
  env: Record<string, string | undefined>;
  uid: number;
  /** late: killed at its limit. live: its words are shown while it runs. */
  run(cmd: string[], o: { limitMs: number; live?: boolean }): Promise<Ran & { late?: boolean }>;
  /** The running dashboard. It throws while there is none, or past `limitMs`. The token stays inside. */
  api(...call: [...Parameters<Api>, limitMs?: number]): ReturnType<Api>;
  read(path: string): Promise<string | null>;
  write(path: string, text: string, mode?: number): Promise<void>;
  append(path: string, text: string): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  say(text: string): void;
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const scrub = (s: string) => s.replace(TOKEN, "[token]");
const tail = (s: string, lines: number) => s.trim().split("\n").slice(-lines).join("\n");
/** One annotation of GitHub's, however many lines it has. */
export const asData = (s: string) => s.replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A");

/** Why this machine must not be touched; null on one of GitHub's own. */
async function refusal(mac: Machine): Promise<string | null> {
  if (mac.env.GITHUB_ACTIONS !== "true" || mac.env.RUNNER_ENVIRONMENT !== "github-hosted") return "This runs only on a machine of GitHub's own: it changes the permissions of the Mac it runs on.";
  const { out } = await mac.run(["csrutil", "status"], { limitMs: TOOL_MS });
  return /status: disabled/i.test(out) ? null : `This runs only where System Integrity Protection is off; csrutil says: ${out.trim() || "nothing"}`;
}

async function must(mac: Machine, cmd: string[], limitMs = TOOL_MS): Promise<string> {
  const { code, out, err, late } = await mac.run(cmd, { limitMs });
  if (code === 0 && !late) return `${out}${err}`;
  throw new Error(`${cmd.join(" ")} ${late ? `did not end in ${limitMs / 1000} s` : `ended with ${code}`}: ${tail(`${out}\n${err}`, ERROR_LINES) || "it said nothing"}`);
}

/** The log names each step; what goes wrong in it carries the name. */
async function step<T>(mac: Machine, name: string, work: () => Promise<T>): Promise<T> {
  mac.say(`\n== ${name}`);
  try {
    return await work();
  } catch (e) {
    throw new Error(`${name}: ${errorText(e)}`, { cause: e });
  }
}

/** The only place that writes a permission. It looks at the machine once more itself, whoever calls it. */
async function grant(mac: Machine, services: string[], client: string, type: number, kept = false): Promise<void> {
  const no = await refusal(mac);
  if (no) throw new Error(no);
  const rows = services.map((s) => `('${s}','${client}',${type},2,4,1,'UNUSED',0,CAST(strftime('%s','now') AS INTEGER))`).join(",");
  await must(mac, ["sudo", "-n", "sqlite3", TCC_DB, `INSERT OR ${kept ? "IGNORE" : "REPLACE"} INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier, flags, last_modified) VALUES ${rows};`]);
  await must(mac, ["sudo", "-n", "killall", "tccd"]);
}

async function grantRows(mac: Machine): Promise<string> {
  const { DESKTOP_BUNDLE_ID } = await import("../src/desktop/desktop.install.ts");
  return must(mac, ["sudo", "-n", "sqlite3", "-header", TCC_DB, `SELECT service, client, client_type, auth_value, auth_reason, hex(csreq) AS csreq FROM access WHERE client IN ('${DESKTOP_BUNDLE_ID}','${RUNNER_AGENT}');`]);
}

interface Status { state?: string; grants?: { ax: boolean; screen: boolean } }
async function status(mac: Machine): Promise<Status> {
  const { status: code, body } = await mac.api("GET", "/api/desktop");
  if (code !== 200) throw new Error(`GET /api/desktop answered ${code}: ${JSON.stringify(body)}`);
  return body as Status;
}

/** claude-manager only needs a Claude Code that answers --version (scripts/ci.linux.smoke.sh does the same). */
const VERSION_ONLY = '#!/bin/sh\necho "2.1.0 (Claude Code)"\n';

/** From a fresh machine to an engine that may read, take pictures and press. `claude`: the text of the program that stands for Claude Code. */
async function ready(mac: Machine, claude: string): Promise<void> {
  const [{ DESKTOP_BUNDLE_ID, DESKTOP_LABEL, desktopAppPath }, { liveBinPath }, { serviceLogPath }] = await Promise.all([
    import("../src/desktop/desktop.install.ts"), import("../src/install/live.binary.ts"), import("../src/service/service.units.ts")]);
  const home = mac.env.HOME!;

  await step(mac, "install", async () => {
    await mac.write(join(home, ".local", "bin", "claude"), claude, EXECUTABLE);
    const said = await must(mac, [join(ROOT, "dist", "claude-manager"), "install"]);
    mac.say(said.trim());
    // The helper takes orders only from a dashboard signed with this Mac's own certificate, and `install` only warns when that failed.
    if (!/certificate leaf/.test(await must(mac, ["codesign", "-d", "-r-", liveBinPath()]))) throw new Error(`${liveBinPath()} is not signed with a certificate of this Mac, so the helper would not listen to it; install said: ${tail(said, ERROR_LINES)}`);
  });

  await step(mac, "dashboard as a service", async () => {
    mac.say((await must(mac, ["claude-manager", "service", "install"])).trim());
    const from = mac.now();
    for (;;) {
      try {
        return void (await status(mac));
      } catch (e) {
        if (mac.now() - from < DASHBOARD_MS) { await mac.sleep(LOOK_MS); continue; }
        mac.say(`The end of its log:\n${scrub(tail((await mac.read(serviceLogPath())) ?? "there is no log", LOG_TAIL))}`);
        throw new Error(`it did not come up in ${DASHBOARD_MS / 1000} s: ${errorText(e)}`, { cause: e });
      }
    }
  });

  await step(mac, `turn on ${DESKTOP_NAME}`, async () => {
    const { status: code, body } = await mac.api("POST", "/api/desktop/enable", {});
    if (code !== 200) throw new Error(`the dashboard answered ${code}: ${JSON.stringify(body)}`);
  });

  // Only now: turning on takes away the permissions a helper of before may have had.
  await step(mac, "permissions", async () => {
    // macOS 15 asks about pictures once more by itself, in a window over everything. By path and by bundle id: its releases differ in which one they look for.
    const approvals = join(home, "Library", "Group Containers", "group.com.apple.replayd", "ScreenCaptureApprovals.plist");
    const keys = [join(desktopAppPath(home), "Contents", "MacOS", "helper"), DESKTOP_BUNDLE_ID];
    try {
      await must(mac, ["mkdir", "-p", join(approvals, "..")]);
      for (const key of keys) await must(mac, ["defaults", "write", approvals, key, "-date", FAR]);
    } catch (e) {
      mac.say(`macOS may show its question about pictures: ${errorText(e)}`); // the pictures of the screen would show it, and the next step fails if it matters
    }
    await mac.run(["killall", "cfprefsd", "replayd"], { limitMs: TOOL_MS }); // it fails when one of them does not run, and then all is well
    await grant(mac, HELPER_SERVICES, DESKTOP_BUNDLE_ID, BY_BUNDLE);
    // A helper that runs keeps the answer macOS gave it at its start. launchd starts the next one when the dashboard asks.
    await mac.run(["launchctl", "kill", "SIGKILL", `gui/${mac.uid}/${DESKTOP_LABEL}`], { limitMs: TOOL_MS }); // no helper to end is as good
  });

  await step(mac, "both permissions read yes", async () => {
    const from = mac.now();
    let last = "no answer";
    for (;;) {
      try {
        const now = await status(mac);
        if (now.grants?.ax && now.grants.screen) return mac.say(`yes; ${DESKTOP_NAME} is "${now.state}"`);
        last = JSON.stringify(now);
      } catch (e) {
        last = errorText(e);
      }
      if (mac.now() - from >= GRANTS_MS) break;
      await mac.sleep(LOOK_MS);
    }
    mac.say(`The helper's status: ${last}\nWhat macOS has written down:\n${await grantRows(mac).catch(errorText)}`);
    throw new Error(`not after ${GRANTS_MS / 1000} s; the helper's status: ${last}`);
  });
}

/** A run that could not start is tried again; one that measured nothing is a failure, whatever it ended with. */
async function sweep(mac: Machine, args: readonly string[], folder: string, until: number, got: (r: Result[]) => void): Promise<number> {
  for (let n = 1; ; n++) {
    const file = join(folder, `sweep-${n}.json`);
    const { code, out, err, late } = await mac.run(["bun", join(ROOT, "scripts", "desktop.sweep.ts"), ...args, "--out", file], { limitMs: Math.max(0, until - mac.now()), live: true });
    await mac.write(join(folder, `sweep-${n}.log`), scrub(`${err}\n${out}`));
    const text = await mac.read(file);
    const { results = [], ended } = text === null ? {} : (JSON.parse(text) as { results?: Result[]; ended?: string });
    got(results);
    if (late) throw new Error(`the sweep did not end in the ${JOB_MS / 60_000} minutes of this job; ${results.length} scenes were run`);
    const words = ended ?? (tail(out, 1) || tail(err, 1) || "it said nothing");
    if (code === 0 || code === 1) {
      const nothing = text === null ? `the sweep ended with ${code} and left no results: ${words}` : unmeasured(results);
      if (nothing) throw new Error(nothing);
      return code;
    }
    if (code !== COULD_NOT_RUN) throw new Error(`the sweep ended with ${code}: ${words}`);
    if (n > RETRIES) throw new Error(`the sweep could not run, ${n} times: ${words}`);
    if (mac.now() + RETRY_PAUSE_MS >= until) throw new Error(`the sweep could not run, and there is no time left for another try: ${words}`);
    mac.say(`The sweep could not run (${words}); try ${n + 1} of ${RETRIES + 1} in ${RETRY_PAUSE_MS / 1000} s.`);
    await mac.sleep(RETRY_PAUSE_MS);
  }
}

/** It needs no engine: a program of its own reads and presses in its own invisible page. */
async function pageTest(mac: Machine, folder: string, until: number): Promise<number> {
  const { code, out, err, late } = await mac.run(["bun", "test", "test/desktop.helper.test.ts", "-t", "a real page of WebKit"], { limitMs: Math.max(0, until - mac.now()), live: true });
  const text = `${out}\n${err}`;
  await mac.write(join(folder, "page.log"), scrub(text));
  if (late) throw new Error("the page test did not end in time");
  const skipped = /not checked.*/.exec(text)?.[0];
  if (skipped) throw new Error(`nothing was measured: ${skipped}`);
  if (code !== 0) throw new Error(`the page test ended with ${code}: ${/error: .*/.exec(text)?.[0] ?? tail(text, ERROR_LINES)}`);
  if (!/^\s*1 pass$/m.test(text)) throw new Error("nothing was measured: the page test was not found under its name");
  return 0;
}

/** Whatever happened. What cannot be had is said, and is no reason for a red job. */
async function evidence(mac: Machine, folder: string, engine: boolean): Promise<void> {
  const part = async (name: string, get: () => Promise<string>) => `# ${name}\n${await get().catch((e: unknown) => `not to be had: ${errorText(e)}`)}\n`;
  const facts = [
    await part("macOS", () => must(mac, ["sw_vers"])),
    await part("System Integrity Protection", () => must(mac, ["csrutil", "status"])),
    await part("Swift", () => must(mac, ["xcrun", "swiftc", "--version"])),
    await part("permissions", () => grantRows(mac)),
    ...(engine ? [await part(DESKTOP_NAME, async () => JSON.stringify(await status(mac)))] : []),
  ].join("\n");
  await mac.write(join(folder, "machine.txt"), scrub(facts));
  if (!engine) return;
  const { serviceLogPath } = await import("../src/service/service.units.ts");
  await mac.write(join(folder, "dashboard.log"), scrub((await mac.read(serviceLogPath())) ?? "there is no log\n"));
}

async function picture(mac: Machine, path: string): Promise<void> {
  await must(mac, ["screencapture", "-x", path]).catch((e: unknown) => mac.say(`no picture of the screen: ${errorText(e)}`));
}

async function run(id: string, mac: Machine): Promise<number> {
  const no = await refusal(mac);
  if (no) {
    mac.say(no);
    return 1;
  }
  const { sweep: args, voice: speaks } = jobOf(id);
  const engine = args !== null || !!speaks;
  const folder = join(mac.env.RUNNER_TEMP!, "desktop-ci"), until = mac.now() + JOB_MS;
  let code = 1, failed: string | undefined, results: Result[] = [], rows: VoiceRow[] = [];
  try {
    await must(mac, ["mkdir", "-p", folder]);
    if (engine) await ready(mac, speaks ? claudeShim() : VERSION_ONLY);
    else await step(mac, "permissions", () => grant(mac, HELPER_SERVICES.slice(0, 1), RUNNER_AGENT, BY_PATH, true)); // GitHub's image has it already; a row that is there stays
    await picture(mac, join(folder, "start.png"));
    code = await step(mac, id, () => (speaks ? voice(mac, folder, (r) => { rows = r; }) : args ? sweep(mac, args, folder, until, (r) => { results = r; }) : pageTest(mac, folder, until)));
    const wrong = [
      ...results.filter((r) => r.verdict.startsWith("false")).map((r) => `${r.scene} ${r.kit}: ${r.verdict}`),
      ...rows.filter((r) => !r.passed).map((r) => `case ${r.case}, round ${r.round}: ${scrub(r.reason ?? "no reason")}`),
    ];
    if (code !== 0) mac.say(`::error::${asData(wrong.join("\n") || `${id} ended with ${code}`)}`);
  } catch (e) {
    code = 1;
    failed = scrub(errorText(e));
    mac.say(`::error::${asData(failed)}`);
  }
  try {
    await picture(mac, join(folder, "end.png"));
    await evidence(mac, folder, engine);
    if (mac.env.GITHUB_STEP_SUMMARY) await mac.append(mac.env.GITHUB_STEP_SUMMARY, scrub(report(id, results, failed, rows)));
  } catch (e) {
    mac.say(`Not all of the evidence could be kept: ${errorText(e)}`);
  }
  return code;
}

/** Reads one commit and changes nothing, so it may run anywhere. */
async function plan(mac: Machine): Promise<number> {
  const { jobs, install, update } = planned(await must(mac, ["git", "-C", ROOT, "log", "-1", "--format=%B"]));
  const output = `jobs=${JSON.stringify(jobs)}\ninstall=${install}\nupdate=${update}\n`;
  mac.say(output);
  if (mac.env.GITHUB_OUTPUT) await mac.append(mac.env.GITHUB_OUTPUT, output);
  return 0;
}

export async function main(argv: string[], mac: Machine): Promise<number> {
  const [what, job, ...more] = argv;
  try {
    if (what === "plan" && job === undefined) return await plan(mac);
    if (what === "run" && job !== undefined && !more.length) return await run(job, mac);
    mac.say("Usage: bun scripts/desktop.ci.ts plan | run <job>");
  } catch (e) {
    mac.say(errorText(e));
  }
  return 1;
}

function thisMachine(): Machine {
  const env = { ...process.env, PATH: `${join(process.env.HOME ?? "", ".local", "bin")}:${process.env.PATH ?? ""}` };
  return {
    env,
    uid: process.getuid?.() ?? 0,
    async run(cmd, { limitMs, live }) {
      const p = Bun.spawn(cmd, { cwd: ROOT, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      let late = false, last: Timer | undefined;
      // First so that the sweep can still write what it has.
      const limit = setTimeout(() => { late = true; p.kill("SIGTERM"); last = setTimeout(() => p.kill("SIGKILL"), KILL_AFTER_MS); }, limitMs);
      const hear = async (from: ReadableStream<Uint8Array>, to: NodeJS.WriteStream) => {
        let all = "";
        const text = new TextDecoder();
        for await (const part of from) {
          const words = text.decode(part, { stream: true });
          all += words;
          if (live) to.write(words);
        }
        return all;
      };
      const [out, err, code] = await Promise.all([hear(p.stdout, process.stdout), hear(p.stderr, process.stderr), p.exited]);
      clearTimeout(limit);
      clearTimeout(last);
      return { code, out, err, late };
    },
    api: async (method, path, body, etag, limitMs) => (await import("../src/control/control.call.ts")).liveApi(limitMs ?? (method === "GET" ? STATUS_MS : ENABLE_MS))(method, path, body, etag),
    read: async (path) => ((await Bun.file(path).exists()) ? Bun.file(path).text() : null),
    async write(path, text, mode) {
      await Bun.write(path, text);
      if (mode !== undefined) chmodSync(path, mode);
    },
    append: (path, text) => import("node:fs/promises").then((fs) => fs.appendFile(path, text)),
    now: () => Date.now(),
    sleep: Bun.sleep,
    say: (text) => console.log(text),
  };
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), thisMachine()));

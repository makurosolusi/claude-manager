// The owner's one-line install command on GitHub's own macOS, Ubuntu and Windows machines (.github/workflows/desktop.yml):
//   bun scripts/install.ci.ts      the six cases of docs/plans/install-one-command-t2415.md, one after the other
// It installs, updates, breaks and removes claude-manager and puts Claude Code aside. That is right only on a machine that is
// thrown away afterwards, so it refuses everywhere else. The evidence is left in $RUNNER_TEMP/install-ci. Exit: 0 when every
// case passed, else 1.
import { join } from "node:path";
import { assetName } from "../src/update/update.service.ts";
import { type ReleaseServer, serveReleases } from "./ci.release.serve.ts";
import { code } from "./desktop.ci.report.ts";
import { asData, errorText, scrub } from "./desktop.ci.ts";
import { type Case, CASES, service, type Trial } from "./install.ci.cases.ts";
import { type Env, loginEnv, type Machine, placesOf, ROOT_DIR, thisMachine } from "./install.ci.machine.ts";

export const CASE_MS = 5 * 60_000, TRIAL_MS = 30 * 60_000;
const BUILD_MS = 10 * 60_000, TOOL_MS = 60_000, BUS_MS = 30_000, LOOK_MS = 500;
const LOG_TAIL = 100, LINE_LENGTH = 160;
/** A program handed over inside a command line, as PowerShell takes it: long and of no use to a reader. */
const ENCODED = /[A-Za-z0-9+/=]{80,}/g;

export interface Row { n: number; name: string; expected: string; seconds: number | null; wrong: string | null }

/** Why this machine must not be touched; null on one of GitHub's own. */
const refusal = (m: Machine) => (m.env.GITHUB_ACTIONS === "true" && m.env.RUNNER_ENVIRONMENT === "github-hosted" ? null
  : "This runs only on a machine of GitHub's own: it installs, breaks and removes claude-manager on the machine it runs on.");

export async function must(m: Machine, cmd: string[], limitMs = TOOL_MS, env?: Env): Promise<string> {
  const r = await m.run(cmd, { limitMs, ...(env && { env }) });
  if (r.code === 0 && !r.late) return r.out;
  throw new Error(`${cmd.join(" ")} ${r.late ? `did not end in ${limitMs / 1000} s` : `ended with ${r.code}`}: ${r.out.trim().split("\n").slice(-5).join("\n") || "it said nothing"}`);
}

/** A job on Linux has no login of its own, and without one systemd keeps no services for the user. */
async function login(m: Machine): Promise<void> {
  if (m.platform !== "linux") return;
  await must(m, ["sudo", "-n", "loginctl", "enable-linger", (await must(m, ["id", "-un"])).trim()]);
  for (const until = m.now() + BUS_MS; !(await m.exists(`/run/user/${m.uid}/bus`)); await m.sleep(LOOK_MS)) if (m.now() >= until) throw new Error(`systemd did not start for this user in ${BUS_MS / 1000} s`);
}

export type Built = Pick<Trial, "version" | "asset" | "program">;
/** This source as the release that `next` makes of the version it has. The checkout keeps the raised version: it is thrown away with the machine. */
export async function build(m: Machine, work: string, next: (major: number, minor: number) => string): Promise<Built> {
  const file = join(ROOT_DIR, "package.json"), text = await m.read(file);
  const found = /"version": "(\d+)\.(\d+)\.\d+[^"]*"/.exec(text ?? "");
  if (!text || !found) throw new Error(`${file} names no version`);
  const version = next(Number(found[1]), Number(found[2])), asset = assetName(m.platform, m.arch), program = join(work, asset);
  await m.write(file, text.replace(found[0], `"version": "${version}"`));
  await must(m, ["bun", "run", "build", "--out", program], BUILD_MS);
  return { version, asset, program };
}

const brief = (text: string) => scrub(text).replace(ENCODED, "[encoded]").split("\n").map((l) => (l.length > LINE_LENGTH ? `${l.slice(0, LINE_LENGTH)}...` : l)).join("\n");

/** What there is to see after a case, however it ended. The environment is never part of it. */
export async function evidence(t: Trial, folder: string, row: Row): Promise<void> {
  const { mac } = t;
  const tail = async (path: string) => ((await mac.read(path)) ?? "there is no log").trim().split("\n").slice(-LOG_TAIL).join("\n");
  const part = async (name: string, get: () => Promise<string>) => `# ${name}\n${await get().catch((e: unknown) => `not to be had: ${errorText(e)}`)}\n`;
  const processes = mac.platform === "win32"
    ? ["powershell.exe", "-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate) $($_.CommandLine)\" }"]
    : ["ps", "-axo", "pid=,ppid=,lstart=,command="];
  const text = [
    `Case ${row.n}: ${row.name}\nExpected: ${row.expected}\nResult: ${row.wrong ?? "as expected"}\n`,
    await part("what was run", async () => t.notes.join("\n\n")),
    await part("service", async () => JSON.stringify(await service({ ...t, notes: [], until: mac.now() + TOOL_MS }))),
    await part("dashboards", async () => JSON.stringify(await mac.dashboards())),
    await part("end of the log", () => tail(placesOf(mac).log)),
    await part("end of the log of updates", () => tail(placesOf(mac).updateLog)),
    await part("processes", () => must(mac, processes)),
  ].join("\n");
  await mac.write(join(folder, `case-${row.n}.txt`), brief(text));
}

const cell = (s: string) => s.replaceAll("|", "\\|");
/** For the run's page on GitHub. */
export function summary(name: string, platform: string, rows: readonly Row[], failed?: string): string {
  const text = [`### ${name} on ${platform}`, ""];
  if (failed) text.push(`**Failed:** ${code(failed)}`, "");
  if (!rows.length) return `${[...text, "**No case ran.**"].join("\n")}\n`;
  text.push("| case | result | time of the command | expected | what was wrong |", "| --- | --- | ---: | --- | --- |",
    ...rows.map((r) => `| ${cell(`${r.n}. ${r.name}`)} | ${r.wrong === null ? "passed" : "**failed**"} | ${r.seconds === null ? "-" : `${r.seconds.toFixed(1)} s`} | ${cell(r.expected)} | ${r.wrong === null ? "" : cell(code(r.wrong))} |`));
  return `${text.join("\n")}\n`;
}

async function runCase<T extends Trial>(c: Case<T>, t: T, folder: string, end: number): Promise<Row> {
  const { mac } = t;
  mac.say(`\n== case ${c.n}: ${c.name}`);
  const row: Row = { n: c.n, name: c.name, expected: c.expected, seconds: null, wrong: null };
  t.until = Math.min(end, mac.now() + (c.limitMs ?? CASE_MS));
  try {
    if (t.until <= mac.now()) throw new Error("not run: the time of the whole trial was used up");
    await c.work(t);
    if (mac.now() > t.until) throw new Error("it took longer than its limit");
  } catch (e) {
    row.wrong = brief(errorText(e));
  }
  row.seconds = t.ran ? t.ran.ms / 1000 : null;
  mac.say(row.wrong === null ? "passed" : `::error::${asData(`Case ${c.n}, ${c.name}. Expected: ${c.expected}. Wrong: ${row.wrong}`)}`);
  try {
    await evidence(t, folder, row);
  } catch (e) {
    mac.say(`The evidence of case ${c.n} could not be kept: ${errorText(e)}`);
  }
  return row;
}

/** `work`: for what is built. `folder`: for the evidence, which is kept. */
export interface Place { mac: Machine; server: ReleaseServer; work: string; folder: string }
export interface Plan<T extends Trial> {
  /** Of the summary and of both folders: $RUNNER_TEMP/<name>-ci and <name>-work. */
  name: string;
  limitMs: number;
  cases: readonly Case<T>[];
  serve?: () => ReleaseServer;
  /** What all cases start from; each gets a copy of its own. */
  prepare(at: Place): Promise<T>;
}

/** A trial on one of GitHub's own machines: refuses elsewhere, runs every case, keeps the evidence. Returns the exit code. */
export async function trial<T extends Trial>(mac: Machine, plan: Plan<T>): Promise<number> {
  const no = refusal(mac);
  if (no) {
    mac.say(no);
    return 1;
  }
  const folder = join(mac.env.RUNNER_TEMP!, `${plan.name}-ci`), work = join(mac.env.RUNNER_TEMP!, `${plan.name}-work`), end = mac.now() + plan.limitMs;
  const rows: Row[] = [];
  let server: ReleaseServer | undefined, failed: string | undefined;
  try {
    await mac.mkdir(folder);
    await mac.mkdir(work);
    await login(mac);
    server = (plan.serve ?? serveReleases)();
    const start = await plan.prepare({ mac, server, work, folder });
    for (const c of plan.cases) rows.push(await runCase(c, { ...start, until: 0, notes: [], ran: undefined }, folder, end));
  } catch (e) {
    failed = scrub(errorText(e));
  }
  if (!rows.length) mac.say(`::error::${asData(`No case ran${failed ? `: ${failed}` : "."}`)}`);
  else if (failed) mac.say(`::error::${asData(failed)}`);
  try {
    await server?.stop();
    if (mac.env.GITHUB_STEP_SUMMARY) await mac.append(mac.env.GITHUB_STEP_SUMMARY, summary(plan.name, mac.platform, rows, failed));
  } catch (e) {
    mac.say(`The summary could not be written: ${errorText(e)}`);
  }
  return rows.length && !failed && rows.every((r) => r.wrong === null) ? 0 : 1;
}

async function prepare({ mac, server, work }: Place): Promise<Trial> {
  const release = await build(mac, work, (major, minor) => `${major}.${minor + 1}.0`);
  await server.add(`v${release.version}`, release.asset, Bun.file(release.program), { "install.sh": Bun.file(join(ROOT_DIR, "install.sh")), "install.ps1": Bun.file(join(ROOT_DIR, "install.ps1")) });
  return { mac, server, ...release, env: loginEnv(mac), until: 0, notes: [] };
}

export const main = (mac: Machine, o: { cases?: readonly Case[]; serve?: () => ReleaseServer } = {}): Promise<number> =>
  trial(mac, { name: "install", limitMs: TRIAL_MS, cases: o.cases ?? CASES, serve: o.serve, prepare });

if (import.meta.main) process.exit(await main(thisMachine(join(process.env.RUNNER_TEMP ?? ".", "install-work"))));

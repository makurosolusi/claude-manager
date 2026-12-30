import { expect, test } from "bun:test";
import { join } from "node:path";
import { UPDATE_TEST_ENV } from "../src/update/update.config.ts";
import type { HeldBackWhy } from "../src/update/update.offer.types.ts";
import type { UpdateRunState } from "../src/update/update.progress.ts";
import { apiPath, filePath, type ReleaseServer } from "../scripts/ci.release.serve.ts";
import type { Case } from "../scripts/install.ci.cases.ts";
import { type Dashboard, type Env, type Machine, placesOf, type Ran, ROOT_DIR } from "../scripts/install.ci.machine.ts";
import type { UpdateTrial } from "../scripts/update.ci.ask.ts";
import { DEAD_SAYS, DYING_SAYS, patched, PATCHES } from "../scripts/update.ci.builds.ts";
import { CASES } from "../scripts/update.ci.cases.ts";
import { serverEnv, tellService } from "../scripts/update.ci.env.ts";
import { main, TRIAL_MS } from "../scripts/update.ci.ts";

const HOME = "/home/me", TEMP = "/tmp/runner", BASE_URL = "http://127.0.0.1:1", ASSET = "claude-manager-linux-x64", STEP = 5_000, CRASH = 20_000;
const GITHUB: Env = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_TEMP: TEMP, GITHUB_STEP_SUMMARY: "/summary", GITHUB_TOKEN: "ghs_secret", PATH: "/usr/bin", HOME };
const { live, link, app, log } = placesOf({ platform: "linux", home: HOME });
const PACKAGE = join(ROOT_DIR, "package.json");
const [MAJOR, MINOR] = ((await Bun.file(PACKAGE).json()) as { version: string }).version.split(".").map(Number) as [number, number];
const v = (patch: number) => `${MAJOR}.${MINOR + 1}.${patch}`;
const [OLD, GOOD, BROKEN, DEAD, DYING, GOOD2] = [v(0), v(1), v(2), v(3), v(4), v(5)] as const;

/** What the machine does wrong. */
interface Flaw {
  /** The dashboard asks github.com, which names this version. */
  asks?: string;
  /** What POST /api/update/run answers instead of starting. */
  refuses?: number;
  /** The reason a rolled-back run gives. */
  reason?: string; why?: HeldBackWhy;
  /** Never: a run stays in its first step, or a crashing version is never taken back. Restless: the good one restarts later. */
  endless?: boolean; noWayBack?: boolean; restless?: boolean;
  /** The update in the terminal starts a dashboard although the service was stopped. */
  wakes?: boolean; losesData?: boolean; allowsHeld?: boolean;
}
type Fault = "none" | "broken" | "dead" | "dying";

/** A Linux machine whose dashboard updates and goes back as promised. `flaw` bends one thing of it. */
function madeUp(flaw: Flaw = {}, env: Env = GITHUB) {
  const w = {
    files: new Map<string, string>([["/run/user/1000/bus", ""]]), said: [] as string[], commands: [] as string[], clock: 0, pid: 100, faults: new Map<string, Fault>(),
    installed: null as string | null, service: false, board: null as Dashboard | null, limit: null as number | null, roots: [] as { openedAt: string }[],
    held: null as { version: string; why: HeldBackWhy } | null, previous: null as { version: string; ready: boolean } | null, run: null as UpdateRunState | null,
    latest: "", asked: new Map<string, number>(), due: [] as { at: number; act: () => void }[],
  };
  const count = (path: string) => w.asked.set(path, (w.asked.get(path) ?? 0) + 1);
  const server: ReleaseServer = { base: BASE_URL, port: 1, add: async (tag) => void (w.latest ||= tag.slice(1)), latest: (tag) => void (w.latest = tag.slice(1)), count: (p) => w.asked.get(p) ?? 0, stop: async () => {} };
  const later = (ms: number, act: () => void) => w.due.push({ at: w.clock + ms, act });
  const pass = (ms: number) => {
    for (const end = w.clock + ms; ; ) {
      const next = w.due.filter((d) => d.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) return void (w.clock = end);
      w.due = w.due.filter((d) => d !== next);
      w.clock = Math.max(w.clock, next.at);
      next.act();
    }
  };
  const ran = (out = "", code = 0): Ran => { pass(10); return { code, out, late: false, ms: 10 }; };
  const board = () => { w.board = { pid: ++w.pid, port: 5757, startedAt: new Date(w.clock).toISOString(), version: w.installed! }; };
  const say = (text: string) => void w.files.set(log, `${w.files.get(log) ?? ""}${text}\n`);
  const put = (version: string) => { w.installed = version; for (const f of [live, link!, app]) w.files.set(f, ""); };

  /** The dying version ends after a while, comes again, and at its third end is taken back. */
  const dies = (from: string, to: string, times: number) => later(CRASH, () => {
    say(DYING_SAYS);
    w.board = null;
    later(STEP, () => {
      if (times < 3 || flaw.noWayBack) { board(); return dies(from, to, times + 1); }
      Object.assign(w, { installed: from, held: { version: to, why: flaw.why ?? "failed" }, run: { kind: "back", crashed: true, phase: "done", step: "", done: 0, total: null, from: to, to: from, pid: ++w.pid, supervised: true } });
      board();
      if (flaw.restless) later(CRASH, board);
    });
  });
  const start = (to: string, back = false): UpdateRunState => {
    const from = w.installed!, run: UpdateRunState = { kind: back ? "back" : "update", phase: "downloading", step: "Downloading", done: 0, total: null, from, to, pid: ++w.pid, supervised: true };
    const fault = w.faults.get(to) ?? "none", good = fault === "none" || fault === "dying";
    w.run = run;
    if (!back) count(filePath(`v${to}`, ASSET));
    if (flaw.endless) return run;
    later(STEP, () => { w.board = null; if (fault === "dead") say(DEAD_SAYS); });
    later(STEP * 2, () => {
      if (good) Object.assign(w, { installed: to, previous: back ? null : { version: from, ready: true }, held: back ? { version: from, why: flaw.why ?? "left" } : null, run: { ...run, phase: "done" } });
      else Object.assign(w, { held: { version: to, why: flaw.why ?? "failed" }, run: { ...run, phase: "rolled-back", error: flaw.reason ?? (fault === "broken" ? `${to} started, but its page did not load` : `${to} did not start`) } });
      if (flaw.losesData) w.roots = [];
      board();
      if (fault === "dying") dies(from, to, 1);
    });
    return run;
  };

  const program = (args: string, own: string): Ran => {
    if (args === "service status --json") return ran(JSON.stringify({ installed: w.service, running: w.service && !!w.board }));
    if (args === "install") { put(own); w.service = true; board(); }
    if (args === "service start") board();
    if (args === "service stop") w.board = null;
    if (args === "service uninstall") Object.assign(w, { board: null, service: false, due: [] });
    if (args === "uninstall --purge-data") { Object.assign(w, { installed: null, limit: null, roots: [], held: null, previous: null, run: null }); for (const f of [live, link!, app]) w.files.delete(f); }
    if (args === "update") { count(filePath(`v${w.latest}`, ASSET)); put(w.latest); if (flaw.wakes) later(STEP, board); }
    if (args.startsWith("config set")) w.limit = 13;
    if (args.startsWith("config get")) return ran(JSON.stringify({ setting: { value: w.limit } }));
    return ran();
  };
  const update = (body: { again?: true; to?: "previous" }) => {
    if (flaw.refuses) return { status: flaw.refuses, body: { error: "no" } };
    if (body.to && !w.previous) return { status: 409, body: { error: "nothing to go back to" } };
    if (!body.to && !body.again && !flaw.allowsHeld && w.held?.version === w.latest) return { status: 409, body: { error: "held back" } };
    return { status: 202, body: { run: start(body.to ? w.previous!.version : w.latest, !!body.to) } };
  };
  const built = () => (Object.entries(PATCHES).find(([, p]) => w.files.get(join(ROOT_DIR, p.file))?.includes(p.put))?.[0] ?? "none") as Fault;
  const mac: Machine = {
    env, platform: "linux", arch: "x64", uid: 1000, home: HOME,
    async run(cmd, o) {
      const line = cmd.join(" ");
      w.commands.push(line);
      if (o.env) expect(Object.keys(o.env).filter((k) => k.startsWith("GITHUB_"))).toEqual([]);
      if (cmd[0] === "bun") {
        const { version } = JSON.parse(w.files.get(PACKAGE)!) as { version: string };
        w.faults.set(version, built());
        w.files.set(cmd.at(-1)!, version);
      }
      if (line === `${live} -v`) return w.installed ? ran(`${w.installed}\n`) : ran("not found", 127);
      if (cmd[0] === live || cmd[0]!.startsWith(TEMP)) return program(cmd.slice(1).join(" "), w.files.get(cmd[0]!) ?? "");
      return ran(cmd[0] === "id" ? "me\n" : "");
    },
    start: () => Promise.reject(new Error("no case starts a dashboard by hand")),
    async api(method, path, body) {
      pass(10);
      if (!w.board) return null;
      if (path === "/api/session") return { status: 200, body: { version: w.board.version } };
      if (path === "/api/workspace/open") { w.roots = [{ openedAt: "then" }]; return { status: 200, body: { openedAt: "then" } }; }
      if (path === "/api/workspace/roots") return { status: 200, body: { roots: w.roots } };
      if (path === "/api/update/run") return method === "POST" ? update(body as object) : { status: 200, body: { run: w.run } };
      if (!flaw.asks) count(apiPath());
      const latest = flaw.asks ?? w.latest, newer = Bun.semver.order(latest, w.installed!) > 0, held = w.held?.version === latest ? w.held : null;
      return { status: 200, body: { current: w.board.version, latest, newer, offer: newer && !held, heldBack: held, previous: w.previous } };
    },
    dashboards: async () => (w.board ? [w.board] : []),
    exists: async (p) => w.files.has(p),
    read: async (p) => w.files.get(p) ?? (p.startsWith(ROOT_DIR) ? Bun.file(p).text() : null),
    write: async (p, text) => void w.files.set(p, text),
    append: async (p, text) => void w.files.set(p, (w.files.get(p) ?? "") + text),
    mkdir: async () => {}, rename: async () => {}, halve: async () => {},
    remove: async (p) => void w.files.delete(p),
    now: () => w.clock,
    sleep: async (ms) => pass(ms),
    say: (text) => void w.said.push(text),
  };
  return { w, mac, go: (cases: readonly Case<UpdateTrial>[] = CASES) => main(mac, { cases, serve: () => server }) };
}
const only = (...n: number[]) => CASES.filter((c) => n.includes(c.n));
/** The summary of a trial of these cases, which must be red. */
async function red(flaw: Flaw, ...n: number[]): Promise<string> {
  const { w, go } = madeUp(flaw);
  expect(await go(only(...n))).toBe(1);
  return w.files.get("/summary") ?? "";
}

test("anywhere but on a machine of GitHub's it refuses with one sentence and touches nothing", async () => {
  for (const env of [{}, { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }, { RUNNER_ENVIRONMENT: "github-hosted" }]) {
    const { w, go } = madeUp({}, env);
    expect(await go()).toBe(1);
    expect(w.said).toEqual([expect.stringContaining("This runs only on a machine of GitHub's own")]);
    expect([w.commands.length, w.files.size, w.clock]).toEqual([0, 1, 0]);
  }
});

test("all seven cases pass on a machine that updates and goes back as promised, inside the time there is", async () => {
  const { w, go } = madeUp();
  const code = await go();
  expect(w.said.filter((s) => s.startsWith("::error::"))).toEqual([]);
  expect(code).toBe(0);
  expect(w.files.get("/summary")!.match(/\| passed \|/g)).toHaveLength(7);
  expect(w.clock).toBeLessThan(TRIAL_MS);
  for (const { n } of CASES) expect(w.files.has(`${TEMP}/update-ci/case-${n}.txt`)).toBe(true);
  expect([...w.faults]).toEqual([[OLD, "none"], [GOOD, "none"], [BROKEN, "broken"], [DEAD, "dead"], [DYING, "dying"], [GOOD2, "none"]]);
  // The source is as before, so that no release has the fault of another.
  for (const file of ["package.json", ...Object.values(PATCHES).map((p) => p.file)]) expect(w.files.get(join(ROOT_DIR, file))).toBe(await Bun.file(join(ROOT_DIR, file)).text());
});

test("each case passes alone too: it makes its own before", async () => {
  for (const { n } of CASES) {
    const { w, go } = madeUp();
    const code = await go(only(n));
    expect(w.said.filter((s) => s.startsWith("::error::"))).toEqual([]);
    expect(code).toBe(0);
  }
});

test("a dashboard that asks github.com stops the trial before the first case", async () => {
  const { w, go } = madeUp({ asks: "3.0.0" });
  expect(await go()).toBe(1);
  const table = w.files.get("/summary")!;
  expect(table).toContain("No case ran");
  expect(table).toContain("the service's dashboard does not ask our release server");
  expect(table).toContain("it names 3.0.0");
  expect(w.files.has(`${TEMP}/update-ci/case-0.txt`)).toBe(true);
  expect(w.faults.size).toBe(1); // told before the other five are built
  // The right version by chance, but our server was never asked.
  expect(await red({ asks: OLD }, 1)).toContain("our server was never asked for it");
});

test("an update that never started, or never ended, is no going back", async () => {
  for (const refuses of [409, 500]) expect(await red({ refuses }, 4)).toContain(`the update never started: ${refuses}`);
  expect(await red({ endless: true }, 1)).toContain("the update did not end: not after 300 s; last seen: downloading, Downloading");
});

test("going back for another reason, or of a version that never ran, does not count", async () => {
  expect(await red({ reason: "the download broke off" }, 4)).toContain(`the reason is not "${BROKEN} started, but its page did not load" but: the download broke off`);
  const { w, mac, go } = madeUp();
  const read = mac.read;
  mac.read = async (p) => (p === log ? null : read(p));
  expect(await go(only(5))).toBe(1);
  expect(w.files.get("/summary")).toContain(`${DEAD} never ran`);
});

test("what is held back, and why, must be what the dashboard says", async () => {
  expect(await red({ why: "failed" }, 2)).toContain(`held back is ${GOOD} (failed), not ${GOOD} (left)`);
  expect(await red({ why: "left" }, 5)).toContain(`held back is ${DEAD} (left), not ${DEAD} (failed)`);
  expect(await red({ allowsHeld: true }, 2)).toContain("is not refused with 409 but answered with 202");
});

test("a version that keeps stopping must be taken back, and the good one must stay", async () => {
  expect(await red({ noWayBack: true }, 6)).toContain(`${DYING} keeps stopping and the computer did not go back by itself`);
  expect(await red({ restless: true }, 6)).toContain(`${GOOD} did not stay`);
});

test("lost data, and a dashboard that comes back although its service was stopped, are failures", async () => {
  expect(await red({ losesData: true }, 1)).toContain("the chat folder is lost");
  expect(await red({ wakes: true }, 7)).toContain(`a dashboard of ${GOOD2} answers, but its service was stopped on purpose`);
});

test("nothing of the job's environment lands in what is kept", async () => {
  const { w, go } = madeUp();
  await go();
  expect([...w.files.values(), ...w.said, ...w.commands].join("\n")).not.toContain("ghs_secret");
});

test("each fault fits today's source exactly once; one that does not fit is an error", async () => {
  expect(Object.keys(PATCHES)).toEqual(["broken", "dead", "dying"]);
  for (const p of Object.values(PATCHES)) {
    const text = await Bun.file(join(ROOT_DIR, p.file)).text(), bad = patched(text, p);
    expect(text.split(p.find)).toHaveLength(2);
    expect(bad).toBe(text.split(p.find).join(p.put));
    expect(() => new Bun.Transpiler({ loader: "ts" }).transformSync(bad)).not.toThrow();
    expect(() => patched("something else", p)).toThrow(`${p.file} has the text to replace 0 times, not once`);
    expect(() => patched(text + text, p)).toThrow("2 times, not once");
  }
});

test("a source that a fault does not fit ends the trial, with the source put back", async () => {
  const { w, mac, go } = madeUp(), file = join(ROOT_DIR, PATCHES.dead!.file);
  w.files.set(file, "changed since");
  expect(await go()).toBe(1);
  expect(w.files.get("/summary")).toContain("times, not once");
  expect(await mac.read(file)).toBe("changed since");
  expect(await mac.read(PACKAGE)).toBe(await Bun.file(PACKAGE).text());
});

test("the service's environment gets all three values, on each system in its own way", async () => {
  const vars = serverEnv(BASE_URL), pairs = Object.entries(vars);
  expect(vars).toEqual({ CLAUDE_MANAGER_UPDATE_TEST: "1", CLAUDE_MANAGER_RELEASE_API: BASE_URL, CLAUDE_MANAGER_RELEASE_DOWNLOAD: BASE_URL });
  const asked = async (platform: Machine["platform"], gui = "") => {
    const lines: string[] = [], { mac } = madeUp();
    await tellService({ ...mac, platform, run: async (cmd) => (lines.push(cmd.join(" ")), { code: 0, out: cmd[1] === "print" ? gui : "", late: false, ms: 1 }) }, vars);
    return lines;
  };
  expect(await asked("linux")).toEqual([`systemctl --user set-environment ${pairs.map(([k, x]) => `${k}=${x}`).join(" ")}`]);
  expect(await asked("win32")).toEqual(pairs.map(([k, x]) => `setx.exe ${k} ${x}`));
  const mac = [...pairs.map(([k, x]) => `launchctl setenv ${k} ${x}`), "launchctl print gui/1000"];
  expect(await asked("darwin", `${UPDATE_TEST_ENV} => 1`)).toEqual(mac);
  expect(await asked("darwin")).toEqual([...mac, ...pairs.map(([k, x]) => `sudo -n launchctl asuser 1000 launchctl setenv ${k} ${x}`)]);
});

test("the workflow's update job: only when named, on three systems, limits one inside the other, no skipped test on Windows", async () => {
  interface Job { "timeout-minutes": number; steps: Record<string, unknown>[] }
  const { jobs: { update } } = Bun.YAML.parse(await Bun.file(join(ROOT_DIR, ".github/workflows/desktop.yml")).text()) as { jobs: { update: Job } };
  expect(update).toMatchObject({ if: "needs.plan.outputs.update == 'true'", needs: "plan", "runs-on": "${{ matrix.os }}", "timeout-minutes": 60, strategy: { "fail-fast": false, matrix: { os: ["ubuntu-latest", "macos-15", "windows-latest"] } } });
  const trial = update.steps.find((s) => s.run === "bun scripts/update.ci.ts")!, windows = update.steps.find((s) => String(s.run).includes("test/launch.win.test.ts"))!;
  expect(trial.if).toBe("${{ !cancelled() }}");
  expect(trial["timeout-minutes"] as number).toBeGreaterThan(TRIAL_MS / 60_000);
  expect((trial["timeout-minutes"] as number) + (windows["timeout-minutes"] as number)).toBeLessThan(update["timeout-minutes"]);
  expect(windows).toMatchObject({ if: "runner.os == 'Windows'", shell: "bash" }); // bash named: with pipefail, so a red test is not hidden by tee
  const pattern = new RegExp(/grep -E '([^']+)'/.exec(String(windows.run))![1]!, "m");
  expect([" 17 pass\n 1 skip\n", " 2 todo\n", " 18 pass\n 0 fail\n", "(skip) 1 skipped\n"].map((s) => pattern.test(s))).toEqual([true, true, false, false]);
  expect(update.steps.at(-1)).toMatchObject({ if: "always()", with: { name: "update-${{ matrix.os }}", path: "${{ runner.temp }}/update-ci" } });
});

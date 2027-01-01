import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { jobOf, JOBS, planned, report, unmeasured } from "../scripts/desktop.ci.report.ts";
import { main, type Machine, type Ran } from "../scripts/desktop.ci.ts";
import type { Result, Verdict } from "../scripts/desktop.sweep.judge.ts";
import { SCENES } from "../scripts/desktop.sweep.ts";
import { DESKTOP_BUNDLE_ID } from "../src/desktop/desktop.install.ts";
import { createSessionToken } from "../src/server/write.guard.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// A made-up machine: nothing is started, granted or written here.

const ROOT = join(import.meta.dir, "..");
const HOSTED = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", HOME: "/Users/runner", RUNNER_TEMP: "/tmp/r", GITHUB_STEP_SUMMARY: "/tmp/r/summary", GITHUB_OUTPUT: "/tmp/r/output" };
const OFF = "System Integrity Protection status: disabled.\n", ON = "System Integrity Protection status: enabled.\n";
const YES = { state: "ready", grants: { ax: true, screen: true } };
const TOKEN = createSessionToken();
const LOG = `starting\ntoken ${TOKEN}\nport in use`;

const result = (scene: string, verdict: Verdict, more: Partial<Result> = {}): Result => ({ scene, kit: "appkit", round: 1, verdict, events: [], holds: null, ...more });
type Try = Ran & { late?: boolean; saved?: string | null };
const swept = (code: number, results: Result[] | null, more: { ended?: string; out?: string } = {}): Try => ({ code, out: more.out ?? "", err: "", saved: results && JSON.stringify({ results, ...(more.ended && { ended: more.ended }) }) });

interface Given { env?: Record<string, string>; csrutil?: string[]; tries?: Try[]; page?: Ran; status?: () => object; enable?: { status: number; body: unknown }; signed?: string; message?: string; fails?: string }
function machine(given: Given = {}) {
  const calls: string[] = [], said: string[] = [], files = new Map<string, string>(), sweeps: string[][] = [];
  const tries = [...(given.tries ?? [swept(0, [result("button", "right")])])], csrutil = [...(given.csrutil ?? [OFF])];
  let now = 0;
  const mac: Machine = {
    env: given.env ?? HOSTED,
    uid: 501,
    async run(cmd) {
      const line = cmd.join(" ").replace(`${ROOT}/`, "");
      calls.push(line);
      const ok = (out = "") => ({ code: 0, out, err: "" });
      if (given.fails && line.includes(given.fails)) return { code: 1, out: "", err: "it broke" };
      if (line === "csrutil status") return ok(csrutil.length > 1 ? csrutil.shift() : csrutil[0]);
      if (cmd[0] === "codesign") return ok(given.signed ?? 'designated => identifier "com.makuro.claude-manager" and certificate leaf = H"ab"');
      if (cmd[0] === "git") return ok(given.message ?? "a commit");
      if (line.includes("SELECT")) return ok("THE ROWS");
      if (line.startsWith("bun test")) return given.page ?? { code: 0, out: "", err: " 1 pass\n 0 fail" };
      if (line.startsWith("bun scripts/desktop.sweep.ts")) {
        sweeps.push(cmd.slice(2));
        const { saved, ...ran } = tries.length > 1 ? tries.shift()! : tries[0]!;
        if (saved) files.set(cmd.at(-1)!, saved);
        return ran;
      }
      return ok();
    },
    async api(method, path) {
      calls.push(`${method} ${path}`);
      return method === "POST" ? (given.enable ?? { status: 200, body: {} }) : { status: 200, body: (given.status ?? (() => YES))() };
    },
    read: async (path) => files.get(path) ?? (path.endsWith("daemon.log") ? LOG : null),
    async write(path, text) { calls.push(`write ${path}`); files.set(path, text); },
    async append(path, text) { files.set(path, (files.get(path) ?? "") + text); },
    now: () => now,
    async sleep(ms) { now += ms; },
    say: (text) => void said.push(text),
  };
  const file = (name: string) => files.get(`/tmp/r/${name}`) ?? "";
  return { mac, calls, said, files, sweeps, file, text: () => said.join("\n"), at: (part: string) => calls.findIndex((c) => c.includes(part)) };
}

describe("where it may run", () => {
  for (const [name, given] of Object.entries<Given>({
    "the owner's Mac": { env: { HOME: "/Users/x" } },
    "a runner of our own": { env: { ...HOSTED, RUNNER_ENVIRONMENT: "self-hosted" } },
    "something that only sets the runner's kind": { env: { ...HOSTED, GITHUB_ACTIONS: "" } },
  })) test(`${name}: one sentence, exit 1, nothing touched`, async () => {
    const m = machine(given);
    expect(await main(["run", "panels"], m.mac)).toBe(1);
    expect(m.said).toEqual(["This runs only on a machine of GitHub's own: it changes the permissions of the Mac it runs on."]);
    expect(m.calls).toEqual([]);
    expect(m.files.size).toBe(0);
  });

  test("a machine that protects its system files: the same", async () => {
    for (const csrutil of [ON, "", "System Integrity Protection status: unknown (Custom Configuration)."]) {
      const m = machine({ csrutil: [csrutil] });
      expect(await main(["run", "page"], m.mac)).toBe(1);
      expect(m.said).toHaveLength(1);
      expect(m.calls).toEqual(["csrutil status"]);
      expect(m.files.size).toBe(0);
    }
  });

  test("the step that writes a permission looks once more itself", async () => {
    for (const job of ["panels", "page"]) {
      const m = machine({ csrutil: [OFF, ON] });
      expect(await main(["run", job], m.mac)).toBe(1);
      expect(m.at("INSERT")).toBe(-1);
      expect(m.text()).toContain("::error::permissions: This runs only where System Integrity Protection is off");
    }
  });
});

describe("the machine part", () => {
  test("each step after the one it needs, and permissions for our helper alone", async () => {
    const m = machine();
    expect(await main(["run", "front-2"], m.mac)).toBe(0);
    const order = ["csrutil", "/.local/bin/claude", "dist/claude-manager install", "codesign", "claude-manager service install", "GET /api/desktop", "POST /api/desktop/enable", "ScreenCaptureApprovals.plist", "INSERT", "killall tccd", "launchctl kill SIGKILL gui/501/dev.claude-manager.desktop", "start.png", "scripts/desktop.sweep.ts", "end.png"].map(m.at);
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const written = m.calls.filter((c) => c.includes("INSERT"));
    expect(written).toHaveLength(1);
    expect([...written[0]!.matchAll(/\('(\w+)','([^']+)',(\d)/g)].map((r) => r.slice(1))).toEqual(["Accessibility", "ScreenCapture", "PostEvent"].map((s) => [`kTCCService${s}`, DESKTOP_BUNDLE_ID, "0"]));
    expect(m.sweeps).toEqual([["--front", "--out", "/tmp/r/desktop-ci/sweep-1.json"]]);
  });

  test("a permission that still reads no fails there, with the rows and the helper's status", async () => {
    const m = machine({ status: () => ({ state: "needs-grant", grants: { ax: true, screen: false } }) });
    expect(await main(["run", "panels"], m.mac)).toBe(1);
    expect(m.text()).toContain("THE ROWS");
    expect(m.text()).toContain('::error::both permissions read yes: not after 60 s; the helper\'s status: {"state":"needs-grant","grants":{"ax":true,"screen":false}}');
    expect(m.sweeps).toEqual([]);
    expect(m.file("summary")).toContain("both permissions read yes");
  });

  test("a dashboard that does not come up in 60 s fails, its log is shown, without the token", async () => {
    const m = machine({ status: () => { throw new Error("connection refused"); } });
    expect(await main(["run", "panels"], m.mac)).toBe(1);
    expect(m.text()).toContain("port in use");
    expect(m.text()).toContain("::error::dashboard as a service: it did not come up in 60 s: connection refused");
    expect(m.at("POST")).toBe(-1);
    expect(m.file("desktop-ci/dashboard.log")).toContain("token [token]");
    expect([m.text(), ...m.files.values()].join("\n")).not.toContain(TOKEN);
  });

  test("a step that fails gives its name and what was said", async () => {
    for (const [given, why] of [
      [{ signed: "designated => cdhash H\"ab\"" }, "install: .* is not signed with a certificate of this Mac"],
      [{ enable: { status: 500, body: { error: "codesign: exit 1" } } }, `turn on ${DESKTOP_NAME}: .*500.*codesign: exit 1`],
      [{ fails: "INSERT" }, "permissions: sudo .*ended with 1: it broke"],
    ] as [Given, string][]) {
      const m = machine(given);
      expect(await main(["run", "web"], m.mac)).toBe(1);
      expect(m.text()).toMatch(new RegExp(`::error::${why}`));
      expect(m.sweeps).toEqual([]);
      expect(m.file("desktop-ci/machine.txt")).toContain("THE ROWS"); // the evidence is kept all the same
    }
  });

  test("what cannot be photographed or silenced is said and stops nothing", async () => {
    for (const fails of ["screencapture", "defaults write"]) {
      const m = machine({ fails });
      expect(await main(["run", "panels"], m.mac)).toBe(0);
      expect(m.text()).toContain("it broke");
    }
  });
});

describe("the sweep", () => {
  test("a false success: red, and the summary names the scene and what the engine said", async () => {
    const lie = result("panel-save", "false success", { answer: { code: 0, words: "saved `it`\n| there" } });
    const m = machine({ tries: [swept(1, [result("button", "right"), lie])] });
    expect(await main(["run", "panels"], m.mac)).toBe(1);
    expect(m.text()).toContain("::error::panel-save appkit: false success");
    expect(m.file("summary")).toContain("| appkit | 1 | 1 | 0 | 0 | 0 | 0 | 0 |");
    expect(m.file("summary")).toContain("- **false success** panel-save appkit, round 1: `told: saved 'it' | there`");
  });

  test("asked, could not and not sure keep the sweep's own exit code and are listed", async () => {
    const m = machine({ tries: [swept(0, [result("a", "asked"), result("b", "could not"), result("c", "not sure")])] });
    expect(await main(["run", "behind-1"], m.mac)).toBe(0);
    for (const line of ["**asked** a", "**could not** b", "**not sure** c"]) expect(m.file("summary")).toContain(line);
  });

  test("75 is tried again up to three times, each with a file of its own, then it fails with the reason", async () => {
    const busy = swept(75, null, { out: "The Mac is locked. Nothing was started.\n" });
    const m = machine({ tries: [busy] });
    expect(await main(["run", "panels"], m.mac)).toBe(1);
    expect(m.sweeps.map((s) => s.at(-1))).toEqual([1, 2, 3, 4].map((n) => `/tmp/r/desktop-ci/sweep-${n}.json`));
    expect(m.text()).toContain("::error::panels: the sweep could not run, 4 times: The Mac is locked. Nothing was started.");
    const later = machine({ tries: [busy, swept(75, [], { ended: "The test window ended." }), swept(0, [result("a", "right")])] });
    expect(await main(["run", "panels"], later.mac)).toBe(0);
    expect(later.text()).toContain("The sweep could not run (The test window ended.); try 3 of 4");
  });

  test("green needs a measurement", async () => {
    const blind = result("a", "no result", { kit: "webkit", why: "the window did not answer" });
    for (const [last, why] of [
      [swept(0, null), "left no results"],
      [swept(1, null, { out: 'There is no scene "x"' }), 'There is no scene "x"'],
      [swept(0, []), "nothing was measured"],
      [swept(0, [result("a", "right"), blind]), "no scene of webkit gave a result"],
      [swept(139, null), "ended with 139"],
      [{ ...swept(0, [result("a", "right")]), late: true }, "did not end in the 140 minutes"],
    ] as [Try, string][]) {
      const m = machine({ tries: [last] });
      expect(await main(["run", "panels"], m.mac)).toBe(1);
      expect(m.text()).toMatch(new RegExp(`::error::panels: .*${why}`));
    }
    expect(unmeasured([result("a", "right"), result("b", "no result")])).toBeNull();
  });
});

describe("the page test", () => {
  test("needs no engine, and only the reading permission of what starts it", async () => {
    const m = machine();
    expect(await main(["run", "page"], m.mac)).toBe(0);
    expect(m.at("claude-manager install")).toBe(-1);
    expect(m.calls.filter((c) => c.includes("INSERT")).join()).toMatch(/INSERT OR IGNORE .*VALUES \('kTCCServiceAccessibility','\/opt\/hca\/hosted-compute-agent',1,[^()]*CAST\(strftime\('%s','now'\) AS INTEGER\)\);$/);
    expect(m.file("summary")).toContain("Passed.");
  });

  test("is red when it checked nothing", async () => {
    for (const [page, why] of [
      [{ code: 0, out: "", err: "not checked: the screen is locked\n 1 pass" }, "nothing was measured: not checked: the screen is locked"],
      [{ code: 0, out: "", err: " 0 pass\n 40 skip" }, "nothing was measured"],
      [{ code: 1, out: "", err: "error: expect(received)\n 0 pass" }, "the page test ended with 1: error: expect(received)"],
    ] as [Ran, string][]) {
      const m = machine({ page });
      expect(await main(["run", "page"], m.mac)).toBe(1);
      expect(m.text()).toContain(`::error::page: ${why}`);
    }
  });

  test("is still there under the name it is asked for by", async () => {
    expect((await Bun.file(join(ROOT, "test/desktop.helper.test.ts")).text()).match(/test\("a real page of WebKit/g)).toHaveLength(1);
  });
});

describe("which jobs", () => {
  const ALL = ["panels", "page", "web", "behind-1", "behind-2", "behind-3", "front-1", "front-2", "front-3", "voice"];

  test("all without the line, else those it names", () => {
    expect(planned("ci: try\n\nCo-Authored-By: x")).toEqual({ jobs: ALL, install: false, update: false });
    expect(planned("ci: try\n\nDesktop-Jobs: web, panels panels\n")).toEqual({ jobs: ["panels", "web"], install: false, update: false });
    expect(planned("Desktop-Jobs: front")).toEqual({ jobs: ["front-1", "front-2", "front-3"], install: false, update: false });
    expect(() => planned("Desktop-Jobs:")).toThrow("names no job at all; the jobs are panels");
  });

  test("the install and the update trial run only when they are named, alone or beside others", async () => {
    for (const [trailer, output] of [
      ["Desktop-Jobs: install", "jobs=[]\ninstall=true\nupdate=false\n"],
      ["Desktop-Jobs: update", "jobs=[]\ninstall=false\nupdate=true\n"],
      ["Desktop-Jobs: panels install update", 'jobs=["panels"]\ninstall=true\nupdate=true\n'],
      ["Desktop-Jobs: panels", 'jobs=["panels"]\ninstall=false\nupdate=false\n'],
      ["No-Line: install update", `jobs=${JSON.stringify(ALL)}\ninstall=false\nupdate=false\n`],
    ] as const) {
      const m = machine({ message: `x\n\n${trailer}` });
      expect(await main(["plan"], m.mac)).toBe(0);
      expect(m.file("output")).toBe(output);
    }
    const empty = machine({ message: "x\n\nDesktop-Jobs:" });
    expect(await main(["plan"], empty.mac)).toBe(1); // as before: the plan is red, so no job runs
    expect(empty.file("output")).toBe("");
  });

  test("an unknown name fails with the list", async () => {
    const m = machine({ message: "x\n\nDesktop-Jobs: panels pannels" });
    expect(await main(["plan"], m.mac)).toBe(1);
    expect(m.said).toEqual(['Desktop-Jobs names no job "pannels"; the jobs are panels, page, web, behind, front, voice, install, update.']);
    expect(m.file("output")).toBe("");
    const run = machine();
    expect(await main(["run", "front"], run.mac)).toBe(1);
    expect(run.text()).toBe(`There is no job "front"; the jobs are ${ALL.join(", ")}.`);
  });

  test("the plan goes to the matrix as JSON", async () => {
    const m = machine({ message: "x\n\nDesktop-Jobs: page" });
    expect(await main(["plan"], m.mac)).toBe(0);
    expect(m.file("output")).toBe('jobs=["page"]\ninstall=false\nupdate=false\n');
  });

  test("every scene that is asked for is there", () => {
    for (const { sweep } of Object.values(JOBS)) {
      const only = sweep?.[sweep.indexOf("--only") + 1];
      if (sweep?.includes("--only")) for (const id of only!.split(",")) expect(SCENES.map((s) => s.id)).toContain(id);
    }
    expect(jobOf("behind-3").sweep).toEqual([]);
  });
});

test("a report without results says why", () => expect(report("web", [], "install: no `x`")).toBe("### web\n\n**Failed:** `install: no 'x'`\n\n"));

test("the workflow runs only when asked for, may only read, and never stops at the first red job", async () => {
  const text = await Bun.file(join(ROOT, ".github/workflows/desktop.yml")).text();
  const flow = Bun.YAML.parse(text) as { on: object; permissions: object; jobs: { sweep: { "runs-on": string; "timeout-minutes": number; strategy: object; steps: Record<string, unknown>[] } } };
  expect(flow.on).toEqual({ push: { branches: ["ci/desktop-**"] }, workflow_dispatch: null });
  expect(flow.permissions).toEqual({ contents: "read" });
  expect(text).not.toContain("secrets.");
  const { sweep } = flow.jobs;
  expect(sweep["runs-on"]).toBe("macos-15");
  expect(sweep.strategy).toMatchObject({ "fail-fast": false, "max-parallel": 5 });
  const work = sweep.steps.find((s) => String(s.run).includes("desktop.ci.ts run"))!;
  expect(work["timeout-minutes"] as number).toBeLessThan(sweep["timeout-minutes"]);
  expect(sweep.steps.at(-1)).toMatchObject({ if: "always()", with: { "retention-days": 7, path: "${{ runner.temp }}/desktop-ci" } });
  expect(sweep.steps.some((s) => String(s.run).includes("build:desktop"))).toBe(false); // the committed helper is what is tested
});

test("the workflow's install job: only when named, on three systems, its evidence always kept; the sweep is skipped when nothing of it is asked", async () => {
  interface Job { if: string; needs: string; "runs-on": string; "timeout-minutes": number; permissions?: object; strategy: object; steps: Record<string, unknown>[]; outputs: object }
  const { jobs } = Bun.YAML.parse(await Bun.file(join(ROOT, ".github/workflows/desktop.yml")).text()) as { jobs: Record<"plan" | "sweep" | "install", Job> };
  expect(jobs.plan.outputs).toEqual({ jobs: "${{ steps.plan.outputs.jobs }}", install: "${{ steps.plan.outputs.install }}", update: "${{ steps.plan.outputs.update }}" });
  expect(jobs.sweep.if).toBe("needs.plan.outputs.jobs != '[]'");
  const { install } = jobs;
  expect(install).toMatchObject({ if: "needs.plan.outputs.install == 'true'", needs: "plan", "runs-on": "${{ matrix.os }}", "timeout-minutes": 40 });
  expect(install.strategy).toEqual({ "fail-fast": false, matrix: { os: ["ubuntu-latest", "macos-15", "windows-latest"] } });
  expect(install.permissions).toBeUndefined(); // the workflow's own: contents, read
  const trial = install.steps.findIndex((s) => s.run === "bun scripts/install.ci.ts"), container = install.steps.findIndex((s) => String(s.run).includes("ci.linux.smoke.sh debian:12"));
  expect(install.steps[container]).toMatchObject({ if: "runner.os == 'Linux'" });
  expect(container).toBeLessThan(trial);
  expect(install.steps[trial]!["timeout-minutes"] as number).toBeLessThan(40);
  expect(install.steps.at(-1)).toMatchObject({ if: "always()", with: { name: "install-${{ matrix.os }}", path: "${{ runner.temp }}/install-ci" } });
});

import { describe, expect, test } from "bun:test";
import { classify, type ClassifyContext } from "../src/machine/orphans.ts";
import { listProcesses, MAX_COMMAND_CHARS, parseEtime, parsePs, truncateCommand } from "../src/machine/process.scan.ts";

// test-only fixtures: ps -axo pid=,ppid=,etime=,rss=,pcpu=,command= on macOS and Linux
const REPO = "/work/claude-manager";
const MAC = `
    1     0 12-03:04:05   9000   0.1 /sbin/launchd
  100     1       05:00  50000   0.0 -zsh
  200   100       00:10 120000   0.5 bun test
  201   100       02:00  80000   0.1 /usr/local/bin/bun ${REPO}/src/cli.ts dashboard --port 5757
  300     1    1-02:00:00  90000   0.0 /Users/me/.bun/bin/claude-manager dashboard --port 5800
  400     1       45:00 300000   2.0 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --remote-debugging-port=9222 --user-data-dir=/tmp/qa
  401   400       45:00 100000   0.0 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper --type=renderer --headless
  500     1    03:00:00 200000   0.0 /Users/me/.local/share/claude/versions/2.1.0 --resume
  501   100       10:00 400000   1.0 claude
  600     1       01:00  40000   0.0 bun --hot ${REPO}/src/server.ts
  601     1       01:00  40000   0.0 bun --hot /elsewhere/other/app.ts
  602   100       01:00  40000   0.0 bun ${REPO}/src/watch.ts
`;
const LINUX = `
    1     0    10-00:00:01  4000  0.0 /sbin/init
 2000     1          31:00 250000  0.1 /usr/bin/chromium --headless --remote-debugging-port=9333 about:blank
 2001  2100          00:20 250000  0.1 chromium --headless=new --remote-debugging-port=0
 2002  2100          35:00 250000  0.1 chromium --headless --remote-debugging-port=9444
 2100     1       02:00:00   5000  0.0 node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js
 2200   999          00:05  70000  0.0 bun ${REPO}/src/x.ts
`;
const CTX: ClassifyContext = { selfPid: 200, selfPpid: 100, roots: [REPO] };
const kinds = (text: string, ctx = CTX) => classify(parsePs(text), ctx).orphans.map((o) => `${o.kind}:${o.pid}`).sort();

describe("parseEtime", () => {
  test("accepts mm:ss, hh:mm:ss and dd-hh:mm:ss", () => {
    expect(parseEtime("00:10")).toBe(10);
    expect(parseEtime("05:00")).toBe(300);
    expect(parseEtime("03:00:00")).toBe(10_800);
    expect(parseEtime("1-02:00:00")).toBe(93_600);
    expect(parseEtime("12-03:04:05")).toBe(12 * 86_400 + 3 * 3600 + 4 * 60 + 5);
  });
  test("rejects anything else", () => {
    for (const bad of ["", "10", "a:b", "1-10", "1:2:3:4", "-5:00"]) expect(parseEtime(bad)).toBeNull();
  });
});

describe("parsePs", () => {
  test("reads macOS and Linux rows and skips blank or broken lines", () => {
    const mac = parsePs(MAC + "garbage line\n 9 9 bad 1 1 x\n");
    expect(mac).toHaveLength(12);
    expect(mac[2]).toMatchObject({ pid: 200, ppid: 100, ageSec: 10, rssKb: 120000, cpu: 0.5, command: "bun test" });
    expect(parsePs(LINUX)).toHaveLength(6);
  });
  test("accepts a decimal comma in pcpu", () => {
    expect(parsePs("1 0 00:01 10 1,5 x")[0]?.cpu).toBe(1.5);
  });
  test("truncates long commands", () => {
    const long = `bun ${"a".repeat(1000)}`;
    const [p] = parsePs(`1 0 00:01 10 0.0 ${long}`);
    expect(p!.command).toHaveLength(MAX_COMMAND_CHARS);
    expect(p!.command.endsWith("…")).toBe(true);
    expect(truncateCommand("short")).toBe("short");
  });
});

describe("classify", () => {
  test("macOS: dashboards, chrome, bun orphans; self, parent and live-parent processes are left alone", () => {
    expect(kinds(MAC)).toEqual([
      "bun-orphan:600",
      "chrome-headless:400",
      "dashboard:201", // live parent, not our pid: reported
      "dashboard:300",
    ]);
  });
  test("our own dashboard and its parent are never reported", () => {
    expect(kinds(MAC, { ...CTX, selfPid: 201, selfPpid: 100 })).not.toContain("dashboard:201");
    expect(kinds(MAC, { ...CTX, selfPid: 999, selfPpid: 300 })).not.toContain("dashboard:300");
  });
  test("extracts the port and keeps raw args out of label and hint", () => {
    const { orphans } = classify(parsePs(MAC), CTX);
    const d = orphans.find((o) => o.pid === 300)!;
    expect(d).toMatchObject({ kind: "dashboard", port: 5800, label: "claude-manager dashboard :5800", hint: "kill 300", rssMb: 88 });
    const live = orphans.find((o) => o.pid === 201)!;
    expect(live.hint).toContain("terminal that started it");
    expect(live.hint).toContain("kill 201");
    const c = orphans.find((o) => o.pid === 400)!;
    expect(c).toMatchObject({ port: 9222, label: "QA browser left over :9222" /* its profile is /tmp/qa */, ageSec: 2700 });
    expect(JSON.stringify(orphans)).not.toContain("user-data-dir");
  });
  test("chrome helper processes are not flagged", () => {
    expect(kinds(MAC).some((k) => k.endsWith(":401"))).toBe(false);
  });
  test("Linux chrome: parent gone or older than the threshold; young child of a live parent is fine", () => {
    const chrome = (ctx = CTX) => kinds(LINUX, ctx).filter((k) => k.startsWith("chrome"));
    expect(chrome()).toEqual(["chrome-headless:2000", "chrome-headless:2002"]);
    expect(chrome({ ...CTX, chromeMaxAgeSec: 3600 })).toEqual(["chrome-headless:2000"]);
  });
  test("an old headless Chrome whose parent still runs gets no kill hint (as on the Machine page); an orphaned one does", () => {
    const hint = (pid: number) => classify(parsePs(LINUX), CTX).orphans.find((o) => o.pid === pid)?.hint;
    expect(hint(2002)).toBe("Its parent (pid 2100) still runs; stop that instead");
    expect(hint(2002)).not.toContain("kill");
    expect(hint(2000)).toBe("kill 2000");
  });
  test("bun is flagged only inside our roots and only with the parent gone", () => {
    expect(kinds(MAC)).not.toContain("bun-orphan:601"); // other project
    expect(kinds(MAC)).not.toContain("bun-orphan:602"); // parent alive
    expect(kinds(MAC, { ...CTX, roots: [] })).not.toContain("bun-orphan:600"); // no roots: never unsure-flag
  });
  test("a bun whose ppid is missing from the list counts as parent gone", () => {
    expect(kinds(LINUX)).toContain("bun-orphan:2200");
  });
  test("Claude Code processes are counted, never flagged", () => {
    const r = classify(parsePs(MAC), CTX);
    expect(r.claude).toEqual({ count: 2, rssMb: Math.round(600000 / 1024) });
    expect(r.orphans.some((o) => o.pid === 500 || o.pid === 501)).toBe(false);
    expect(classify(parsePs(LINUX), CTX).claude.count).toBe(1);
  });
  test("totals sum the orphans and the biggest comes first", () => {
    const r = classify(parsePs(MAC), CTX);
    const left = r.orphans.filter((o) => o.status === "leftover");
    expect(r.totals).toEqual({ orphans: 3, orphanRssMb: left.reduce((s, o) => s + o.rssMb, 0) });
    expect(r.orphans[0]!.pid).toBe(400);
  });
  test("a dashboard with a live parent is running, not a leftover, and not counted", () => {
    const { orphans, totals } = classify(parsePs(MAC), CTX);
    expect(orphans.find((o) => o.pid === 201)).toMatchObject({ kind: "dashboard", status: "running" });
    expect(orphans.find((o) => o.pid === 300)!.status).toBe("leftover");
    expect(totals.orphans).toBe(orphans.length - 1);
    expect(totals.orphanRssMb).toBe(orphans.filter((o) => o.pid !== 201).reduce((s, o) => s + o.rssMb, 0));
  });
  test("a dashboard whose ppid is missing from the list is a leftover", () => {
    const r = classify(parsePs(`500 777 01:00 1024 0.0 bun ${REPO}/src/cli.ts dashboard`), CTX);
    expect(r.orphans[0]).toMatchObject({ kind: "dashboard", status: "leftover" });
  });
  test("detects dashboards started with relative, absolute and run forms of src/cli.ts", () => {
    const text = `
 10     1 01:00 1024 0.0 bun src/cli.ts dashboard --port 5759
 11     1 01:00 1024 0.0 bun run src/cli.ts dashboard
 12     1 01:00 1024 0.0 bun ${REPO}/src/cli.ts dashboard
 13     1 01:00 1024 0.0 bun ./src/cli.ts dashboard
 14     1 01:00 1024 0.0 bun other-src/cli.ts dashboard
 15     1 01:00 1024 0.0 bun src/cli.ts doctor
`;
    expect(kinds(text, { ...CTX, selfPid: 999 })).toEqual(["dashboard:10", "dashboard:11", "dashboard:12", "dashboard:13"]);
    expect(classify(parsePs(text), { ...CTX, selfPid: 999 }).orphans.find((o) => o.pid === 10)!.port).toBe(5759);
  });
  test("a sibling checkout does not match the root, but a path inside it does", () => {
    const text = `
 20     1 01:00 1024 0.0 bun ${REPO}-2/src/x.ts
 21     1 01:00 1024 0.0 bun ${REPO}/src/x.ts
 22     1 01:00 1024 0.0 bun ${REPO}
`;
    expect(kinds(text)).toEqual(["bun-orphan:21", "bun-orphan:22"]);
  });
  test("empty and unrelated listings report nothing", () => {
    expect(classify([], CTX)).toEqual({ orphans: [], claude: { count: 0, rssMb: 0 }, totals: { orphans: 0, orphanRssMb: 0 } });
  });
});

describe("listProcesses", () => {
  test("windows is unsupported without running anything", async () => {
    expect(await listProcesses("win32")).toEqual({ supported: false, procs: [] });
  });
});

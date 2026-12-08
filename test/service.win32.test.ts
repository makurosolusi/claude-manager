import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { CREATE_HINT, dashboardScript, parseTaskState, renderTaskXml, taskXmlPath, win32Platform, windowsUserId, winEnv } from "../src/service/service.win32.ts";
import { CliError } from "../src/cli.error.ts";
import { removeServiceIfInstalled, restartServiceIfInstalled, serviceOp, serviceStatus } from "../src/service/service.manager.ts";
import { fakeDeps, seedLiveBinary } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const ARGS = ["C:\\Users\\a b\\.claude-manager\\bin\\claude-manager.exe", "dashboard"]; // test-only
const LOG = "C:\\Users\\a b\\.claude-manager\\logs\\daemon.log"; // test-only
const decode = (xml: string) => Buffer.from(/-EncodedCommand ([A-Za-z0-9+/=]+)/.exec(xml)![1]!, "base64").toString("utf16le");
/** The task operations in a recorded call list: the schtasks verb, or "wait" for the stop poll (status queries left out). */
const ops = (calls: string[]) => calls.filter((c) => c.startsWith("schtasks") || c.includes("still running")).map((c) => (c.startsWith("schtasks") ? c.split(" ")[1]! : "wait"));
const STATE = (s: string) => ({ code: 0, stdout: `${s}\r\n`, stderr: "" });
// Every call the fake answers: the state query reads `status`, anything else succeeds.
function deps(status = { code: 1, stdout: "", stderr: "no task" }) {
  const { deps: d, fake } = fakeDeps({ platform: "win32", user: "me" });
  d.run = async (argv) => {
    fake.calls.push(argv.join(" "));
    return argv.some((a) => a.includes("Get-ScheduledTask")) ? status : { code: 0, stdout: "", stderr: "" };
  };
  return { d, fake };
}

describe("task XML", () => {
  test("logon trigger, interactive token, restart on failure, no time limit, no battery stop", () => {
    const xml = renderTaskXml("PC\\me", { LANG: "en" }, ARGS, LOG);
    for (const s of [
      "<Priority>5</Priority>",
      "<LogonTrigger><Enabled>true</Enabled><UserId>PC\\me</UserId></LogonTrigger>",
      "<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>",
      "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
      "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
      "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
      "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
      "<RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>",
      "-WindowStyle Hidden",
    ]) expect(xml).toContain(s);
  });

  test("XML-escapes the user and the encoded script carries the paths with spaces", () => {
    const xml = renderTaskXml("D&M\\o'<x>", { LANG: "en" }, ARGS, LOG);
    expect(xml).toContain("<UserId>D&amp;M\\o&apos;&lt;x&gt;</UserId>");
    expect(decode(xml)).toContain(`"${ARGS[0]}" "dashboard" < NUL >> "${LOG}" 2>&1`);
  });

  test("script: environment is set, no window, the exit code decides whether to start again", () => {
    const s = dashboardScript({ CLAUDE_MANAGER_SUPERVISED: "1", LANG: "it's" }, ARGS, LOG);
    expect(s).toContain("$env:CLAUDE_MANAGER_SUPERVISED = '1'");
    expect(s).toContain("$env:LANG = 'it''s'");
    expect(s).toContain("$si.CreateNoWindow = $true");
    expect(s).toContain("if ($p.ExitCode -eq 0) { exit 0 }");
  });

  test("script supervises: kill-on-close job the script joins before starting anything, throttle, burst cap, log rotation before each start", () => {
    const s = dashboardScript({}, ARGS, LOG);
    expect(s).toContain("LimitFlags = 0x2000");
    expect(s).toContain("SetInformationJobObject(job, 9,");
    const self = "[CmJob]::Assign($job, [System.Diagnostics.Process]::GetCurrentProcess().Handle)";
    expect(s.split("[CmJob]::Assign(").length - 1).toBe(1); // the script only: a per-child assign would race the child's own children
    expect(s.indexOf("[CmJob]::Create()")).toBeLessThan(s.indexOf(self));
    expect(s.indexOf(self)).toBeLessThan(s.indexOf("[System.Diagnostics.Process]::Start($si)"));
    expect(s).toContain("if ($starts.Count -ge 5) { exit 1 }");
    expect(s).toContain("TotalSeconds -gt 120");
    expect(s).toContain("Start-Sleep -Seconds 5");
    expect(s).toContain(`Length -gt ${5 * 1024 * 1024}`);
    expect(s.indexOf("Move-Item")).toBeLessThan(s.indexOf("Process]::Start"));
    expect(s.indexOf("Add-Type -TypeDefinition @'\n")).toBeGreaterThan(0);
    expect(s).toContain("\n'@\n");
  });

  test("a quote, % or line break in a path is refused", () => {
    for (const bad of ['C:\\a"b\\cm.exe', "C:\\%TEMP%\\cm.exe", "C:\\a\nb\\cm.exe"]) expect(() => dashboardScript({}, [bad, "dashboard"], LOG)).toThrow("refusing to write the task");
    expect(() => dashboardScript({}, ARGS, 'C:\\l"og')).toThrow("refusing");
  });

  test("the unit environment has no PATH, no secrets, and the supervised marker", () => {
    const env = winEnv({ PATH: "C:\\x", HOME: "C:\\h", ANTHROPIC_API_KEY: "sk-test-only" }); // test-only
    expect(env).toEqual({ HOME: "C:\\h", CLAUDE_MANAGER_SUPERVISED: "1" });
  });

  test("windowsUserId joins the domain when there is one", () => {
    expect(windowsUserId("me", { USERDOMAIN: "PC" })).toBe("PC\\me");
    expect(windowsUserId("me", {})).toBe("me");
  });
});

describe("status", () => {
  test("Running → running; Ready, a missing task or a failed query → not running", () => {
    expect(parseTaskState(STATE("Running"))).toEqual({ running: true });
    expect(parseTaskState(STATE("Ready"))).toEqual({ running: false });
    expect(parseTaskState({ code: 1, stdout: "Running", stderr: "" })).toEqual({ running: false });
  });
});

describe("plans", () => {
  const sub = (steps: { argv: string[] }[]) => steps.map((x) => (x.argv[0] === "schtasks.exe" ? x.argv[1] : "wait"));
  test("from a terminal: install ends the task, waits, registers the file, runs it", () => {
    const plan = win32Platform("PC\\me").install();
    expect(plan.write!.encoding).toBe("utf16le");
    expect(plan.write!.content.startsWith("\uFEFF<?xml")).toBe(true);
    expect(sub(plan.post)).toEqual(["/End", "wait", "/Create", "/Run"]);
    expect(plan.post[2]!.argv).toEqual(["schtasks.exe", "/Create", "/TN", "claude-manager", "/XML", taskXmlPath(), "/F"]);
    expect(plan.post[2]!.hint).toBe(CREATE_HINT);
    expect(plan.post[0]!.mayFail).toBe(true);
    expect(plan.exit).toBeUndefined();
  });
  test("from a terminal: start, stop, restart, uninstall", () => {
    const p = win32Platform("PC\\me");
    expect(sub(p.start().post)).toEqual(["/Run"]);
    expect(sub(p.stop().post)).toEqual(["/End"]);
    expect(sub(p.restart().post)).toEqual(["/End", "wait", "/Run"]);
    const un = p.uninstall();
    expect(un.remove).toBe(taskXmlPath());
    expect(sub(un.post)).toEqual(["/End", "wait", "/Delete"]);
  });
  test("the wait step polls Get-ScheduledTask for about 10 s and fails when the task keeps running", () => {
    const argv = win32Platform("PC\\me").restart().post[1]!.argv;
    expect(argv[0]).toBe("powershell.exe");
    expect(argv.at(-1)).toContain("-ne 'Running'");
    expect(argv.at(-1)).toContain("$i -lt 20");
    expect(argv.at(-1)).toContain("exit 1");
  });
  test("inside the dashboard: never /End its own task; restart and stop are exits, install and uninstall edit the task in place", () => {
    const p = win32Platform("PC\\me", true);
    expect(p.restart()).toMatchObject({ post: [], exit: 75 });
    expect(p.stop()).toMatchObject({ post: [], exit: 0 });
    expect(sub(p.install().post)).toEqual(["/Create"]);
    expect(p.install().exit).toBe(75);
    expect(sub(p.uninstall().post)).toEqual(["/Delete"]);
    expect(p.uninstall().exit).toBe(0);
    for (const plan of [p.install(), p.uninstall(), p.restart(), p.stop(), p.start()]) expect(sub(plan.post)).not.toContain("/End");
  });
});

describe("through the manager (fake runner, no real schtasks)", () => {
  test("status is not-installed before install, and spawns nothing (PowerShell is slow to start)", async () => {
    const { d, fake } = deps();
    const s = await serviceStatus(d);
    expect(fake.calls).toEqual([]);
    expect(s).toMatchObject({ supported: true, platform: "win32", installed: false, running: false });
    expect(s.message).toBeUndefined();
  });

  test("install writes the XML in UTF-16 and registers it; restart and uninstall follow", async () => {
    seedLiveBinary();
    const { d, fake } = deps(STATE("Running"));
    const st = await serviceOp("install", PORT, d);
    expect(st).toMatchObject({ installed: true, running: true, unitPath: taskXmlPath() });
    const bytes = readFileSync(taskXmlPath());
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xfe]);
    expect(bytes.toString("utf16le")).toContain("<LogonType>InteractiveToken</LogonType>");
    expect(ops(fake.calls)).toEqual(["/End", "wait", "/Create", "/Run"]);

    fake.calls.length = 0;
    expect(await restartServiceIfInstalled(d)).toBe(true);
    expect(ops(fake.calls)).toEqual(["/End", "wait", "/Run"]);

    fake.calls.length = 0;
    expect(await removeServiceIfInstalled(d)).toBe(true);
    expect(existsSync(taskXmlPath())).toBe(false);
    expect(ops(fake.calls)).toEqual(["/End", "wait", "/Delete"]);
  });

  test("a supervised dashboard registers in place and exits 75; uninstall deletes first and exits 0; nothing is detached", async () => {
    seedLiveBinary();
    const { d, fake } = deps(STATE("Running"));
    await serviceOp("install", PORT, d);
    d.supervised = true;
    fake.calls.length = 0;
    const st = await serviceOp("install", PORT, d);
    expect(st).toMatchObject({ running: true });
    expect(fake.calls.filter((c) => c.startsWith("schtasks")).map((c) => c.split(" ")[1])).toEqual(["/Create"]);
    expect(fake.exits).toEqual([75]);
    fake.calls.length = 0;
    await serviceOp("restart", PORT, d);
    expect(fake.calls.some((c) => c.startsWith("schtasks"))).toBe(false);
    await serviceOp("uninstall", PORT, d);
    expect(fake.calls.filter((c) => c.startsWith("schtasks")).map((c) => c.split(" ")[1])).toEqual(["/Delete"]);
    expect(existsSync(taskXmlPath())).toBe(false);
    expect(fake.exits).toEqual([75, 75, 0]);
    expect(fake.detached).toEqual([]);
  });

  test("a failed /Create explains the cause", async () => {
    seedLiveBinary();
    const { d } = deps();
    d.run = async (argv) => (argv[1] === "/Create" ? { code: 1, stdout: "", stderr: "ERROR: Access is denied." } : { code: 0, stdout: "", stderr: "" });
    const err = await serviceOp("install", PORT, d).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as Error).message).toContain("Access is denied");
    expect((err as Error).message).toContain("Prohibit New Task Creation");
  });

  test("start before install is a not_found error", async () => {
    await expect(serviceOp("start", PORT, deps().d)).rejects.toThrow("not installed");
  });
});

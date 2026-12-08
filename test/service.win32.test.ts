import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dashboardScript, detachScript, parseTaskState, renderTaskXml, taskXmlPath, win32Platform, windowsUserId, winEnv } from "../src/service/service.win32.ts";
import { removeServiceIfInstalled, restartServiceIfInstalled, serviceOp, serviceStatus } from "../src/service/service.manager.ts";
import { fakeDeps, seedLiveBinary } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const ARGS = ["C:\\Users\\a b\\.claude-manager\\bin\\claude-manager.exe", "dashboard"]; // test-only
const LOG = "C:\\Users\\a b\\.claude-manager\\logs\\daemon.log"; // test-only
const decode = (xml: string) => Buffer.from(/-EncodedCommand ([A-Za-z0-9+/=]+)/.exec(xml)![1]!, "base64").toString("utf16le");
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

  test("script: environment is set, the window is not created, the exit code is passed on", () => {
    const s = dashboardScript({ CLAUDE_MANAGER_SUPERVISED: "1", LANG: "it's" }, ARGS, LOG);
    expect(s).toContain("$env:CLAUDE_MANAGER_SUPERVISED = '1'");
    expect(s).toContain("$env:LANG = 'it''s'");
    expect(s).toContain("$si.CreateNoWindow = $true");
    expect(s).toContain("exit $p.ExitCode");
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
  const p = win32Platform("PC\\me");
  test("install writes UTF-16 XML, then end, create /F from the file, run", () => {
    const plan = p.install();
    expect(plan.write!.encoding).toBe("utf16le");
    expect(plan.write!.content.startsWith("\uFEFF<?xml")).toBe(true);
    expect(plan.post.map((s) => s.argv.slice(0, 3).join(" "))).toEqual(["schtasks.exe /End /TN", "schtasks.exe /Create /TN", "schtasks.exe /Run /TN"]);
    expect(plan.post[1]!.argv).toEqual(["schtasks.exe", "/Create", "/TN", "claude-manager", "/XML", taskXmlPath(), "/F"]);
    expect(plan.post[0]!.mayFail).toBe(true);
  });
  test("start, stop, restart, uninstall", () => {
    expect(p.start().post.map((s) => s.argv[1])).toEqual(["/Run"]);
    expect(p.stop().post.map((s) => s.argv[1])).toEqual(["/End"]);
    expect(p.restart().post.map((s) => s.argv[1])).toEqual(["/End", "/Run"]);
    const un = p.uninstall();
    expect(un.remove).toBe(taskXmlPath());
    expect(un.post.map((s) => s.argv[1])).toEqual(["/End", "/Delete"]);
    expect(un.post.every((s) => s.mayFail)).toBe(true);
  });
  test("detached steps become one PowerShell script that waits first and logs", () => {
    const s = detachScript(p.restart().post, LOG);
    expect(s).toBe(`Start-Sleep -Seconds 1; & 'schtasks.exe' '/End' '/TN' 'claude-manager' *>> '${LOG}'; & 'schtasks.exe' '/Run' '/TN' 'claude-manager' *>> '${LOG}'`);
  });
});

describe("through the manager (fake runner, no real schtasks)", () => {
  test("status is not-installed before install", async () => {
    const s = await serviceStatus(deps().d);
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
    expect(fake.calls.filter((c) => c.startsWith("schtasks")).map((c) => c.split(" ")[1])).toEqual(["/End", "/Create", "/Run"]);

    fake.calls.length = 0;
    expect(await restartServiceIfInstalled(d)).toBe(true);
    expect(fake.calls).toEqual(["schtasks.exe /End /TN claude-manager", "schtasks.exe /Run /TN claude-manager"]);

    fake.calls.length = 0;
    expect(await removeServiceIfInstalled(d)).toBe(true);
    expect(existsSync(taskXmlPath())).toBe(false);
    expect(fake.calls).toEqual(["schtasks.exe /End /TN claude-manager", "schtasks.exe /Delete /TN claude-manager /F"]);
  });

  test("a supervised dashboard hands the steps to the detached shell", async () => {
    seedLiveBinary();
    const { d, fake } = deps(STATE("Running"));
    await serviceOp("install", PORT, d);
    d.supervised = true;
    fake.calls.length = 0;
    await serviceOp("restart", PORT, d);
    expect(fake.calls.some((c) => c.startsWith("schtasks"))).toBe(false);
    expect(fakeDetached(fake)).toEqual(["/End", "/Run"]);
  });

  test("start before install is a not_found error", async () => {
    await expect(serviceOp("start", PORT, deps().d)).rejects.toThrow("not installed");
  });
});

const fakeDetached = (fake: { detached: { argv: string[] }[][] }) => fake.detached[0]!.map((s) => s.argv[1]);

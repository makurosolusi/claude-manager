import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runService } from "../src/commands/service.command.ts";
import { restartDashboardOrDefer } from "../src/server/dashboard.update.ts";
import { readTcc, refreshStaleService, removeServiceIfInstalled, rotateServiceLog, restartServiceIfInstalled, serviceOp, serviceStatus, tccUpdateNote } from "../src/service/service.manager.ts";
import { darwinPlatform, parseLaunchctlPrint, parseSystemctlShow } from "../src/service/service.platform.ts";
import { plistPath, renderPlist, renderUnit, serviceEnv, systemdUnitPath, unitWithClaudeDirs } from "../src/service/service.units.ts";
import { fakeDeps, LAUNCHCTL_RUNNING, LAUNCHCTL_STOPPED, seedLiveBinary, SYSTEMCTL_RUNNING, SYSTEMCTL_STOPPED } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const PORT = 5757;
const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
const SECRET_ENV = { PATH: "/usr/bin", HOME: "/h", USER: "u", LANG: "en_US.UTF-8", TMPDIR: "/t", CLAUDE_MANAGER_HOME: "/h/.cm", ANTHROPIC_API_KEY: "sk-test-only", GITHUB_TOKEN: "ghp_test_only", AWS_SECRET_ACCESS_KEY: "x" }; // test-only

// launchd/systemd units with POSIX PATHs; the Windows task is in service.win32.test.ts.
const unix = posixOnly("launchd and systemd units; the Windows task is in service.win32.test.ts");

unix.describe("unit rendering", () => {
  test("env is whitelisted and marks the process supervised", () => {
    expect(serviceEnv(SECRET_ENV)).toEqual({ PATH: "/usr/bin:/h/.local/bin:/h/.claude/local:/opt/homebrew/bin:/usr/local/bin", HOME: "/h", USER: "u", LANG: "en_US.UTF-8", TMPDIR: "/t", CLAUDE_MANAGER_HOME: "/h/.cm", CLAUDE_MANAGER_SUPERVISED: "1" });
  });

  test("per-session variables never reach the unit; config ones do", () => {
    const env = serviceEnv({ HOME: "/h", CLAUDE_MANAGER_HOST_SESSION: "s1", CLAUDE_MANAGER_BRAIN_RUN: "1", CLAUDE_MANAGER_ONESHOT: "1", CLAUDE_MANAGER_CLAUDE_BIN: "/b/claude" }); // test-only
    expect(env).toEqual({ HOME: "/h", PATH: "/h/.local/bin:/h/.claude/local:/opt/homebrew/bin:/usr/local/bin", CLAUDE_MANAGER_CLAUDE_BIN: "/b/claude", CLAUDE_MANAGER_SUPERVISED: "1" });
  });

  test("plist: label, live binary dashboard, keepalive on failure, throttle, log, no secrets", () => {
    const xml = renderPlist(serviceEnv(SECRET_ENV), ["/h/.cm/bin/claude-manager", "dashboard"], "/h/.cm/logs/daemon.log");
    expect(xml).toContain("<key>Label</key><string>dev.claude-manager.dashboard</string>");
    expect(xml).toContain("<array><string>/h/.cm/bin/claude-manager</string><string>dashboard</string></array>");
    expect(xml).toContain("<key>RunAtLoad</key><true/>");
    expect(xml).toContain("<dict><key>SuccessfulExit</key><false/></dict>");
    expect(xml).toContain("<key>ThrottleInterval</key><integer>10</integer>");
    expect(xml.split("<key>ProcessType</key>")).toHaveLength(2); // once
    expect(xml).toContain("<integer>10</integer>\n  <key>ProcessType</key><string>Interactive</string>\n");
    expect(xml).toContain("<key>StandardOutPath</key><string>/h/.cm/logs/daemon.log</string>");
    expect(xml).toContain("<key>StandardErrorPath</key><string>/h/.cm/logs/daemon.log</string>");
    expect(xml).toContain("<key>CLAUDE_MANAGER_SUPERVISED</key><string>1</string>");
    for (const s of ["sk-test-only", "ghp_test_only", "ANTHROPIC_API_KEY", "AWS_SECRET"]) expect(xml).not.toContain(s);
  });

  test("plist escapes XML", () => {
    expect(renderPlist({ PATH: "a&b<c>" }, ["x"], "l")).toContain("<string>a&amp;b&lt;c&gt;</string>");
  });

  test("systemd unit: restart on failure, KillMode=process, append log, default.target, no secrets", () => {
    const unit = renderUnit(serviceEnv(SECRET_ENV), ["/h/.cm/bin/claude-manager", "dashboard"], "/h/.cm/logs/daemon.log");
    expect(unit).toContain('ExecStart="/h/.cm/bin/claude-manager" "dashboard"');
    expect(unit).toContain("Restart=on-failure\nKillMode=process");
    expect(unit).toContain("StandardOutput=append:/h/.cm/logs/daemon.log\nStandardError=append:/h/.cm/logs/daemon.log");
    expect(unit).toContain("WantedBy=default.target");
    expect(unit).toContain('Environment="CLAUDE_MANAGER_SUPERVISED=1"');
    for (const s of ["sk-test-only", "ghp_test_only", "ANTHROPIC_API_KEY"]) expect(unit).not.toContain(s);
  });

  test("systemd quoting doubles % and escapes quotes; $ doubles in ExecStart only; % doubles in the log path", () => {
    expect(renderUnit({ LANG: 'a%b"c' }, ["x"], "l")).toContain('Environment="LANG=a%%b\\"c"');
    const unit = renderUnit({ LANG: "a$b" }, ["/h/$x/cm", "dashboard"], "/h/100%/daemon.log");
    expect(unit).toContain('ExecStart="/h/$$x/cm" "dashboard"');
    expect(unit).toContain('Environment="LANG=a$b"');
    expect(unit).toContain("StandardOutput=append:/h/100%%/daemon.log");
  });

  test("systemd unit refuses a newline anywhere", () => {
    expect(() => renderUnit({ LANG: "a\nExecStartPre=/bin/evil" }, ["x"], "l")).toThrow("newline");
    expect(() => renderUnit({}, ["x\ny"], "l")).toThrow("newline");
    expect(() => renderUnit({}, ["x"], "l\nExecStartPre=/bin/evil")).toThrow("newline");
  });

  test("restart storms are bounded: RestartSec and a start limit", () => {
    const unit = renderUnit({}, ["x"], "l");
    expect(unit).toContain("[Unit]\nDescription=claude-manager dashboard\nStartLimitIntervalSec=300\nStartLimitBurst=5\n");
    expect(unit).toContain("RestartSec=10");
  });
});

describe("daemon.log rotation", () => {
  test("over the limit: copied to .1 (replacing the old one) and truncated; under it: left alone", () => {
    const log = join(ctx.home, "rot", "daemon.log");
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(`${log}.1`, "older");
    writeFileSync(log, "x".repeat(20));
    expect(rotateServiceLog(log, 50, "linux")).toBe(false);
    expect(readFileSync(log, "utf8")).toHaveLength(20);
    writeFileSync(log, "y".repeat(60));
    expect(rotateServiceLog(log, 50, "linux")).toBe(true);
    expect(readFileSync(log, "utf8")).toBe("");
    expect(readFileSync(`${log}.1`, "utf8")).toBe("y".repeat(60));
    expect(rotateServiceLog(join(ctx.home, "rot", "missing.log"), 50, "linux")).toBe(false);
  });

  test("on Windows it does nothing: the task's script rotates the log", () => {
    const log = join(ctx.home, "rot", "daemon.log");
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "y".repeat(60));
    expect(rotateServiceLog(log, 50, "win32")).toBe(false);
    expect(readFileSync(log, "utf8")).toBe("y".repeat(60));
    expect(existsSync(`${log}.1`)).toBe(false);
  });
});

describe("status parsing", () => {
  test("launchctl print", () => {
    expect(parseLaunchctlPrint(ok(LAUNCHCTL_RUNNING))).toEqual({ running: true, pid: 4242 });
    expect(parseLaunchctlPrint(ok(LAUNCHCTL_STOPPED))).toEqual({ running: false });
    expect(parseLaunchctlPrint({ code: 113, stdout: "", stderr: "Could not find service" })).toEqual({ running: false });
  });

  test("systemctl show", () => {
    expect(parseSystemctlShow(ok(SYSTEMCTL_RUNNING))).toEqual({ running: true, pid: 777 });
    expect(parseSystemctlShow(ok(SYSTEMCTL_STOPPED))).toEqual({ running: false });
  });

  test("status reports installed, running, pid and paths", async () => {
    const { deps } = fakeDeps({ status: ok(LAUNCHCTL_RUNNING) });
    mkdirSync(dirname(plistPath()), { recursive: true });
    writeFileSync(plistPath(), "x");
    expect(await serviceStatus(deps)).toEqual({ supported: true, platform: "darwin", installed: true, running: true, pid: 4242, logPath: join(ctx.app, "logs", "daemon.log"), unitPath: plistPath() });
  });

  test("linux status mentions linger when it is off", async () => {
    const { deps } = fakeDeps({ platform: "linux", status: ok(SYSTEMCTL_RUNNING) });
    mkdirSync(dirname(systemdUnitPath()), { recursive: true });
    writeFileSync(systemdUnitPath(), "x");
    expect((await serviceStatus(deps)).message).toContain("loginctl enable-linger tester");
  });

  test("status reports no Documents state of its own on macOS", async () => {
    const { deps } = fakeDeps({ status: ok(LAUNCHCTL_RUNNING) });
    mkdirSync(dirname(plistPath()), { recursive: true });
    writeFileSync(plistPath(), "x");
    const s = await serviceStatus(deps);
    expect(s.tccBlocked ?? s.tccPending).toBeUndefined(); // the dashboard no longer probes ~/Documents; the host measures it
    expect(readTcc()).toBeNull();
  });

  test("the update note names Documents access on darwin only", () => {
    expect(tccUpdateNote("darwin")).toContain("may ask again for access to your Documents folder");
    expect(tccUpdateNote("linux")).toBeNull();
  });
});

describe("operations (fake runner)", () => {
  /** The one step that loads the plist afresh, as the fake records it. */
  const loadCall = () => darwinPlatform(501).install().post.map((s) => s.argv.join(" "));

  test("darwin install writes the plist and loads it", async () => {
    seedLiveBinary();
    const { deps, fake } = fakeDeps();
    const s = await serviceOp("install", PORT, deps);
    expect(readFileSync(plistPath(), "utf8")).toContain("dev.claude-manager.dashboard");
    expect(fake.calls.filter((c) => !c.startsWith("launchctl print "))).toEqual(loadCall());
    expect(s.installed).toBe(true);
  });

  test("install refuses without the live binary", async () => {
    const { deps } = fakeDeps();
    await expect(serviceOp("install", PORT, deps)).rejects.toThrow("live binary");
  });

  test("install refuses while a dashboard started by hand holds the port", async () => {
    seedLiveBinary();
    const { deps } = fakeDeps({ portBusy: async () => true });
    await expect(serviceOp("install", PORT, deps)).rejects.toThrow(`a dashboard started by hand is already on port ${PORT}. Stop it first`);
    expect(existsSync(plistPath())).toBe(false);
  });

  test("restart and uninstall on darwin", async () => {
    seedLiveBinary();
    const { deps, fake } = fakeDeps();
    await serviceOp("install", PORT, deps);
    fake.calls.length = 0;
    await serviceOp("restart", PORT, deps);
    expect(fake.calls).toContain("launchctl kickstart -k gui/501/dev.claude-manager.dashboard");
    fake.calls.length = 0;
    expect((await serviceOp("uninstall", PORT, deps)).installed).toBe(false);
    expect(fake.calls).toContain("launchctl bootout gui/501/dev.claude-manager.dashboard");
    expect(existsSync(plistPath())).toBe(false);
  });

  test("linux install, restart, uninstall", async () => {
    seedLiveBinary();
    const { deps, fake } = fakeDeps({ platform: "linux" });
    const run = async (op: "install" | "restart" | "uninstall") => {
      fake.calls.length = 0;
      await serviceOp(op, PORT, deps);
      return fake.calls.filter((c) => !c.includes(" show "));
    };
    const ctl = "systemctl --user";
    expect(await run("install")).toEqual([`${ctl} daemon-reload`, `${ctl} enable claude-manager.service`, `${ctl} reset-failed claude-manager.service`, `${ctl} restart claude-manager.service`]);
    expect(readFileSync(systemdUnitPath(), "utf8")).toContain("KillMode=process");
    expect(await run("restart")).toEqual([`${ctl} reset-failed claude-manager.service`, `${ctl} restart claude-manager.service`]);
    expect(await run("uninstall")).toEqual([`${ctl} disable claude-manager.service`, `${ctl} stop claude-manager.service`, `${ctl} daemon-reload`]);
    expect(existsSync(systemdUnitPath())).toBe(false);
  });

  test("a failed supervisor call is an error with its output", async () => {
    seedLiveBinary();
    const { deps } = fakeDeps({ run: async (argv) => (argv[0] === "/bin/sh" ? { code: 1, stdout: "", stderr: "Bootstrap failed: 5: Input/output error\n" } : { code: 1, stdout: "", stderr: "" }) });
    await expect(serviceOp("install", PORT, deps)).rejects.toThrow(`The dashboard did not start; the reason is in ${join(ctx.app, "logs", "daemon.log")}.\nBootstrap failed: 5: Input/output error`);
  });

  test("restart of an uninstalled service is not found", async () => {
    const { deps } = fakeDeps();
    await expect(serviceOp("restart", PORT, deps)).rejects.toThrow("not installed");
  });

  test("under the supervisor, supervisor calls go to a detached shell", async () => {
    seedLiveBinary();
    const { deps, fake } = fakeDeps({ supervised: true, status: ok(LAUNCHCTL_RUNNING) });
    const s = await serviceOp("install", PORT, deps);
    expect(fake.detached).toHaveLength(1);
    expect(fake.detached[0]).toEqual(darwinPlatform(501).install().post);
    expect(s).toMatchObject({ installed: true, running: true });
    expect(s.pid).toBeUndefined();
    expect(await serviceOp("uninstall", PORT, deps)).toMatchObject({ installed: false, running: false });
  });

  test("install/update and uninstall hooks act only when the service is installed", async () => {
    const { deps, fake } = fakeDeps();
    expect(await restartServiceIfInstalled(deps)).toBe(false);
    expect(await removeServiceIfInstalled(deps)).toBe(false);
    expect(fake.calls).toEqual([]);
    seedLiveBinary();
    await serviceOp("install", PORT, deps);
    fake.calls.length = 0;
    expect(await restartServiceIfInstalled(deps)).toBe(true);
    expect(fake.calls.at(-2)).toBe("launchctl kickstart -k gui/501/dev.claude-manager.dashboard");
    expect(fake.calls.at(-1)).toStartWith("/bin/sh -c ");
    expect(await removeServiceIfInstalled(deps)).toBe(true);
    expect(existsSync(plistPath())).toBe(false);
  });

  test("the supervised dashboard's restart hands the same steps, in the same order, to the detached shell", async () => {
    seedLiveBinary();
    await serviceOp("install", PORT, fakeDeps().deps);
    const { deps, fake } = fakeDeps({ supervised: true });
    expect(await restartServiceIfInstalled(deps)).toBe(true);
    expect(fake.detached).toEqual([darwinPlatform(501).restart().post]);
    expect(fake.detached[0]!.map((s) => s.argv[1])).toEqual(["bootstrap", "kickstart", "-c"]);
  });

  test("a dashboard that will not start: one sentence with the log, an error for restart, not for install", async () => {
    seedLiveBinary();
    await serviceOp("install", PORT, fakeDeps().deps);
    const { deps } = fakeDeps({ run: async (argv) => ({ code: argv[0] === "/bin/sh" ? 1 : 0, stdout: "", stderr: "" }) });
    const sentence = `The dashboard did not come back after the restart; the reason is in ${join(ctx.app, "logs", "daemon.log")}.`;
    expect(((await serviceOp("restart", PORT, deps).catch((e: unknown) => e)) as Error).message).toBe(sentence);
    const err = spyOn(console, "error").mockImplementation(() => {});
    const d = { openShells: async () => 0, restart: () => restartServiceIfInstalled(deps), mark: () => {} };
    expect(await restartDashboardOrDefer(null, d)).toEqual({ serviceRestarted: false, openShells: 0 });
    expect(err.mock.calls).toEqual([[sentence]]);
    err.mockRestore();
  });
});

// The script the restart ends with, run by a real sh against a stand-in launchctl (first on PATH; `sleep` returns at once).
// The uid is one no Mac has, so even a wrong PATH could not reach a real job.
unix.describe("after a restart the job is checked", () => {
  /** `state` is what the job is at first; `script` is shell run by each `print`, `bootstrap` and `kickstart`. */
  async function ensure(state: "up" | "down" | "gone", on: { print?: string; bootstrap?: string; kickstart?: string } = {}) {
    const dir = join(ctx.home, `ensure-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "state"), state);
    const fake = `#!/bin/sh
cd '${dir}'
[ "$1" = print ] || echo "$1" >> calls
case "$1" in
  print) ${on.print ?? ":"}
    case $(cat state) in gone) exit 113 ;; up) printf '\\tstate = running\\n\\tpid = 7\\n' ;; *) printf '\\tstate = spawn scheduled\\n' ;; esac ;;
  bootout) echo gone > state ;;
  bootstrap) echo down > state; ${on.bootstrap ?? ":"} ;;
  kickstart) ${on.kickstart ?? ":"} ;;
esac
`;
    writeFileSync(join(dir, "launchctl"), fake, { mode: 0o755 });
    writeFileSync(join(dir, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
    const step = darwinPlatform(999999).restart().post.at(-1)!;
    const p = Bun.spawn(step.argv, { env: { PATH: `${dir}:/usr/bin:/bin` }, stdout: "pipe", stderr: "pipe" });
    const [stderr, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
    const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [];
    return { code, stderr: stderr.trim(), calls, failure: step.failure };
  }

  test("running: nothing is touched", async () => {
    expect(await ensure("up")).toMatchObject({ code: 0, calls: [] });
  });

  test("launchd's delayed respawn after the signing kill is waited for, not reloaded", async () => {
    expect(await ensure("down", { print: "echo x >> polls; [ $(wc -l < polls) -ge 18 ] && echo up > state" })).toMatchObject({ code: 0, calls: [] });
  });

  test("not loaded: loaded afresh at once", async () => {
    expect(await ensure("gone", { bootstrap: "echo up > state" })).toMatchObject({ code: 0, calls: ["bootout", "bootstrap", "kickstart"] });
  });

  test("loaded but never running: loaded afresh once, then it runs", async () => {
    expect(await ensure("down", { kickstart: "echo up > state" })).toMatchObject({ code: 0, calls: ["bootout", "bootstrap", "kickstart"] });
  });

  test("cannot start at all: one reload, then the sentence", async () => {
    const r = await ensure("down");
    expect(r).toMatchObject({ code: 1, calls: ["bootout", "bootstrap", "kickstart"] });
    expect(r.stderr).toBe(r.failure!);
  });
});

// The script that loads a plist, run by a real sh with a real `sleep` against a stand-in launchctl, first on PATH.
unix.describe("loading the job afresh waits for the old one", () => {
  /** A job that is running; bootout ends it only 2 s later. `bootstrap` is the shell its bootstrap runs; `second` is how long the script's `sleep 1` takes. */
  async function load(bootstrap: string, second?: number) {
    const dir = join(ctx.home, `load-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "state"), "old");
    if (second) writeFileSync(join(dir, "sleep"), `#!/bin/sh\nexec /bin/sleep ${second}\n`, { mode: 0o755 });
    writeFileSync(join(dir, "launchctl"), `#!/bin/sh
cd '${dir}'
[ "$1" = print ] || echo "$1 $(cat state)" >> calls
case "$1" in
  print) case $(cat state) in gone) exit 113 ;; old) printf '\\tstate = running\\n\\tpid = 7\\n' ;; new) printf '\\tstate = running\\n\\tpid = 8\\n' ;; esac ;;
  bootout) (/bin/sleep 2; echo gone > state) >/dev/null 2>&1 & ;;
  bootstrap) ${bootstrap} ;;
esac
`, { mode: 0o755 });
    const run = async (argv: string[]) => {
      const p = Bun.spawn(argv[0] === "launchctl" ? [join(dir, "launchctl"), ...argv.slice(1)] : argv, { env: { PATH: `${dir}:/usr/bin:/bin` }, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { code, stdout, stderr };
    };
    seedLiveBinary();
    const { deps } = fakeDeps({ uid: 999999, run }); // a uid no Mac has
    const error = await serviceOp("install", PORT, deps).then(() => null, (e: unknown) => (e as Error).message);
    return { error, calls: readFileSync(join(dir, "calls"), "utf8").trim().split("\n") };
  }

  test("bootstrap only after the old job is gone, and the new process is the one waited for", async () => {
    const r = await load(`[ "$(cat state)" = gone ] || { echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; }; echo new > state`);
    expect(r).toEqual({ error: null, calls: ["bootout old", "bootstrap gone", "kickstart new"] });
  }, 15_000);

  test("a bootstrap refused for a moment is tried again", async () => {
    const r = await load("echo x >> tries; [ $(wc -l < tries) -gt 2 ] || { echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; }; echo new > state");
    expect(r).toEqual({ error: null, calls: ["bootout old", "bootstrap gone", "bootstrap gone", "bootstrap gone", "kickstart new"] });
  }, 15_000);

  test("a bootstrap that is always refused fails, with our sentence and launchctl's once", async () => {
    const r = await load("echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5", 0.2);
    expect(r.calls).toEqual(["bootout old", ...Array(15).fill("bootstrap gone")]); // never a kickstart of what is not loaded
    expect(r.error).toContain(`Bootstrap failed: 5: Input/output error\nThe dashboard did not start; the reason is in ${join(ctx.app, "logs", "daemon.log")}.`);
    expect(r.error!.split("Bootstrap failed")).toHaveLength(2);
  }, 30_000);
});

unix.describe("Claude Code's folders on the service PATH", () => {
  test("the plist names ~/.local/bin and the other install folders even when none exists yet", () => {
    const xml = renderPlist(serviceEnv({ PATH: "/usr/bin:/bin", HOME: "/h" }), ["/b", "dashboard"], "/l"); // test-only: a GUI app's bare PATH
    expect(xml).toContain("<key>PATH</key><string>/usr/bin:/bin:/h/.local/bin:/h/.claude/local:/opt/homebrew/bin:/usr/local/bin</string>");
    expect(unitWithClaudeDirs(xml, { HOME: "/h" })).toBeNull();
  });

  test("an old unit keeps its own env and PATH; only the missing folders are appended, once", () => {
    const own = { PATH: "/o/bin:/opt/homebrew/bin", HOME: "/h", CLAUDE_MANAGER_HOME: "/h/cm & co", CLAUDE_MANAGER_CLAUDE_BIN: "/x/claude" }; // test-only
    const old = renderPlist(own, ["/b", "dashboard"], "/l");
    const fixed = unitWithClaudeDirs(old, { HOME: "/h" })!;
    expect(fixed).toBe(old.replace("<string>/o/bin:/opt/homebrew/bin</string>", "<string>/o/bin:/opt/homebrew/bin:/h/.local/bin:/h/.claude/local:/usr/local/bin</string>"));
    expect(fixed).toContain("<key>CLAUDE_MANAGER_HOME</key><string>/h/cm &amp; co</string>");
    expect(fixed).toContain("<key>CLAUDE_MANAGER_CLAUDE_BIN</key><string>/x/claude</string>");
    expect(unitWithClaudeDirs(fixed, { HOME: "/h" })).toBeNull();
    const noPath = renderPlist({ HOME: "/h" }, ["/b", "dashboard"], "/l");
    expect(unitWithClaudeDirs(noPath, { HOME: "/h" })).toContain("<key>PATH</key><string>/h/.local/bin:/h/.claude/local:/opt/homebrew/bin:/usr/local/bin</string>");
    const unit = renderUnit({ PATH: "/o/bin", HOME: "/h", CLAUDE_MANAGER_HOME: "/h/100%" }, ["/b", "dashboard"], "/l");
    const fixedUnit = unitWithClaudeDirs(unit, { HOME: "/h" })!;
    expect(fixedUnit).toContain('Environment="PATH=/o/bin:/h/.local/bin:/h/.claude/local:/opt/homebrew/bin:/usr/local/bin"');
    expect(fixedUnit).toContain('Environment="CLAUDE_MANAGER_HOME=/h/100%%"');
    expect(unitWithClaudeDirs(fixedUnit, { HOME: "/h" })).toBeNull();
  });

  test("setup repair patches and reloads a stale plist once, keeping its custom env, and leaves a current one alone", async () => {
    const { deps, fake } = fakeDeps();
    expect(await refreshStaleService(deps)).toBe(false); // not installed
    mkdirSync(dirname(plistPath()), { recursive: true });
    writeFileSync(plistPath(), renderPlist({ PATH: "/usr/bin:/bin", HOME: process.env.HOME!, CLAUDE_MANAGER_HOME: "/custom/cm" }, ["/b", "dashboard"], "/l")); // written by 3.12.1
    expect(await refreshStaleService(deps)).toBe("folders");
    expect(fake.calls).toEqual(darwinPlatform(501).install().post.map((s) => s.argv.join(" ")));
    const text = readFileSync(plistPath(), "utf8");
    expect(text).toContain(`<string>/usr/bin:/bin:${join(process.env.HOME!, ".local", "bin")}:`);
    expect(text).toContain("<key>CLAUDE_MANAGER_HOME</key><string>/custom/cm</string>");
    expect(text).toContain("<array><string>/b</string><string>dashboard</string></array>");
    fake.calls.length = 0;
    expect(await refreshStaleService(deps)).toBe(false);
    expect(fake.calls).toEqual([]);
  });
});

describe("command", () => {
  test("an unsupported platform points to the dashboard command and exits non-zero", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    const { deps, fake } = fakeDeps({ platform: "freebsd" });
    expect(await runService(["install"], deps)).toBe(1);
    expect(err.mock.calls[0]![0]).toContain("claude-manager dashboard");
    expect(fake.calls).toEqual([]);
    err.mockRestore();
  });

  test("status --json prints the API shape", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const { deps } = fakeDeps({ status: ok(LAUNCHCTL_STOPPED) });
    expect(await runService(["status", "--json"], deps)).toBe(0);
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({ supported: true, installed: false, running: false });
    log.mockRestore();
  });
});

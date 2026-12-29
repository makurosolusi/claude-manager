import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Caller } from "../src/control/control.caller.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { setControl } from "../src/browser/browser.control.ts";
import { listProfiles } from "../src/browser/browser.profiles.ts";
import { readSession, readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { runBrowser, browserCommand } from "../src/commands/browser.command.ts";
import { agentBrowserPath } from "../src/browser/browser.paths.ts";
import { AGENT_BROWSER_PIN } from "../src/browser/browser.pin.ts";
import { runInstall } from "../src/commands/browser.command.profiles.ts";
import { writeFakeAb } from "./browser/fake.ab.helper.ts";
import { runLogin } from "../src/commands/browser.command.login.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

let rig: Rig;
let site: PageServer;
let said: string[];
let errs: string[];
beforeEach(async () => {
  rig = makeRig();
  site = await start();
  said = [];
  errs = [];
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

const ioFor = (who = caller()): BrowserIo => ({ deps: rig.deps, caller: who, out: (t) => void said.push(t), err: (t) => void errs.push(t) });
const run = (args: string[], who = caller()) => runBrowser(args, ioFor(who));
/** The owner in a terminal: not an agent, same id as the test agent so the session ids match. */
const owner = { agent: false, id: "abcdef123456", by: "cli" };
const page = () => `${site.url}/account`;

describe("browser install --with-deps", () => {
  const withFakeBin = () => {
    const path = agentBrowserPath(AGENT_BROWSER_PIN.version);
    mkdirSync(dirname(path), { recursive: true });
    return writeFakeAb().install(path, AGENT_BROWSER_PIN.version);
  };
  const installIo = (who: Caller = owner) => ioFor(who);

  test("runs the pinned binary's install --with-deps once on Linux and says so", async () => {
    const bin = withFakeBin();
    const ran: string[] = [];
    expect(await runInstall(installIo(), ["--with-deps"], { platform: "linux", runWithDeps: async (b) => (ran.push(b), 0) })).toBe(0);
    expect(ran).toEqual([bin]);
    expect(said.join("\n")).toContain("system libraries are installed");
  });

  test("a failure (no root, no sudo) is an error that says to ask an admin and names the command", async () => {
    const bin = withFakeBin();
    const p = runInstall(installIo(), ["--with-deps"], { platform: "linux", runWithDeps: async () => 1 });
    await expect(p).rejects.toThrow("ask an admin");
    await expect(p).rejects.toThrow(`${bin} install --with-deps`);
  });

  test("without the flag nothing system-wide runs; on macOS and for an agent it is refused; an unknown option is an error", async () => {
    withFakeBin();
    let ran = 0;
    const runWithDeps = async () => (ran++, 0);
    expect(await runInstall(installIo(), [], { platform: "linux", runWithDeps })).toBe(0);
    await expect(runInstall(installIo(), ["--with-deps"], { platform: "darwin", runWithDeps })).rejects.toThrow("only Linux");
    await expect(runInstall(installIo(caller()), ["--with-deps"], { platform: "linux", runWithDeps })).rejects.toThrow("owner-only");
    await expect(runInstall(installIo(), ["--all"], { platform: "linux", runWithDeps })).rejects.toThrow('unknown option "--all"');
    expect(ran).toBe(0);
  });

  test("passing install through (--json install --with-deps) is refused for everyone and audited", async () => {
    withFakeBin();
    for (const who of [caller(), owner]) {
      await expect(runBrowser(["--json", "install", "--with-deps"], ioFor(who))).rejects.toThrow("not passed on");
    }
    const denies = readFileSync(policyAuditFilePath(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.decision === "deny");
    expect(denies.map((l) => l.detail.command)).toEqual(["install blocked denied", "install blocked denied"]);
  });

  test("the usage names the flag", async () => {
    await run(["--help"]);
    expect(said.join("\n")).toContain("browser install [--with-deps]");
  });
});

describe("browser command", () => {
  test("--help and no args print the usage; the command is registered", async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (t: string) => void lines.push(t);
    try {
      expect(await runBrowser(["--help"])).toBe(0);
      expect(await runBrowser([])).toBe(0);
    } finally {
      console.log = log;
    }
    expect(lines[0]).toContain("Usage: claude-manager browser <verb>");
    expect(lines).toHaveLength(2);
    expect(commands.find((c) => c.name === "browser")).toBe(browserCommand);
  });

  test("open prints the session id and refuses file: and javascript: URLs", async () => {
    expect(await run(["open", page(), "--profile", "admin", "--task", "read"])).toBe(0);
    expect(said[0]).toContain("opened b-abcdef12-1");
    expect(readSession("b-abcdef12-1")?.owner.task).toBe("read");
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)"]) {
      await expect(run(["open", bad])).rejects.toThrow(/only http and https/);
    }
    expect(readSessions()).toHaveLength(1);
  });

  test("a verb without --session runs in the caller's only session", async () => {
    await run(["open", page()]);
    said.length = 0;
    expect(await run(["get", "url"])).toBe(0);
    const last = rig.fake.calls().filter((c) => c.argv.includes("url")).at(-1)!;
    expect(last.argv).toContain("b-abcdef12-1");
    expect(said.join("")).toContain("/account");
  });

  const openTimes = async (n: number) => {
    for (let i = 0; i < n; i++) await run(["open", `${page()}?token=abc#x`]);
    for (let i = 1; i <= n; i++) updateSession(`b-abcdef12-${i}`, (s) => void (s.createdAt = i));
  };
  const refusal = (args: string[]) => run(args).then(() => "", (e: Error) => e.message);
  const where = () => `${new URL(site.url).host}/account`;
  const several = (wayOut: string) => `Several browsers are open here, some may be another helper's: b-abcdef12-2 (${where()}), b-abcdef12-1 (${where()}). Name yours: ${wayOut}.`;

  test("with several open no verb picks one: both are named and agent-browser is not called", async () => {
    await openTimes(2);
    const before = rig.fake.calls().length;
    const verbs = [["snapshot"], ["click", "#go"], ["shot"], ["qc"], ["wait"], ["wait", "--text", "Saved"], ["scroll", "down", "--slow"], ["record"], ["downloads"], ["needs-you", "a CAPTCHA"]];
    expect(await Promise.all(verbs.map(refusal))).toEqual(verbs.map(() => several("--session <id>")));
    expect(rig.fake.calls()).toHaveLength(before);
    expect(await run(["snapshot", "--session", "b-abcdef12-1"])).toBe(0);
    expect(rig.fake.calls().at(-1)!.argv).toContain("b-abcdef12-1");
  });

  test("close without an id closes none of several; by id only that one", async () => {
    await openTimes(2);
    expect(await refusal(["close"])).toBe(several("browser close <id>"));
    expect(readSessions()).toHaveLength(2);
    expect(await run(["close", "b-abcdef12-1"])).toBe(0);
    expect(readSessions().map((s) => s.id)).toEqual(["b-abcdef12-2"]);
  });

  test("an attached owner's browser makes a verb ambiguous, while close takes the caller's own", async () => {
    await openTimes(2);
    updateSession("b-abcdef12-2", (s) => void Object.assign(s, { owner: { ...s.owner, callerId: null }, startedBy: "owner", attached: { callerId: "abcdef123456" } }));
    expect(await refusal(["snapshot"])).toBe(several("--session <id>"));
    expect(await run(["close"])).toBe(0);
    expect(readSessions().map((s) => s.id)).toEqual(["b-abcdef12-2"]);
  });

  test("of seven open, the five newest are named and the rest counted", async () => {
    await openTimes(7);
    const text = await refusal(["snapshot"]);
    expect([...text.matchAll(/b-abcdef12-\d/g)].map((m) => m[0])).toEqual([7, 6, 5, 4, 3].map((n) => `b-abcdef12-${n}`));
    expect(text).toContain(" and 2 more. Name yours: --session <id>.");
  });

  test("another caller's session is not the default, and no session is a plain error", async () => {
    await run(["open", page()], caller("someoneelse1"));
    await expect(run(["snapshot"])).rejects.toThrow(/no open browser/);
  });

  test("an unknown verb is passed through to agent-browser", async () => {
    await run(["open", page()]);
    expect(await run(["click", "#go", "--session", "b-abcdef12-1"])).toBe(0);
    expect(rig.fake.clicks("b-abcdef12-1")).toEqual(["#go"]);
  });

  test("exits 75 with the exact paused text while the owner has control, read-only verbs still run", async () => {
    await run(["open", page()]);
    await setControl("b-abcdef12-1", "owner", "cli");
    errs.length = 0;
    expect(await run(["click", "#go"])).toBe(75);
    expect(errs).toEqual(["Owner has control of b-abcdef12-1. Run `claude-manager browser wait`, then snapshot again."]);
    expect(rig.fake.clicks("b-abcdef12-1")).toEqual([]);
    expect(await run(["snapshot"])).toBe(0);
  });

  test("list shows each browser; close --mine closes only the caller's", async () => {
    expect(await run(["list"])).toBe(0);
    expect(said[0]).toBe("No browsers are open.");
    await run(["open", page(), "--profile", "admin", "--task", "read docs", "--agent", "writer"]);
    await run(["open", page()], caller("someoneelse1"));
    said.length = 0;
    await run(["list"]);
    expect(said[0]!.split("\n")).toHaveLength(2);
    expect(said[0]).toMatch(/b-abcdef12-1\s+admin\s+writer\s+agent\s+\S+\/account read docs/);
    said.length = 0;
    expect(await run(["close", "--mine"])).toBe(0);
    expect(said[0]).toBe("closed b-abcdef12-1");
    expect(readSessions().map((s) => s.id)).toEqual(["b-someonee-1"]);
    await expect(run(["close", "b-abcdef12-9"])).rejects.toThrow(/no browser session/);
  });

  test("shot saves a png under browser/shots and prints its path", async () => {
    await run(["open", page()]);
    said.length = 0;
    expect(await run(["shot"])).toBe(0);
    const path = said[0]!.split("\n")[0]!;
    expect(path).toMatch(/browser\/shots\/b-abcdef12-1-.*\.png$/);
    expect(existsSync(path)).toBe(true);
  });

  test("wait returns at once when the agent holds the browser", async () => {
    await run(["open", page()]);
    said.length = 0;
    expect(await run(["wait"])).toBe(0);
    expect(said[0]).toContain("handed b-abcdef12-1 back");
  });
});

describe("browser login", () => {
  test("opens a headed window, waits for it to close, then records lastLoginAt", async () => {
    const done = runLogin(["admin", page(), "--headed"], ioFor(owner), { pollMs: 20 });
    while (!rig.fake.session("b-abcdef12-1") || !readSession("b-abcdef12-1")?.daemonPid) await Bun.sleep(10);
    expect(rig.fake.session("b-abcdef12-1")?.headed).toBe(true);
    expect(listProfiles().find((p) => p.name === "admin")?.lastLoginAt ?? null).toBeNull();
    await rig.fake.run(["--session", "b-abcdef12-1", "close"]);
    expect(await done).toBe(0);
    expect(said[0]).toContain("Log in by hand, then close the window");
    expect(Date.parse(listProfiles().find((p) => p.name === "admin")!.lastLoginAt!)).toBeGreaterThan(0);
    expect(readSessions()).toHaveLength(0);
  });

  test("a window left open is closed after the limit and no login is recorded", async () => {
    await expect(runLogin(["admin", page(), "--headed"], ioFor(owner), { pollMs: 10, maxMs: 80 })).rejects.toThrow(/not closed in time/);
    expect(listProfiles().find((p) => p.name === "admin")?.lastLoginAt ?? null).toBeNull();
    expect(readSessions()).toHaveLength(0);
  });

  test("a bad profile name is refused before anything opens", async () => {
    await expect(runLogin(["Bad Name"], ioFor(owner))).rejects.toThrow(/not a profile name/);
    expect(readSessions()).toHaveLength(0);
  });
});

describe("browser command: who may do what", () => {
  const other = () => caller("someoneelse1");

  test("an agent cannot close, shoot, wait on or drive another agent's browser; the owner can close it", async () => {
    await run(["open", page()], other());
    const id = "b-someonee-1";
    for (const args of [["close", id], ["shot", "--session", id], ["wait", "--session", id], ["click", "#go", "--session", id]]) {
      await expect(run(args)).rejects.toMatchObject({ reason: "conflict", code: "forbidden" });
    }
    expect(readSession(id)).not.toBeNull();
    expect(await runBrowser(["close", id], ioFor(owner))).toBe(0);
    expect(readSession(id)).toBeNull();
  });

  test("login and profiles rm are owner-only", async () => {
    await expect(run(["login", "admin", page()])).rejects.toMatchObject({ code: "forbidden" });
    await expect(run(["profiles", "rm", "admin"])).rejects.toMatchObject({ code: "forbidden" });
    expect(readSessions()).toHaveLength(0);
    expect(await run(["profiles", "note", "admin", "fine"])).toBe(0);
    expect(await runBrowser(["profiles", "rm", "admin"], ioFor(owner))).toBe(0);
  });

  test("passthrough refuses non-http pages in every open form, and stream", async () => {
    await run(["open", page()]);
    const bad = [
      ["open", "file:///etc/passwd"], ["goto", "javascript:alert(1)"], ["navigate", "chrome://settings"], ["open", "data:text/html,x"],
      ["--json", "open", "file:///etc/passwd"], ["--json", "goto", "DATA:text/html,x"], ["tab", "new", "file:///x"], ["--bogus", "x", "open", "file:///x"],
      ["open", "javascript:1/fetch('x')"], ["goto", "data:1/x"], ["goto", "intranet:8080"],
    ];
    for (const args of bad) await expect(run(args)).rejects.toThrow(/only http and https|cannot be checked/);
    for (const sub of ["enable", "status"]) await expect(run(["stream", sub])).rejects.toMatchObject({ code: "forbidden" });
    expect(rig.fake.calls().some((c) => c.argv.includes("file:///etc/passwd") || c.argv.includes("stream") && c.argv.includes("enable"))).toBe(false);
    expect(await run(["open", `${site.url}/account`])).toBe(0);
    // The fake knows no goto verb, so only that the guard let these through (they reached it) is checked.
    await run(["goto", "localhost:3000/x", "--session", "b-abcdef12-1"]);
    await run(["goto", "example.com:8080", "--session", "b-abcdef12-1"]);
    expect(rig.fake.calls().filter((c) => c.argv.includes("goto")).map((c) => c.argv.filter((a) => a !== "--observe").at(-1))).toEqual(["localhost:3000/x", "example.com:8080"]);
  });
});

describe("browser command: Chrome's debugging port is never reachable", () => {
  test("get cdp-url, connect, inspect, dashboard and --cdp are refused before agent-browser runs", async () => {
    await run(["open", page()]);
    const before = rig.fake.calls().length;
    const blocked = [["get", "cdp-url"], ["--json", "get", "cdp-url"], ["connect", "9222"], ["inspect"], ["dashboard", "start"], ["--cdp", "9222", "snapshot"], ["snapshot", "--cdp=9222"], ["--bogus", "x", "get", "cdp-url"]];
    for (const args of blocked) await expect(run(args)).rejects.toThrow(/not available|cannot be checked/);
    expect(rig.fake.calls().length).toBe(before);
    expect(await run(["get", "url"])).toBe(0);
  });
});

describe("browser command: refusals are audited without the page address", () => {
  test("a refused address leaves a deny line with the scheme only", async () => {
    await expect(run(["open", "javascript:1/fetch('sekret-token')"])).rejects.toThrow(/only http and https/);
    await expect(run(["open", "file:///Users/x/.ssh/id?key=sekret-token"])).rejects.toThrow(/only http and https/);
    const text = readFileSync(policyAuditFilePath(), "utf8");
    expect(text).not.toContain("sekret-token");
    const denies = text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.decision === "deny");
    expect(denies.map((l) => l.detail.command)).toEqual(["open scheme:javascript denied", "open scheme:file denied"]);
  });
});

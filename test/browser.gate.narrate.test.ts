import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { execVerb } from "../src/browser/browser.exec.ts";
import { claimNarration, NARRATE_GAP_MS, narrate, narrationLine } from "../src/browser/browser.narrate.ts";
import { narrateStep } from "../src/browser/browser.page.ts";
import { claimSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { browserPageTool } from "../src/mcp/mcp.browser.ts";
import { caller } from "./browser/session.deps";

const rec = (): StoredSession => ({
  id: "b-n-1", owner: { callerId: "c1", agent: "manager", task: "" }, profile: "p", clone: null, streamPort: null, daemonPid: null,
  createdAt: 1, lastBeat: 1, lastAction: "open", url: "a.test/", control: "agent", attention: null, headed: false,
});

describe("narration", () => {
  test("one short line per verb in the owner's language", () => {
    expect(narrationLine("click", "Sign in")).toBe("Saya klik Sign in");
    expect(narrationLine("fill", "")).toBe("Saya isi elemen ini");
    expect(narrationLine("snapshot", "x")).toBeNull();
  });

  test("no slot on a session an agent opened, unless the owner asked through browser_page", () => {
    const s = rec();
    expect(claimNarration(s, 10_000)).toBe(false);
    expect(s.narratedAt).toBeUndefined();
    expect(claimNarration(s, 10_000, true)).toBe(true);
  });

  test("the slot is taken at most once per NARRATE_GAP_MS", () => {
    const s: StoredSession = { ...rec(), startedBy: "owner" };
    expect(claimNarration(s, 10_000)).toBe(true);
    expect(claimNarration(s, 10_000 + NARRATE_GAP_MS - 1)).toBe(false);
    expect(claimNarration(s, 10_000 + NARRATE_GAP_MS)).toBe(true);
  });

  test("speaks only inside a host manager whose voice replies are on; a host error is a warning, not a failure", async () => {
    const calls: HostCall[] = [];
    const warned: string[] = [];
    const deps = (on: boolean, env: Record<string, string> = { [HOST_SESSION_ENV]: "m1" }) => ({
      env, warn: (l: string) => void warned.push(l),
      call: async (req: HostCall) => (calls.push(req), req.verb === "voice.replies" ? { web: { m1: { on, at: 1, by: "owner" } }, ready: true, why: null } : { spoken: true, where: "browser" }),
    });
    await narrate("Saya klik Next", deps(false));
    expect(calls.map((c) => c.verb)).toEqual(["voice.replies"]);
    await narrate("Saya klik Next", deps(true));
    expect(calls.at(-1)).toEqual({ verb: "voice.speak", args: { managerId: "m1", text: "Saya klik Next", webOnly: true } });
    calls.length = 0;
    await narrate("x", deps(true, {}));
    expect(calls).toEqual([]);
    await narrate("x", { env: { [HOST_SESSION_ENV]: "m1" }, warn: (l) => void warned.push(l), call: async () => { throw new Error("host down"); } });
    expect(warned.at(-1)).toContain("host down");
  });
});

describe("execVerb narrates the start of steps, throttled", () => {
  let home: string;
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.CLAUDE_MANAGER_HOME;
    home = mkdtempSync(join(tmpdir(), "bnarr-"));
    process.env.CLAUDE_MANAGER_HOME = home;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });

  const probe = JSON.stringify([{ success: true, result: { x: 1, y: 2, width: 3, height: 4 } }, { success: true, result: { text: "Next" } }]);
  const fakeDeps = (said: string[], now: () => number) => ({
    run: async (argv: string[], stdin?: string) => ({ code: 0, out: argv.includes("batch") && stdin?.includes('"box"') ? probe : "✓ Done", err: "" }),
    now,
    narrate: async (line: string) => void said.push(line),
  }) as unknown as BrowserDeps;
  const open = (extra: Partial<StoredSession> = {}) => claimSession("c1", (i) => ({ ...rec(), ...extra, id: i })).id;

  test("`claude-manager browser` steps on a session an agent opened are silent", async () => {
    const said: string[] = [];
    const deps = fakeDeps(said, () => 1_000_000);
    const id = open();
    await execVerb(id, ["click", "@e1"], caller("c1"), deps);
    await narrateStep(id, "Saya gulir ke bawah", deps);
    expect(said).toEqual([]);
  });

  test("a session the owner took over in the live view and handed back is spoken", async () => {
    const said: string[] = [];
    const id = open({ controlBy: "dashboard:web" });
    await execVerb(id, ["click", "@e1"], caller("c1"), fakeDeps(said, () => 1_000_000));
    expect(said).toEqual(["Saya klik Next"]);
  });

  test("a browser_page step is spoken on the manager's own session", async () => {
    const said: string[] = [];
    open();
    const tool = browserPageTool({ managerId: "c1", call: async () => null }, { deps: () => fakeDeps(said, () => 1_000_000) });
    await tool.handler({ op: "key", key: "Enter" });
    expect(said).toEqual(["Saya tekan Enter"]);
  });

  test("two quick clicks give one line; after the gap the next one speaks", async () => {
    let now = 1_000_000;
    const said: string[] = [];
    const deps = fakeDeps(said, () => now);
    const id = open({ startedBy: "owner", attached: { callerId: "c1", agent: "manager" } });
    await execVerb(id, ["click", "@e1"], caller("c1"), deps);
    now += 1000;
    await execVerb(id, ["click", "@e2"], caller("c1"), deps);
    now += NARRATE_GAP_MS;
    await execVerb(id, ["hover", "@e3"], caller("c1"), deps);
    expect(said).toEqual(["Saya klik Next", "Saya arahkan ke Next"]);
  });
});

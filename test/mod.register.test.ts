import { afterAll, afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import REGISTER_JS from "../src/mod/register.js" with { type: "text" };
import type { ModState } from "../src/mod/mod.state.ts";

// The mod runs inside Claude Code; here it is imported as a fresh ES module per test (its cache is module state)
// and driven with a fake `on` and `$`.
const dir = mkdtempSync(join(tmpdir(), "cm-mod-"));
let n = 0;
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => setSystemTime());

const STATE_PATH = "/state/state.json"; // test-only
const SID = "sess-1"; // test-only
const TIERS = { basic: "claude-haiku-5-5", work: "claude-sonnet-5-5", think: "claude-opus-5-5" };
const DROP = "claude-manager: today's budget is used up. Add +$5 in the dashboard.";

type Hook = (...a: any[]) => any;
interface Mod {
  events: string[];
  matchers: Record<string, unknown>;
  hooks: Record<string, Hook>;
  files: Record<string, string | Error>;
  $: any;
  commands: unknown[];
}

const baseState = (over: Partial<ModState> = {}): ModState => ({ version: 1, routing: "auto", planGuard: true, tiers: TIERS, perManager: {}, ...over });

async function loadMod(state?: ModState | string | Error, opts: { sessionThrows?: boolean } = {}): Promise<Mod> {
  // A new dir per load: Bun's resolver caches a dir's listing, so a second file in the same dir is not found.
  const path = join(mkdtempSync(join(dir, `m${n++}-`)), "register.mjs");
  writeFileSync(path, REGISTER_JS);
  const mod = await import(path);
  const m: Mod = { events: [], matchers: {}, hooks: {}, files: {}, commands: [], $: null };
  if (state !== undefined) m.files[STATE_PATH] = typeof state === "string" || state instanceof Error ? state : JSON.stringify(state);
  m.$ = {
    env: { get: async (k: string) => (k === "CLAUDE_MANAGER_MOD_STATE" ? STATE_PATH : undefined) },
    plugin: { root: "/plugin" },
    fs: {
      read: async (p: string) => {
        const v = m.files[p];
        if (v === undefined) throw Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" });
        if (v instanceof Error) throw v;
        return v;
      },
    },
    session: {
      id: async () => {
        if (opts.sessionThrows) throw new Error("no session");
        return SID;
      },
      model: async () => "claude-opus-5-5",
    },
    command: { register: async (c: unknown) => void m.commands.push(c) },
  };
  mod.register((name: string, a: unknown, b?: Hook) => {
    m.events.push(name);
    if (b) m.matchers[name] = a;
    m.hooks[name] = (b ?? a) as Hook;
  });
  return m;
}

const start = (m: Mod) => m.hooks["session.start"]!(m.$, { cwd: "/p", surface: "cli", isInteractive: false }, async (e: unknown) => e);

async function spawn(m: Mod, e: Record<string, unknown>) {
  let seen: any;
  const ev = { tool_use_id: "t1", prompt: "p", description: "d", provider: { plugin: "engine", tier: "core" }, parentModel: "claude-opus-5-5", background: false, fork: false, ...e };
  await m.hooks["agent.spawn"]!(m.$, ev, async (x: any) => ((seen = x), { model: x.model ?? "inherit", agentId: "a1" }));
  return seen;
}

async function step(m: Mod, e: Record<string, unknown>) {
  const ev = { turnId: "t", index: 0, messageCount: 1, ...e };
  const next = async function* (x: any) {
    yield { kind: "text" };
    return { usage: { model: x.model } };
  };
  const gen = m.hooks["turn.step"]!(m.$, ev, next);
  let r = await gen.next();
  while (!r.done) r = await gen.next();
  return r.value.usage.model as string;
}

async function submit(m: Mod, e: Record<string, unknown> = {}) {
  return m.hooks["prompt.submit"]!(m.$, { text: "hi", wait: false, origin: { kind: "composer" }, ...e }, async (x: any) => ({ text: x.text }));
}

const cm = (m: Mod) => m.hooks["command.run"]!(m.$, { command: "cm", args: "" }, async () => ({ text: "NEXT" }));

describe("registration", () => {
  test("exactly the five events, never tool.check or tool.call", async () => {
    const m = await loadMod();
    expect([...m.events].sort()).toEqual(["agent.spawn", "command.run", "prompt.submit", "session.start", "turn.step"]);
    expect(m.events).not.toContain("tool.check");
    expect(m.events).not.toContain("tool.call");
    expect(m.matchers["command.run"]).toEqual({ command: "cm" });
  });

  test("session.start registers /cm as immediate", async () => {
    const m = await loadMod(baseState());
    await start(m);
    expect(m.commands).toEqual([{ name: "cm", description: expect.any(String), immediate: true }]);
  });
});

describe("agent.spawn routing", () => {
  test("auto: Explore -> basic, general-purpose -> work; named models and custom agents untouched", async () => {
    const m = await loadMod(baseState());
    await start(m);
    expect((await spawn(m, { subagentType: "Explore" })).model).toBe(TIERS.basic);
    expect((await spawn(m, { subagentType: "general-purpose" })).model).toBe(TIERS.work);
    expect((await spawn(m, { subagentType: "Explore", model: "opus" })).model).toBe("opus");
    expect((await spawn(m, { subagentType: "general-purpose", model: "claude-opus-5-5" })).model).toBe("claude-opus-5-5");
    expect((await spawn(m, { subagentType: "mine", provider: { plugin: "user", tier: "user" } })).model).toBeUndefined();
    expect((await spawn(m, { subagentType: "Explore", provider: { plugin: "acme", tier: "user" } })).model).toBeUndefined();
  });

  test("aliases when the state has no tiers", async () => {
    const m = await loadMod({ ...baseState(), tiers: undefined } as unknown as ModState);
    await start(m);
    expect((await spawn(m, { subagentType: "Explore" })).model).toBe("haiku");
    expect((await spawn(m, { subagentType: "general-purpose" })).model).toBe("sonnet");
  });

  test("resumed runs, forks and teammates are never touched", async () => {
    const m = await loadMod(baseState({ routing: "saver" }));
    await start(m);
    expect((await spawn(m, { subagentType: "Explore", resume: { agentId: "a0" } })).model).toBeUndefined();
    expect((await spawn(m, { subagentType: "Explore", fork: true })).model).toBeUndefined();
    expect((await spawn(m, { subagentType: "general-purpose", model: "opus", isTeammate: true })).model).toBe("opus");
  });

  test("saver: upgrades above work become work; per-manager saver does the same", async () => {
    const m = await loadMod(baseState({ routing: "saver" }));
    await start(m);
    expect((await spawn(m, { subagentType: "general-purpose", model: "opus" })).model).toBe(TIERS.work);
    expect((await spawn(m, { subagentType: "Explore", model: "claude-opus-5-5" })).model).toBe(TIERS.work);
    expect((await spawn(m, { subagentType: "Explore", model: "haiku" })).model).toBe("haiku");
    const p = await loadMod(baseState({ perManager: { [SID]: { saver: true } } }));
    await start(p);
    expect((await spawn(p, { subagentType: "general-purpose", model: "opus" })).model).toBe(TIERS.work);
  });

  test("off: pass through", async () => {
    const m = await loadMod(baseState({ routing: "off" }));
    await start(m);
    expect((await spawn(m, { subagentType: "Explore" })).model).toBeUndefined();
  });
});

describe("turn.step plan guard", () => {
  test("pins a main-loop step that asks for another model (the plan-mode Sonnet request)", async () => {
    const m = await loadMod(baseState({ perManager: { [SID]: { model: "haiku" } } }));
    await start(m);
    expect(await step(m, { model: "claude-sonnet-5-5" })).toBe("haiku");
    expect(await step(m, { model: "claude-haiku-5-5" })).toBe("claude-haiku-5-5");
    expect(await step(m, { model: "claude-sonnet-5-5", agentId: "sub1" })).toBe("claude-sonnet-5-5");
  });

  test("no chosen model or planGuard off: unchanged", async () => {
    const a = await loadMod(baseState());
    await start(a);
    expect(await step(a, { model: "claude-sonnet-5-5" })).toBe("claude-sonnet-5-5");
    const b = await loadMod(baseState({ planGuard: false, perManager: { [SID]: { model: "haiku" } } }));
    await start(b);
    expect(await step(b, { model: "claude-sonnet-5-5" })).toBe("claude-sonnet-5-5");
  });

  test("re-reads the state on turn.step at most every 5 s", async () => {
    setSystemTime(new Date("2026-11-29T10:00:00Z"));
    const m = await loadMod(baseState());
    await start(m);
    m.files[STATE_PATH] = JSON.stringify(baseState({ perManager: { [SID]: { model: "haiku" } } }));
    setSystemTime(new Date("2026-11-29T10:00:04Z"));
    expect(await step(m, { model: "claude-sonnet-5-5" })).toBe("claude-sonnet-5-5");
    setSystemTime(new Date("2026-11-29T10:00:05Z"));
    expect(await step(m, { model: "claude-sonnet-5-5" })).toBe("haiku");
  });
});

describe("turn.step and the picker (terminal managers too)", () => {
  test("a picker change reaches a running session within 5 s, and the picker wins over the TUI's own /model", async () => {
    setSystemTime(new Date("2026-11-29T10:00:00Z"));
    const m = await loadMod(baseState({ perManager: { [SID]: { model: TIERS.think } } }));
    await start(m);
    expect(await step(m, { model: TIERS.basic })).toBe(TIERS.think); // the TUI switched to haiku: pinned back
    m.files[STATE_PATH] = JSON.stringify(baseState({ perManager: { [SID]: { model: "sonnet" } } })); // the host wrote the pick
    setSystemTime(new Date("2026-11-29T10:00:05Z"));
    expect(await step(m, { model: TIERS.think })).toBe("sonnet");
    expect(await step(m, { model: TIERS.work })).toBe(TIERS.work); // already on the pick: untouched
  });
});

describe("prompt.submit budget gate", () => {
  test("drops when dropPrompts is set, lets /cm and other sessions through", async () => {
    const m = await loadMod(baseState({ perManager: { [SID]: { dropPrompts: true } } }));
    await start(m);
    expect(await submit(m)).toEqual({ drop: DROP });
    expect(await submit(m, { command: { name: "cm", args: "" } })).toEqual({ text: "hi" });
    const o = await loadMod(baseState({ perManager: { other: { dropPrompts: true } } }));
    await start(o);
    expect(await submit(o)).toEqual({ text: "hi" });
  });
});

describe("/cm", () => {
  test("prints spend, routing, model and triage from state; no account fields", async () => {
    const m = await loadMod({
      ...baseState({ routing: "auto", triage: "shadow", perManager: { [SID]: { model: "sonnet", saver: true, spentTodayUsd: 1.5, limitTodayUsd: 5 } } }),
      spentTodayUsd: 3.2,
      limitTodayUsd: 20,
    });
    await start(m);
    const { text } = await cm(m);
    expect(text).toContain("spend today: $3.20 of $20.00");
    expect(text).toContain("this manager today: $1.50 of $5.00");
    expect(text).toContain("routing: auto (saver forced by budget)");
    expect(text).toContain("model: sonnet");
    expect(text).toContain("triage: shadow");
    for (const bad of [/email/i, /account/i, /organi[sz]ation/i, /@/, /subscription/i, /plan: (pro|max)/i]) expect(text).not.toMatch(bad);
  });

  test("falls back to the session model when none is chosen", async () => {
    const m = await loadMod(baseState());
    await start(m);
    expect((await cm(m)).text).toContain("model: claude-opus-5-5");
  });
});

describe("fail open", () => {
  const cases: [string, ModState | string | Error | undefined][] = [
    ["missing", undefined],
    ["broken JSON", "{not json"],
    ["wrong version", JSON.stringify({ version: 2, routing: "saver", perManager: { [SID]: { dropPrompts: true, model: "haiku" } } })],
    ["read error", new Error("EACCES")],
  ];
  for (const [label, state] of cases) {
    test(`state file ${label}: every hook passes through`, async () => {
      const m = await loadMod(state);
      expect(await start(m)).toEqual({ cwd: "/p", surface: "cli", isInteractive: false });
      expect((await spawn(m, { subagentType: "Explore" })).model).toBeUndefined();
      expect(await step(m, { model: "claude-sonnet-5-5" })).toBe("claude-sonnet-5-5");
      expect(await submit(m)).toEqual({ text: "hi" });
      expect((await cm(m)).text).toContain("no state yet");
    });
  }

  test("$ calls that throw still pass the events through", async () => {
    const m = await loadMod(baseState({ perManager: { [SID]: { dropPrompts: true } } }), { sessionThrows: true });
    m.$.command.register = async () => {
      throw new Error("refused");
    };
    expect(await start(m)).toBeDefined();
    expect(await submit(m)).toEqual({ text: "hi" }); // no session id: no per-manager gate
    m.$.env.get = async () => {
      throw new Error("env gone");
    };
    setSystemTime(new Date(Date.now() + 10_000));
    expect((await spawn(m, { subagentType: "Explore" })).model).toBeUndefined();
    expect(await step(m, { model: "claude-sonnet-5-5" })).toBe("claude-sonnet-5-5");
  });
});

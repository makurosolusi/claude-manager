import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnEntry } from "../src/claude/connections.types.ts";
import { entryFp } from "../src/claude/connection.fingerprint.ts";
import { ownCondensing, routeEnv, withChatWindow } from "../src/gateway/gateway.env.ts";
import { learnFail, limitKey, limitsPath, readLimits, writeLimits } from "../src/gateway/gateway.limits.ts";
import { resetGateway } from "../src/gateway/gateway.server.ts";
import { useTempHome } from "./test.home.ts";

const WINDOW = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";
const openai: ConnEntry = { id: "o1", name: "Proxy", kind: "token", api: "openai", baseUrl: "http://127.0.0.1:9/v1", token: "sk-test-token-0000000001", tokenSetAt: "x" };
const direct: ConnEntry = { id: "a1", name: "Direct", kind: "token", baseUrl: "https://example.test", token: "sk-test-token-0000000002", tokenSetAt: "x" };

const reset = () => rmSync(limitsPath(), { force: true });
beforeEach(reset);
afterEach(() => {
  reset();
  resetGateway();
});

function learn(e: ConnEntry, est: number) {
  const s = readLimits();
  learnFail(s, limitKey(e.id, entryFp(e), "m"), est, Date.now());
  writeLimits(s);
}

test("a routed entry with a learned fail point gets the compact window", () => {
  learn(openai, 180_000);
  expect(routeEnv({}, openai)[WINDOW]).toBe("153000");
});

test("nothing learned: no window is set", () => {
  expect(routeEnv({}, openai)[WINDOW]).toBeUndefined();
});

test("the owner's own value always wins", () => {
  learn(openai, 180_000);
  expect(routeEnv({ [WINDOW]: "500000" }, openai)[WINDOW]).toBe("500000");
});

test("an entry that connects directly is untouched", () => {
  learn(direct, 180_000);
  expect(routeEnv({}, direct)[WINDOW]).toBeUndefined();
});

test("a limit under 100k also tells Claude Code the real size, unless the owner set one", () => {
  learn(openai, 80_000);
  const env = routeEnv({}, openai);
  expect([env[WINDOW], env.CLAUDE_CODE_MAX_CONTEXT_TOKENS]).toEqual(["100000", "68000"]);
  expect(routeEnv({ CLAUDE_CODE_MAX_CONTEXT_TOKENS: "70000" }, openai).CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe("70000");
  expect(routeEnv({ [WINDOW]: "500000" }, openai).CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBeUndefined();
});

describe("the window a chat condenses at", () => {
  const home = useTempHome();
  const log: string[] = [];
  const proj = () => join(home.home, "proj");
  const settings = (scope: string, text: string) => {
    mkdirSync(join(scope, ".claude"), { recursive: true });
    writeFileSync(join(scope, ".claude", "settings.json"), text);
  };
  const windowOf = (env: Record<string, string> = {}, out: Record<string, string> = { ...env }) => withChatWindow(env, out, proj(), (l) => log.push(l))[WINDOW];
  beforeEach(() => {
    log.length = 0;
    mkdirSync(proj(), { recursive: true });
  });

  test("200k by default; a smaller learned limit wins, a larger one doesn't", () => {
    expect(windowOf()).toBe("200000");
    expect(windowOf({}, { [WINDOW]: "153000" })).toBe("153000");
    expect(windowOf({}, { [WINDOW]: "850000" })).toBe("200000");
  });

  const TTL = "CLAUDE_CODE_PROMPT_CACHE_TTL";
  const ttlOf = (env: Record<string, string> = {}) => withChatWindow(env, { ...env }, proj(), (l) => log.push(l))[TTL];

  test("a chat keeps its cache for an hour; helpers are left alone", () => {
    expect(ttlOf()).toBe("1h");
    expect(withChatWindow({}, {}, proj(), (l) => log.push(l)).CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL).toBeUndefined();
    expect(ttlOf({ [WINDOW]: "900000" })).toBe("1h");
  });

  test.each([TTL, "ENABLE_PROMPT_CACHING_1H", "FORCE_PROMPT_CACHING_5M"])("his own %s is left as it is", (name) => {
    expect(ttlOf({ [name]: "5m" })).toBe(name === TTL ? "5m" : undefined);
    settings(home.home, JSON.stringify({ env: { [name]: "1" } }));
    expect(ttlOf()).toBeUndefined();
  });

  test("his promptCacheTtl setting wins; a file that can't be read adds nothing", () => {
    settings(proj(), JSON.stringify({ promptCacheTtl: "5m" }));
    expect(ttlOf()).toBeUndefined();
    settings(proj(), "{ broken");
    expect(ttlOf()).toBeUndefined();
  });

  test("his own variable always wins", () => {
    expect(windowOf({ [WINDOW]: "900000" })).toBe("900000");
    expect(windowOf({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "80" })).toBeUndefined();
  });

  test.each<[string, object]>([
    ["for every model", { autoCompactWindow: 1_000_000 }],
    ["for one model", { modelSettings: { "claude-opus-5-6": { autoCompactWindow: 1_000_000 } } }],
    ["as a variable", { env: { [WINDOW]: "1000000" } }],
  ])("his own setting wins, %s, also over a learned limit", (_n, s) => {
    settings(home.home, JSON.stringify(s));
    expect(windowOf()).toBeUndefined();
    expect(windowOf({}, { [WINDOW]: "153000" })).toBeUndefined();
  });

  test("a project's setting counts too; a file that can't be read adds nothing and says so", () => {
    settings(proj(), JSON.stringify({ autoCompactWindow: 200_000 }));
    expect(windowOf()).toBeUndefined();
    settings(proj(), "{ broken");
    expect(windowOf()).toBeUndefined();
    expect(log.join()).toContain("compact settings");
  });

  test("condensing he turned off is seen in a variable and in a setting", () => {
    expect(ownCondensing({}, proj())).toEqual({ window: false, off: false });
    expect(ownCondensing({ DISABLE_AUTO_COMPACT: "1" }, proj()).off).toBe(true);
    settings(home.home, JSON.stringify({ idleCompaction: false }));
    expect(ownCondensing({}, proj()).off).toBe(true);
  });
});

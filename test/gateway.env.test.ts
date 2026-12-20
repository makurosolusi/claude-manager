import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { ConnEntry } from "../src/claude/connections.types.ts";
import { entryFp } from "../src/claude/connection.fingerprint.ts";
import { routeEnv } from "../src/gateway/gateway.env.ts";
import { learnFail, limitKey, limitsPath, readLimits, writeLimits } from "../src/gateway/gateway.limits.ts";
import { resetGateway } from "../src/gateway/gateway.server.ts";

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

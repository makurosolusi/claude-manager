import { beforeEach, describe, expect, test } from "bun:test";
import type { CliError } from "../src/cli.error.ts";
import { loadConfig, type Config } from "../src/config/config.store.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { NOTIFY_BURST_MS, policyHandlers, TEMPORARY_MS } from "../src/host/host.policy.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import { activeOverlays } from "../src/policy/policy.overlays.ts";
import { readRequests } from "../src/policy/policy.requests.store.ts";
import { cellValue, setCell } from "../src/policy/policy.service.ts";
import { withCells } from "./policy.eval.fixture.ts";
import { clockOf } from "../src/policy/policy.sleep.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const ctx: HandlerContext = { conn: {}, push: () => undefined, onClose: () => undefined };
const shell = [{ row: "coder", capability: "shell", decision: "allow" }];
const T0 = Date.parse("2026-11-28T10:00:00.000Z");

function setup() {
  let clock = T0;
  const sent: string[] = [];
  const notified: string[] = [];
  const audits: { decision?: string }[] = [];
  const h = policyHandlers({
    loadConfig, send: async (_id, text) => void sent.push(text), onEvent: () => undefined,
    notify: (kind, id) => void notified.push(`${kind} ${id}`), audit: (l) => (audits.push(l), null), log: () => undefined, now: () => new Date(clock),
  });
  const file = (changes: unknown = shell, managerId = "m1") => h["policy.request"]!({ managerId, changes, reason: "need it" }, ctx);
  const answer = (id: string, decision: "approve" | "temporary" | "deny") => h["policy.answer"]!({ id, decision, by: "owner" }, ctx);
  return { sent, notified, audits, file, answer, tick: (ms: number) => void (clock += ms) };
}

const err = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a rejection"); }, (e: unknown) => e as CliError);

describe("answer temporary", () => {
  beforeEach(async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy(withCells);
  });

  test("adds an owner overlay for 24 h (the matrix stays), audits temporary and tells the manager", async () => {
    const s = setup();
    const { id } = (await s.file()) as { id: string };
    const res = await s.answer(id, "temporary");
    const until = new Date(T0 + TEMPORARY_MS).toISOString();
    expect(res).toMatchObject({ status: "approved", request: { answer: "temporary", temporary: { until, from: { "coder.shell": "ask" } } } });
    expect(readRequests()[0]).toMatchObject({ status: "approved", answer: "temporary" });
    expect(cellValue(await loadConfig(), "coder", "shell")).toBe("ask");
    expect(activeOverlays(nodePolicyFs, "any", new Date(T0))).toMatchObject([{ row: "coder", cap: "shell", until, by: "owner" }]);
    expect(s.audits[0]!.decision).toBe("temporary");
    expect(s.sent).toEqual([`[claude-manager] Owner allowed coder.shell for 24 h (until ${clockOf(until)}). Retry the blocked step.`]);
  });

  test("the overlay ends once the day is over", async () => {
    const s = setup();
    const { id } = (await s.file()) as { id: string };
    await s.answer(id, "temporary");
    expect(activeOverlays(nodePolicyFs, "any", new Date(T0 + TEMPORARY_MS - 1))).toHaveLength(1);
    expect(activeOverlays(nodePolicyFs, "any", new Date(T0 + TEMPORARY_MS))).toEqual([]);
  });

  test("refuses a stale cell; push and main can be requested", async () => {
    const s = setup();
    const { id } = (await s.file()) as { id: string };
    await applyPolicy((c: Config) => setCell(c, "coder", "shell", "deny")); // the cell moved since filing
    expect((await err(s.answer(id, "temporary") as Promise<unknown>)).reason).toBe("conflict");
    expect(readRequests()[0]!.status).toBe("pending");
    for (const ok of [{ row: "coder", capability: "push", decision: "allow" }, { row: "main", capability: "web", decision: "allow" }]) {
      expect(await s.file([ok])).toMatchObject({ status: "filed" });
    }
    expect(readRequests()).toHaveLength(3);
  });

  test("only allow changes can be temporary", async () => {
    const s = setup();
    const { id } = (await s.file([{ row: "coder", capability: "shell", decision: "deny" }])) as { id: string };
    const e = await err(s.answer(id, "temporary") as Promise<unknown>);
    expect(e.reason).toBe("conflict");
    expect(cellValue(await loadConfig(), "coder", "shell")).toBe("ask");
  });

  test("notifies once per burst of one manager and again after a pause or for another manager", async () => {
    const s = setup();
    await s.file(shell);
    s.tick(NOTIFY_BURST_MS - 1);
    await s.file([{ row: "coder", capability: "edit", decision: "deny" }]);
    s.tick(NOTIFY_BURST_MS - 1);
    await s.file([{ row: "coder", capability: "web", decision: "allow" }]);
    expect(s.notified).toEqual(["policy_request m1"]);
    await s.file([{ row: "coder", capability: "agents", decision: "deny" }], "m2");
    s.tick(NOTIFY_BURST_MS);
    await s.file([{ row: "coder", capability: "git", decision: "allow" }]);
    expect(s.notified).toEqual(["policy_request m1", "policy_request m2", "policy_request m1"]);
  });
});

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import { liftRestoreTick } from "../src/host/host.orders.ts";
import { answerMessage } from "../src/host/host.policy.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { listOrders } from "../src/policy/policy.orders.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const M = "11111111-2222-4333-8444-666666666666"; // test-only manager session id
const ctx: HandlerContext = { conn: {}, push: () => undefined, onClose: () => undefined };
const audit = () => {
  const p = join(home.app, "policy-audit.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
};

function setup() {
  const sent: string[] = [];
  const logs: string[] = [];
  const registry = {
    status: () => ({ manager: { id: M, cwd: join(home.home, "repo") } as ManagerRecord, events: [], openCalls: [], approvals: [] }),
    send: async (_id: string, text: string) => void sent.push(text),
  } as unknown as ManagerRegistry;
  const h = buildHandlers({
    registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null,
    agents: async () => null, log: (m) => void logs.push(m),
  });
  const send = (text: string, by?: string) => h.send!({ managerId: M, text, uuid: crypto.randomUUID(), ...(by ? { by } : {}) }, ctx);
  return { send, sent, logs };
}

describe("owner orders through the host send verb", () => {
  test("a dashboard send with an explicit order writes a host order, audited with the device id", async () => {
    const s = setup();
    mkdirSync(join(home.home, "repo", ".git"), { recursive: true }); // test-only: the manager's repo, whose origin the order pins
    writeFileSync(join(home.home, "repo", ".git", "config"), '[remote "origin"]\n\turl = https://example.test/o.git\n');
    expect(await s.send("push ke origin", "dev-phone-1")).toEqual({ accepted: true });
    expect(s.sent).toEqual(["push ke origin"]);
    expect(listOrders().map((o) => [o.session, o.order.actions, o.order.source, o.order.remote])).toEqual([[M, ["push"], "host", "origin"]]);
    expect(listOrders()[0]!.order.remotes).toEqual({ origin: "https://example.test/o.git" });
    expect(audit()).toEqual([expect.objectContaining({ kind: "order", session_id: M, tool: "host.send", rule: "order:push", by: "dev-phone-1" })]);
    expect(JSON.stringify(audit())).not.toContain("origin");
    expect(s.logs).toEqual([]);
  });

  test("host notes and policy answers order nothing; the message is still delivered", async () => {
    const s = setup();
    const answer = answerMessage("deny", [{ row: "coder", capability: "push", decision: "allow" }], "push ke origin");
    for (const text of ["[claude-manager] Owner approved: coder.push. Retry the blocked step.", answer, "sudah push?"]) await s.send(text);
    expect(s.sent).toHaveLength(3);
    expect(listOrders()).toEqual([]);
    expect(audit()).toEqual([]);
  });

  test("an unknown manager is a 404 before any order is written", async () => {
    const registry = { status: () => { throw new Error("no manager x"); } } as unknown as ManagerRegistry;
    const h = buildHandlers({ registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    await expect(h.send!({ managerId: M, text: "push", uuid: "u" }, ctx)).rejects.toThrow("no manager x");
    expect(listOrders()).toEqual([]);
  });
});

describe("timed restore of the settings ask rules", () => {
  const T0 = Date.parse("2026-11-29T10:00:00Z");
  function tick(marker: () => string | null, apply: () => Promise<unknown> = async () => undefined) {
    let now = T0;
    let applies = 0;
    const logs: string[] = [];
    const run = liftRestoreTick({ log: (m) => void logs.push(m), readMarker: marker, now: () => now, apply: () => (applies++, apply()) });
    return { run, logs, applies: () => applies, advance: (ms: number) => void (now += ms) };
  }

  test("nothing happens while the lift is active or absent; an expired one is re-applied and logged", async () => {
    let marker: string | null = null;
    const t = tick(() => marker);
    await t.run();
    marker = new Date(T0 + 60_000).toISOString();
    await t.run();
    expect(t.applies()).toBe(0);
    t.advance(60_000);
    await t.run();
    expect(t.applies()).toBe(1);
    expect(t.logs).toEqual(["owner orders: lift expired, settings ask rules restored"]);
  });

  test("a failed apply is logged and retried at most once a minute; a broken marker counts as expired", async () => {
    const t = tick(() => "", async () => { throw new Error("config locked"); });
    await t.run();
    await t.run();
    expect(t.applies()).toBe(1);
    expect(t.logs[0]).toContain("restoring the settings ask rules failed (retry in a minute): config locked");
    t.advance(60_000);
    await t.run();
    expect(t.applies()).toBe(2);
  });

  test("overlapping ticks run one apply", async () => {
    let release!: () => void;
    const t = tick(() => "", () => new Promise<void>((r) => (release = r)));
    const first = t.run();
    t.advance(120_000);
    await t.run();
    release();
    await first;
    expect(t.applies()).toBe(1);
  });
});

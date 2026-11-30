import { beforeEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { loadConfig, type Config } from "../src/config/config.store.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { answerMessage, FILED_MESSAGE, policyHandlers, STALE_PREFIX } from "../src/host/host.policy.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { NO_POLICY_ERROR } from "../src/policy/policy.request.ts";
import { readRequests } from "../src/policy/policy.requests.store.ts";
import { cellValue, setCell } from "../src/policy/policy.service.ts";
import { withCells } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const ctx: HandlerContext = { conn: {}, push: () => undefined, onClose: () => undefined };
const shell = [{ row: "coder", capability: "shell", decision: "allow" }];

function setup() {
  const sent: { id: string; text: string }[] = [];
  const events: HostEvent[] = [];
  const notified: string[] = [];
  const audits: unknown[] = [];
  const h = policyHandlers({
    loadConfig, send: async (id, text) => void sent.push({ id, text }), onEvent: (e) => events.push(e),
    notify: (kind, id) => void notified.push(`${kind} ${id}`), audit: (l) => (audits.push(l), null), log: () => undefined,
  });
  const file = (changes: unknown = shell, reason = "tests need bun") =>
    h["policy.request"]!({ managerId: "m1", changes, reason, blocked: { worker: "coder" } }, ctx);
  const answer = (id: string, decision: "approve" | "deny", note?: string) =>
    h["policy.answer"]!({ id, decision, by: "owner", ...(note ? { note } : {}) }, ctx);
  return { h, sent, events, notified, audits, file, answer };
}

const err = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a rejection"); }, (e: unknown) => e as CliError);
const shellCell = async () => cellValue(await loadConfig(), "coder", "shell");

describe("without a policy", () => {
  test("filing is a 400 asking the owner to set one up", async () => {
    const e = await err(setup().file() as Promise<unknown>);
    expect(e).toBeInstanceOf(CliError);
    expect(e.reason).toBe("invalid");
    expect(e.message).toBe(NO_POLICY_ERROR);
    expect(readRequests()).toEqual([]);
  });
});

describe("with the balanced policy", () => {
  beforeEach(async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy(withCells);
  });

  test("filing writes a pending request, pushes inbox and notifies once per group; the same cells coalesce", async () => {
    const s = setup();
    const first = await s.file();
    expect(first).toMatchObject({ status: "filed", message: FILED_MESSAGE });
    const again = await s.file(shell, "still blocked");
    expect(again).toMatchObject({ status: "filed", id: (first as { id: string }).id });
    const [req, ...rest] = readRequests();
    expect(rest).toEqual([]);
    expect(req).toMatchObject({ status: "pending", managerId: "m1", count: 2, reasons: ["tests need bun", "still blocked"], blocked: { worker: "coder" } });
    expect(req!.changes).toEqual([{ row: "coder", capability: "shell", decision: "allow", before: "ask" }]);
    expect(s.events).toEqual([{ type: "inbox", count: 1 }, { type: "inbox", count: 1 }]);
    expect(s.notified).toEqual(["policy_request m1"]);
    expect((await s.h["policy.requests.list"]!({}, ctx)).requests.map((r) => r.id)).toEqual([req!.id]);
  });

  test("a bad change is a 400 tool error; a cell already set answers without filing", async () => {
    const s = setup();
    expect((await err(s.file([{ row: "ghost", capability: "shell", decision: "allow" }]) as Promise<unknown>)).reason).toBe("invalid");
    expect(await s.file([{ row: "coder", capability: "edit", decision: "allow" }])).toMatchObject({ status: "answered" });
    expect(readRequests()).toEqual([]);
  });

  test("approve applies the policy, marks the request, audits, and tells the manager", async () => {
    const s = setup();
    const { id } = (await s.file()) as { id: string };
    const res = await s.answer(id, "approve");
    expect(res).toMatchObject({ status: "approved", request: { id, status: "approved", answer: "approve" } });
    expect(await shellCell()).toBe("allow");
    expect(readRequests()[0]).toMatchObject({ status: "approved" });
    expect(s.sent).toEqual([{ id: "m1", text: "[claude-manager] Owner approved: coder.shell = allow. Retry the blocked step." }]);
    expect(s.events.at(-1)).toEqual({ type: "resolved", managerId: "m1", approvalId: id, decision: "approve", by: "owner", kind: "policy" });
    expect(s.audits[0]).toMatchObject({ kind: "policy", decision: "approve", by: "owner", change: "coder.shell=allow" });
  });

  test("deny leaves the policy alone and tells the manager not to retry", async () => {
    const s = setup();
    const { id } = (await s.file()) as { id: string };
    expect(await s.answer(id, "deny", "use the test runner")).toMatchObject({ status: "denied", request: { message: "use the test runner" } });
    expect(await shellCell()).toBe("ask");
    expect(s.sent[0]!.text).toBe(answerMessage("deny", [{ row: "coder", capability: "shell", decision: "allow" }], "use the test runner"));
    expect(s.sent[0]!.text).toContain("do not retry, choose another way");
  });

  test("a cell changed since filing is a 409 and the request stays pending", async () => {
    const s = setup();
    const { id } = (await s.file()) as { id: string };
    await applyPolicy((c: Config) => setCell(c, "coder", "shell", "deny"));
    const e = await err(s.answer(id, "approve") as Promise<unknown>);
    expect(e.reason).toBe("conflict");
    expect(e.message).toStartWith(STALE_PREFIX);
    expect(await shellCell()).toBe("deny");
    expect(readRequests()[0]!.status).toBe("pending");
    expect(s.sent).toEqual([]);
  });

  test("a second answer is a 409, even when both race; an unknown id is a 404", async () => {
    const s = setup();
    const { id } = (await s.file()) as { id: string };
    const both = await Promise.allSettled([s.answer(id, "approve"), s.answer(id, "deny")]);
    expect(both[0]).toMatchObject({ status: "fulfilled", value: { status: "approved" } });
    expect(both[1]).toMatchObject({ status: "rejected", reason: { reason: "conflict", message: `policy request ${id} is already approved` } });
    expect((await err(s.answer(id, "deny") as Promise<unknown>)).reason).toBe("conflict");
    expect((await err(s.answer("nope", "deny") as Promise<unknown>)).reason).toBe("not_found");
    expect(s.sent).toHaveLength(1);
  });

  test("a manager that never takes the turn stalls no other answer; its send failure is logged", async () => {
    const logs: string[] = [];
    const calls: string[] = [];
    let fail!: (e: Error) => void;
    const h = policyHandlers({
      loadConfig, onEvent: () => undefined, notify: () => undefined, audit: () => null, log: (l) => void logs.push(l),
      send: (id) => (calls.push(id), id === "slow" ? new Promise<void>((_, rej) => (fail = rej)) : Promise.resolve()),
    });
    const file = (managerId: string, capability: string) =>
      h["policy.request"]!({ managerId, changes: [{ row: "coder", capability, decision: "allow" }], reason: "r" }, ctx) as Promise<{ id: string }>;
    const a = await file("slow", "shell");
    const b = await file("fast", "web");
    expect(await h["policy.answer"]!({ id: a.id, decision: "deny", by: "owner" }, ctx)).toMatchObject({ status: "denied" });
    expect(await h["policy.answer"]!({ id: b.id, decision: "deny", by: "owner" }, ctx)).toMatchObject({ status: "denied" });
    expect(calls).toEqual(["slow", "fast"]);
    fail(new Error("spawn timed out"));
    await Bun.sleep(1);
    expect(logs).toEqual([`policy request ${a.id}: telling manager slow the answer failed: spawn timed out`]);
  });
});

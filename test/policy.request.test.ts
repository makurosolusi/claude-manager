import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { openDb } from "../src/db/db.schema.ts";
import { type EscalateDenyCount, escalateDenyCounts } from "../src/db/policy.repository.ts";
import { loadConfig, type Config } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import {
  coalesce, MAIN_REQUEST_ERROR, newRequest, NO_POLICY_ERROR, PUSH_REQUEST_ERROR, REQUEST_REASON_MAX,
  REQUEST_REASONS_MAX, REQUESTS_PENDING_MAX, riskOf, validateRequest,
} from "../src/policy/policy.request.ts";
import { previewRequest, staleChanges, WATCH_MIN_DENIES, watcherCandidates } from "../src/policy/policy.request.review.ts";
import {
  policyRequestsPath, readRequests, REQUESTS_KEEP_ANSWERED, REQUESTS_PRUNE_DAYS, writeRequests,
} from "../src/policy/policy.requests.store.ts";
import { applyPreset, disablePolicy, setCell } from "../src/policy/policy.service.ts";
import type { PolicyChange, PolicyRequest } from "../src/policy/policy.types.ts";
import { baseConfig } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const NOW = new Date("2026-11-28T12:00:00.000Z"); // test-only
const DAY = 86_400_000;
const balanced = (c: Config = baseConfig()) => applyPreset(c, "balanced", "user");
const change = (row: string, capability: string, decision: string) => ({ row, capability, decision });
const toolError = (config: Config, changes: unknown) => {
  const r = validateRequest(config, changes);
  if (r.ok) throw new Error(`expected a refusal, got ${JSON.stringify(r)}`);
  return r.toolError;
};
const req = (changes: PolicyChange[], reason = "blocked", extra: Partial<PolicyRequest> = {}): PolicyRequest =>
  ({ ...newRequest({ changes, reason }, NOW), ...extra });
const shell: PolicyChange = { row: "coder", capability: "shell", decision: "allow", before: "ask" };

describe("validateRequest refusals", () => {
  test("no policy or a disabled one → setupPolicy", () => {
    expect(validateRequest(baseConfig(), [change("coder", "shell", "allow")])).toEqual({ ok: false, setupPolicy: true, toolError: NO_POLICY_ERROR });
    expect(validateRequest(disablePolicy(balanced()), [change("coder", "shell", "allow")])).toMatchObject({ setupPolicy: true });
  });
  test("bad shapes: not a list, empty, more than 4, not an object", () => {
    for (const bad of [null, "coder.shell", [], Array(5).fill(change("coder", "shell", "allow"))]) {
      expect(toolError(balanced(), bad)).toContain("1 to 4");
    }
    expect(toolError(balanced(), ["coder.shell=allow"])).toContain("must be an object");
  });
  test("push allow is refused on every row", () => {
    for (const row of ["coder", "unknown", "reviewer"]) expect(toolError(balanced(), [change(row, "push", "allow")])).toBe(PUSH_REQUEST_ERROR);
  });
  test("any change to main is refused, even a tightening", () => {
    for (const d of ["allow", "deny", "ask"]) expect(toolError(balanced(), [change("main", "shell", d)])).toBe(MAIN_REQUEST_ERROR);
  });
  test("unknown row, capability or decision names the valid values", () => {
    const rowErr = toolError(balanced(), [change("ghost", "shell", "allow")]);
    expect(rowErr).toContain('unknown row "ghost"');
    expect(rowErr).toContain("coder");
    expect(rowErr).not.toContain("main,");
    expect(toolError(balanced(), [change("coder", "bash", "allow")])).toContain('unknown capability "bash". Use one of: read, edit');
    expect(toolError(balanced(), [change("coder", "shell", "yes")])).toContain('unknown decision "yes". Use one of: allow, ask, deny, default');
    expect(toolError(balanced(), [change("__proto__", "shell", "allow")])).toContain("unknown row");
  });
  test("a cell listed twice is refused", () => {
    expect(toolError(balanced(), [change("coder", "shell", "allow"), change("coder", "shell", "ask")])).toContain("listed twice");
  });
  test("one bad change refuses the whole request", () => {
    expect(toolError(balanced(), [change("coder", "shell", "allow"), change("coder", "push", "allow")])).toBe(PUSH_REQUEST_ERROR);
  });
});

describe("validateRequest delegation redirect", () => {
  const withDelegation = (delegation: Record<string, unknown>): Config => {
    const c = balanced();
    return { ...c, policy: { ...c.policy!, delegation } };
  };
  const scoped = withDelegation({ enabled: true, caps: ["shell"] });
  const ask = (c: Config, ch: unknown, opts = {}) => validateRequest(c, [ch], { managerId: "mgr-1", ...opts });
  test("an in-scope cap is redirected to grant_worker and not filed", () => {
    const r = ask(scoped, change("coder", "shell", "allow"));
    expect(r).toMatchObject({ ok: false });
    expect((r as { toolError: string }).toolError).toContain("grant_worker agentType=coder caps=[shell] ttlMin=<n>");
  });
  test("an out-of-scope cap is filed", () => {
    expect(ask(scoped, change("writer", "web", "allow"))).toMatchObject({ ok: true, changes: [{ row: "writer", capability: "web" }] });
  });
  test("permanent: true files an in-scope cap", () => {
    expect(ask(scoped, change("coder", "shell", "allow"), { permanent: true })).toMatchObject({ ok: true, changes: [{ row: "coder", capability: "shell" }] });
  });
  test("delegation disabled files as before", () => {
    expect(ask(withDelegation({ enabled: false }), change("coder", "shell", "allow"))).toMatchObject({ ok: true });
  });
});

describe("validateRequest accepted", () => {
  test("returns the changes with the current cell as before", () => {
    expect(validateRequest(balanced(), [change("coder", "shell", "allow"), change("writer", "web", "allow")])).toEqual({
      ok: true,
      changes: [{ row: "coder", capability: "shell", decision: "allow", before: "ask" }, { row: "writer", capability: "web", decision: "allow", before: "default" }],
    });
  });
  test("every cell already set → alreadySet, no card", () => {
    const r = validateRequest(balanced(), [change("coder", "edit", "allow")]);
    expect(r).toMatchObject({ ok: true, alreadySet: true });
    expect((r as { message: string }).message).toStartWith("coder.edit is already allow, so a request won't help");
  });
  test("cells already set are dropped from a mixed request", () => {
    expect(validateRequest(balanced(), [change("coder", "edit", "allow"), change("coder", "shell", "allow")])).toEqual({ ok: true, changes: [shell] });
  });
});

test("riskOf follows the spec badges", () => {
  const risk = (capability: string, decision: string) => riskOf({ capability, decision } as PolicyChange);
  for (const cap of ["shell", "web", "mcp"]) expect(risk(cap, "allow")).toBe("high");
  for (const cap of ["edit", "test", "git", "agents"]) expect(risk(cap, "allow")).toBe("medium");
  for (const d of ["ask", "deny", "default"]) expect(risk("shell", d)).toBe("low");
});

describe("coalesce", () => {
  test("identical pending changes merge: reasons appended (newest kept), count summed", () => {
    let list = [req([shell], "r0")];
    for (let i = 1; i <= 6; i++) {
      const r = coalesce(list, req([shell], `r${i}`));
      if (!r.ok) throw new Error(r.toolError);
      expect(r.merged).toBe(true);
      list = r.requests;
    }
    expect(list).toHaveLength(1);
    expect(list[0]!.count).toBe(7);
    expect(list[0]!.reasons).toEqual(["r2", "r3", "r4", "r5", "r6"]);
    expect(list[0]!.reasons).toHaveLength(REQUEST_REASONS_MAX);
  });
  test("a different decision, or an answered match, is a new request", () => {
    const ask = { ...shell, decision: "ask" as const };
    const r1 = coalesce([req([shell])], req([ask]));
    expect(r1).toMatchObject({ ok: true, merged: false });
    const r2 = coalesce([req([shell], "x", { status: "denied" })], req([shell]));
    expect(r2.ok && r2.requests).toHaveLength(2);
  });
  test("over the pending cap the tool says to wait", () => {
    const list = Array.from({ length: REQUESTS_PENDING_MAX }, (_, i) => req([{ row: `r${i}`, capability: "shell", decision: "allow" }]));
    const r = coalesce(list, req([shell]));
    expect(r).toEqual({ ok: false, toolError: expect.stringContaining("too many pending requests; wait for the owner") });
    expect(coalesce(list, req([list[0]!.changes[0]!])).ok).toBe(true); // merging still works at the cap
  });
  test("newRequest cuts the reason", () => {
    expect(req([shell], "x".repeat(900)).reasons[0]).toHaveLength(REQUEST_REASON_MAX);
  });
});

test("staleChanges: a cell changed since filing", () => {
  const config = balanced();
  expect(staleChanges(config, { changes: [shell] })).toEqual([]);
  expect(staleChanges(setCell(config, "coder", "shell", "deny"), { changes: [shell] })).toEqual([shell]);
});

test("previewRequest: snapshot diff through the preview path, settings unchanged", async () => {
  await install(resolveTarget("user"), await loadConfig());
  const { config } = await applyPolicy(balanced);
  const p = await previewRequest(config, { changes: [shell] });
  expect(p.cells).toEqual([{ row: "coder", capability: "shell", before: "ask", after: "allow" }]);
  expect(p.snapshotOnly).toBe(true);
  expect(p.settings.length).toBeGreaterThan(0);
  expect(p.settings.some((c) => c.op === "add" || c.op === "remove")).toBe(false);
  expect(p.etag).toMatch(/^[0-9a-f]{64}$/);
});

describe("watcher", () => {
  const counts = (n: number, role = "coder", cap = "shell"): EscalateDenyCount[] => [{ role, cap, count: n }];
  test("threshold", () => {
    expect(watcherCandidates(counts(WATCH_MIN_DENIES - 1), [], NOW)).toEqual([]);
    expect(watcherCandidates(counts(4), [], NOW)).toEqual([
      { change: { row: "coder", capability: "shell", decision: "allow" }, count: 4, reason: "coder was blocked 4 times on shell in 30 min" },
    ]);
  });
  test("main, push and unknown capabilities are skipped", () => {
    expect(watcherCandidates([...counts(9, "main"), ...counts(9, "coder", "push"), ...counts(9, "coder", "bogus")], [], NOW)).toEqual([]);
  });
  test("delegated caps are skipped", () => {
    expect(watcherCandidates(counts(5), [], NOW, ["shell"])).toEqual([]);
    expect(watcherCandidates(counts(5, "coder", "edit"), [], NOW, ["shell"])).toHaveLength(1);
  });
  test("quiet while a request is pending or was denied in the last 24 h", () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    expect(watcherCandidates(counts(5), [req([shell])], NOW)).toEqual([]);
    expect(watcherCandidates(counts(5), [req([shell], "x", { status: "denied", answeredAt: at(DAY - 60_000) })], NOW)).toEqual([]);
    expect(watcherCandidates(counts(5), [req([shell], "x", { status: "denied", answeredAt: at(DAY + 60_000) })], NOW)).toHaveLength(1);
    expect(watcherCandidates(counts(5), [req([shell], "x", { status: "approved", answeredAt: at(60_000) })], NOW)).toHaveLength(1);
  });
});

test("escalateDenyCounts: one grouped query over escalated denies since the cutoff", () => {
  const db = openDb();
  const since = "2026-11-28T11:30:00.000Z";
  const rows: [string, string, string | null, string, string][] = [
    ["11:35", "coder", "shell", "deny", "escalated:role:coder.shell"],
    ["11:40", "coder", "shell", "deny", "escalated:compound-shell"],
    ["11:50", "coder", "shell", "deny", "escalated:outside-project"],
    ["11:10", "coder", "shell", "deny", "escalated:role:coder.shell"], // before the window
    ["11:45", "coder", "shell", "deny", "role:coder.shell"], // a plain deny cell
    ["11:45", "coder", "shell", "ask", "role:coder.shell"],
    ["11:45", "coder", null, "deny", "escalated:unknown-tool"],
    ["11:55", "writer", "web", "deny", "escalated:role:writer.web"],
  ];
  rows.forEach(([t, role, cap, decision, rule], i) => {
    db.run("INSERT INTO policy_decisions (line_hash, ts, role, tool, cap, decision, rule) VALUES (?, ?, ?, 'Bash', ?, ?, ?)",
      [`h${i}`, `2026-11-28T${t}:00.000Z`, role, cap, decision, rule]);
  });
  expect(escalateDenyCounts(db, since)).toEqual([{ role: "coder", cap: "shell", count: 3 }, { role: "writer", cap: "web", count: 1 }]);
  db.close();
});

describe("policy-requests.json store", () => {
  const answered = (daysAgo: number, i = 0) =>
    req([{ row: `r${i}`, capability: "web", decision: "allow" }], "x", { status: "approved", answeredAt: new Date(NOW.getTime() - daysAgo * DAY).toISOString() });

  test("missing file reads empty; round trip with version 1 and mode 0600, no tmp left", () => {
    expect(readRequests()).toEqual([]);
    const list = [req([shell])];
    expect(writeRequests(list, NOW)).toEqual(list);
    expect(readRequests()).toEqual(list);
    expect(statSync(policyRequestsPath()).mode & 0o777).toBe(0o600);
    expect(readdirSync(ctx.app).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });
  test("prune: old answered dropped, newest answered capped, pending always kept", () => {
    const oldPending = req([shell], "x", { createdAt: new Date(NOW.getTime() - 90 * DAY).toISOString() });
    const many = Array.from({ length: REQUESTS_KEEP_ANSWERED + 5 }, (_, i) => answered(i / 10, i));
    const kept = writeRequests([oldPending, answered(REQUESTS_PRUNE_DAYS + 1, 999), ...many], NOW);
    expect(kept[0]).toEqual(oldPending);
    expect(kept).toHaveLength(1 + REQUESTS_KEEP_ANSWERED);
    expect(kept.slice(1)).toEqual(many.slice(0, REQUESTS_KEEP_ANSWERED)); // newest answers win
    expect(readRequests()).toEqual(kept);
  });
  test("a bad file throws with its path instead of reading as empty", () => {
    mkdirSync(ctx.app, { recursive: true });
    writeFileSync(policyRequestsPath(), "{ nope");
    expect(() => readRequests()).toThrow(/invalid JSON in .*policy-requests\.json/);
    writeFileSync(policyRequestsPath(), JSON.stringify({ version: 2, requests: [] }));
    expect(() => readRequests()).toThrow(/unsupported version/);
    expect(existsSync(policyRequestsPath())).toBe(true);
  });
});

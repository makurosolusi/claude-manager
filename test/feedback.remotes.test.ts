import { describe, expect, test } from "bun:test";
import { reportStuckQueue } from "../src/feedback/feedback.remotes.ts";
import { DEVICE_TOKEN_NAME } from "../src/feedback/feedback.types.ts";
import type { QueueStatus } from "../src/feedback/feedback.view.types.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { runFeedbackToken } from "../src/nodes/nodes.feedback.command.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { REPORT_REPEAT_MS } from "../src/nodes/nodes.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

describe("nodes feedback-token (on the remote, for an older laptop)", () => {
  const TOKEN = "Abc_def-0123456789abcdefXYZ"; // test-only
  const deps = (input: string) => {
    const stored: [string, string][] = [];
    const printed: string[] = [];
    return { stored, printed, d: { read: async () => input, store: async (n: string, v: string) => void stored.push([n, v]), print: (l: string) => void printed.push(l) } };
  };

  test("stores the stdin token as the legacy device token and prints only {stored:true}", async () => {
    const t = deps(`${TOKEN}\n`);
    expect(await runFeedbackToken([], t.d)).toBe(0);
    expect(t.stored).toEqual([[DEVICE_TOKEN_NAME, TOKEN]]);
    expect(t.printed).toEqual(['{"stored":true}']);
  });

  test("refuses an agent, argv input and a malformed token, storing nothing and never echoing it", async () => {
    const bad = deps("not a token, with spaces:");
    await expect(runFeedbackToken([], bad.d)).rejects.toThrow(/not a device token/);
    await expect(runFeedbackToken([TOKEN], bad.d)).rejects.toThrow(/takes no arguments/);
    process.env.CLAUDECODE = "1";
    try {
      const t = deps(TOKEN);
      const err = await runFeedbackToken([], t.d).catch((e: Error) => e);
      expect(String(err)).toMatch(/owner-only/);
      expect(t.stored).toEqual([]);
    } finally {
      delete process.env.CLAUDECODE;
    }
    expect(bad.stored).toEqual([]);
    expect(bad.printed).toEqual([]);
  });

  test("a vault failure is reported without the token", async () => {
    const t = deps(TOKEN);
    t.d.store = async () => { throw new Error(`keychain refused ${TOKEN}`); };
    const err = (await runFeedbackToken([], t.d).catch((e: Error) => e)) as Error;
    expect(err.message).toContain("could not store");
    expect(err.message).not.toContain(TOKEN);
  });
});

describe("a node reports only a bad server address, once", () => {
  const q = (over: Partial<QueueStatus>): QueueStatus => ({ waiting: 2, oldestAt: 1, reason: null, lastError: null, nextAt: 2, ...over });
  const alerts = () => {
    const db = openNodesDb();
    try {
      return db.query<{ kind: string; title: string; body: string }, []>("SELECT kind, title, body FROM outbox ORDER BY rowid").all();
    } finally {
      db.close();
    }
  };

  test("not a node: nothing is reported", () => {
    reportStuckQueue(q({ reason: "bad-url" }));
    expect(alerts()).toEqual([]);
  });

  test("nothing nags for a paused, rate-limited, unreachable or old-server queue; bad-url reports once and again after it drains", () => {
    joinRole("noc", { id: "laptop1", name: "laptop" });
    for (const reason of ["paused", "rate-limited", "unreachable", "unauthorized", "server-error"] as const) reportStuckQueue(q({ reason }));
    expect(alerts()).toEqual([]);
    const t0 = Date.now();
    reportStuckQueue(q({ reason: "bad-url", lastError: "feedbackUrl must be https" }), t0);
    reportStuckQueue(q({ reason: "bad-url" }), t0);
    reportStuckQueue(q({ waiting: 0 }), t0);
    reportStuckQueue(q({ reason: "bad-url" }), t0 + 2 * REPORT_REPEAT_MS); // past the repeat window, or the outbox stores it once
    reportStuckQueue(q({ waiting: 0 }), t0 + 2 * REPORT_REPEAT_MS);
    reportStuckQueue(q({ reason: "bad-url" }), t0 + 2 * REPORT_REPEAT_MS + 1); // inside it: the same alert is not stored twice
    const got = alerts();
    expect(got.map((a) => [a.kind, a.title])).toEqual([["alert", "Feedback queue stuck: bad-url"], ["alert", "Feedback queue stuck: bad-url"]]);
    expect(got[0]!.body).toContain("feedbackUrl must be https");
  });
});

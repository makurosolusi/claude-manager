import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pendingContext } from "../src/commands/hook.context.ts";
import { hookEnv } from "./hook.fixture.ts";
import { ALERTS_COMPACT_BYTES, alertsPending, appendAlert, drainAlerts } from "../src/alerts/alerts.queue.ts";
import { ALERT_TEXT_MAX } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

const ctx = useTempHome();
const queue = (key: string) => join(ctx.app, "heartbeat", key, "_alerts.jsonl");
const add = (key: string, text: string, kind: "verify" | "watch" = "verify") => appendAlert(key, { kind, text });

describe("alert queue", () => {
  test("delivers each alert once, oldest first, and then nothing", () => {
    add("m1", "[verify r-aaaaaaaa · coder/sonnet · risk low · claims 1/1 verified]");
    add("m1", "[watch r-bbbbbbbb coder 34m/30m]", "watch");
    expect(alertsPending("m1")).toBe(true);
    expect(drainAlerts("m1")).toEqual(["[verify r-aaaaaaaa · coder/sonnet · risk low · claims 1/1 verified]", "[watch r-bbbbbbbb coder 34m/30m]"]);
    expect(alertsPending("m1")).toBe(false);
    expect(drainAlerts("m1")).toEqual([]);
    add("m1", "later");
    expect(drainAlerts("m1")).toEqual(["later"]);
  });

  test("queues are per manager key; an empty or missing queue drains to []", () => {
    add("m1", "for one");
    expect(drainAlerts("m2")).toEqual([]);
    expect(alertsPending("m2")).toBe(false);
    expect(drainAlerts("m1")).toEqual(["for one"]);
  });

  test("text is one line and cut to the alert cap; the file is private", () => {
    const a = add("m1", `line one\nline two\t${"x".repeat(400)}`);
    expect(a.text).not.toMatch(/[\n\t]/);
    expect(a.text).toHaveLength(ALERT_TEXT_MAX);
    expectMode(queue("m1"), 0o600);
  });

  test("at most 5 alerts per delivery; the rest stay queued with a count", () => {
    for (let i = 1; i <= 7; i++) add("m1", `a${i}`);
    expect(drainAlerts("m1")).toEqual(["a1", "a2", "a3", "a4", "a5", "+2 more alerts"]);
    expect(drainAlerts("m1")).toEqual(["a6", "a7"]);
  });

  test("a delivery stays within its character budget but always carries one alert", () => {
    add("m1", "b".repeat(200));
    add("m1", "c".repeat(200));
    add("m1", "d".repeat(200));
    expect(drainAlerts("m1", 5, 450)).toEqual(["b".repeat(200), "c".repeat(200), "+1 more alerts"]);
    expect(drainAlerts("m1", 5, 10)).toEqual(["d".repeat(200)]);
  });

  test("a torn last line waits for its newline; a hand-edited line is skipped", () => {
    add("m1", "one");
    appendFileSync(queue("m1"), "not json\n");
    appendFileSync(queue("m1"), '{"text":"par');
    expect(drainAlerts("m1")).toEqual(["one"]);
    appendFileSync(queue("m1"), 'tial"}\n');
    expect(drainAlerts("m1")).toEqual(["partial"]);
  });

  test("the delivered head is dropped once the queue is large, undelivered alerts survive", () => {
    const big = "z".repeat(ALERT_TEXT_MAX);
    for (let i = 0; i < Math.ceil(ALERTS_COMPACT_BYTES / 260) + 5; i++) add("m1", big);
    drainAlerts("m1", 100_000, 10_000_000);
    expect(statSync(queue("m1")).size).toBeGreaterThan(ALERTS_COMPACT_BYTES);
    add("m1", "after");
    expect(statSync(queue("m1")).size).toBeLessThan(1000);
    expect(drainAlerts("m1")).toEqual(["after"]);
  });

  test("an invalid key throws, and nothing is written outside the heartbeat dir", () => {
    expect(() => add("../escape", "x")).toThrow(/invalid heartbeat key/);
    expect(existsSync(join(ctx.app, "escape"))).toBe(false);
  });
});

describe("alerts reach the manager through the hooks", () => {
  const SID = "11111111-2222-4333-8444-555555555555";
  const mgr = { session_id: SID, cwd: "/work/a", agent_type: "manager" };

  test("pendingContext appends the manager's alerts, once, with no events file at all", () => {
    add(SID, "[verify r-aaaaaaaa · coder/sonnet · risk high: migrations · claims 0/1 verified]");
    expect(pendingContext(mgr, process.env, {})).toContain("[verify r-aaaaaaaa");
    expect(pendingContext(mgr, process.env, {})).toBe("");
  });

  test("a worker (agent_id set) never consumes the manager's alerts", () => {
    add(SID, "for the manager");
    expect(pendingContext({ ...mgr, session_id: SID, agent_type: "coder", agent_id: "ag1" }, process.env, {})).toBe("");
    expect(pendingContext(mgr, process.env, {})).toContain("for the manager");
  });

  test("pre-tool-use delivers a queued alert when events.jsonl does not exist (fast-path change)", async () => {
    const e = hookEnv();
    try {
      const queueFile = join(e.app, "heartbeat", SID, "_alerts.jsonl");
      mkdirSync(join(e.app, "heartbeat", SID), { recursive: true });
      writeFileSync(queueFile, `${JSON.stringify({ id: "al-1", at: 1, kind: "watch", text: "[watch r-bbbbbbbb coder 34m/30m]" })}\n`);
      const input = { session_id: SID, cwd: e.project, agent_type: "manager", tool_name: "Read", tool_input: { file_path: join(e.project, "a.ts") } };
      const run = async () => {
        const proc = Bun.spawn([process.execPath, resolve(import.meta.dir, "..", "src", "cli.ts"), "hook", "pre-tool-use"], { env: e.env, stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "pipe" });
        const [stdout] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
        return stdout;
      };
      expect(existsSync(join(e.app, "events.jsonl"))).toBe(false);
      expect(JSON.parse(await run()).hookSpecificOutput.additionalContext).toContain("[watch r-bbbbbbbb");
      expect(await run()).not.toContain("additionalContext");
    } finally {
      e.cleanup();
    }
  }, 30_000);
});

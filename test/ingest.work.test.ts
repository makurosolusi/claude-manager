import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import type { LogDetail } from "../src/policy/audit.detail.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic transcripts and fake secrets.
const ctx = useTempHome();
let db: Database | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

const DAY = 86_400_000;
const log = (sid: string) => join(ctx.claude, "projects", "-work-app", `${sid}.jsonl`);
const at = (ago = 0) => new Date(Date.now() - ago).toISOString();
const entry = (sid: string, o: Record<string, unknown>, ago = 0) => ({ sessionId: sid, timestamp: at(ago), cwd: "/work/app", uuid: crypto.randomUUID(), ...o });
const call = (sid: string, id: string, name: string, input: unknown, ago = 0) =>
  entry(sid, { type: "assistant", message: { id: `m-${id}`, model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "tool_use", id, name, input }] } }, ago);
const answer = (sid: string, id: string, extra: Record<string, unknown> = {}, o: Record<string, unknown> = {}) =>
  entry(sid, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "RESULT-BODY", ...extra }] }, ...o });

function write(sid: string, entries: unknown[]) {
  mkdirSync(dirname(log(sid)), { recursive: true });
  writeFileSync(log(sid), entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
}
async function synced(logDetail?: LogDetail, rereadMs?: number) {
  db ??= openDb();
  return sync(db, { config: { ...(await loadConfig()), ...(logDetail ? { logDetail } : {}) }, rereadMs });
}
type Row = { id: string; detail: string | null; failed: number | null };
const rows = () => db!.query<Row, []>("SELECT tool_use_id AS id, detail, failed FROM tool_calls ORDER BY tool_use_id").all();
const detail = (id: string) => JSON.parse(rows().find((r) => r.id === id)!.detail ?? "null");
const totals = () => db!.query("SELECT COUNT(*) AS n, SUM(input) AS input, SUM(output) AS output, SUM(cost_usd) AS cost FROM requests").get();

const SECRET = `ghp_${"abcdefghij".repeat(3)}`; // built here so a secret scan sees no token in the source

describe("call detail", () => {
  test("says what each call touched", async () => {
    write("s", [
      call("s", "a", "Edit", { file_path: "/work/app/src/a.ts", old_string: "OLD-CONTENT", new_string: "NEW-CONTENT" }),
      call("s", "b", "Bash", { command: "bun test" }),
      call("s", "c", "WebFetch", { url: `https://example.com/x?key=${SECRET}`, prompt: "PROMPT-TEXT" }),
    ]);
    await synced();
    expect(detail("a")).toEqual({ project: "/work/app", target: "src/a.ts" });
    expect(detail("b")).toEqual({ project: "/work/app", command: "bun test" });
    expect(detail("c")).toEqual({ project: "/work/app", target: "example.com" });
  });

  test("never stores secrets, heredocs, message texts, prompts, MCP input, search text, contents or results", async () => {
    write("s", [
      call("s", "a", "Bash", { command: `GH_TOKEN=${SECRET} gh pr list` }),
      call("s", "b", "Bash", { command: "cat > notes.txt <<'EOF'\nHEREDOC-BODY\nrm -rf HEREDOC-DIR\nEOF" }),
      call("s", "c", "Bash", { command: 'claude-manager telegram send --text "MESSAGE-TEXT << MESSAGE-TAIL"' }),
      call("s", "d", "Bash", { command: "claude-manager nodes ask --title t --body='MESSAGE-TEXT'" }),
      call("s", "e", "Agent", { subagent_type: "coder", prompt: "PROMPT-TEXT", description: "PROMPT-TEXT" }),
      call("s", "f", "mcp__x__send", { path: "MCP-PATH", url: "https://mcp.example", text: "MCP-TEXT" }),
      call("s", "g", "Grep", { pattern: "SEARCH-TEXT" }),
      call("s", "h", "WebSearch", { query: "SEARCH-TEXT" }),
      call("s", "i", "Write", { file_path: "/work/app/b.txt", content: "FILE-CONTENT" }),
      answer("s", "i"),
    ]);
    await synced();
    const stored = JSON.stringify(rows());
    for (const no of [SECRET, "HEREDOC", "MESSAGE", "PROMPT", "MCP-", "SEARCH", "CONTENT", "RESULT"]) expect(stored).not.toContain(no);
    expect(detail("b").command).toBe("cat > notes.txt");
    expect(detail("c").command).toBe("claude-manager telegram send (text not stored)");
    expect(detail("e").target).toBe("coder");
    expect(detail("f")).toBeNull();
    expect(detail("i").target).toBe("b.txt");
  });

  test("follows logDetail: basic keeps names only, off keeps nothing but the outcome", async () => {
    const calls = (sid: string) => [
      call(sid, `${sid}1`, "Read", { file_path: "/work/app/src/a.ts" }),
      call(sid, `${sid}2`, "Bash", { command: "ls -la" }),
      answer(sid, `${sid}1`, { is_error: true }),
    ];
    write("basic", calls("basic"));
    await synced("basic");
    expect(detail("basic1")).toEqual({ project: "app", target: "a.ts" });
    expect(detail("basic2")).toBeNull();
    write("off", calls("off"));
    await synced("off");
    expect(rows().filter((r) => r.id.startsWith("off"))).toEqual([{ id: "off1", detail: null, failed: 1 }, { id: "off2", detail: null, failed: null }]);
  });

  test("marks failed and succeeded results, also from a later sync and from toolUseResult lines", async () => {
    const calls = [call("s", "a", "Bash", { command: "false" }), call("s", "b", "Bash", { command: "true" }), call("s", "c", "Bash", { command: "sleep 9" })];
    write("s", calls);
    await synced();
    expect(rows().map((r) => r.failed)).toEqual([null, null, null]);
    write("s", [...calls, answer("s", "a", { is_error: true }, { toolUseResult: "Error: boom" }), answer("s", "b")]);
    await synced();
    expect(rows().map((r) => r.failed)).toEqual([1, 0, null]);
    expect(db!.query("SELECT COUNT(*) AS n FROM prompts").get()).toEqual({ n: 0 });
  });

  test("keeps no detail for calls older than 30 days and clears what has aged", async () => {
    write("s", [call("s", "old", "Bash", { command: "ls" }, 31 * DAY), call("s", "new", "Bash", { command: "ls" })]);
    await synced();
    expect(detail("old")).toBeNull();
    expect(detail("new")).not.toBeNull();
    db!.run("UPDATE tool_calls SET ts = ? WHERE tool_use_id = 'new'", [at(31 * DAY)]);
    db!.close();
    db = undefined; // a new connection clears on its first sync
    await synced();
    expect(detail("new")).toBeNull();
  });
});

test("after the migration, re-reading is spread over syncs, fills the old rows and changes no totals", async () => {
  for (const sid of ["s1", "s2", "s3"]) write(sid, [call(sid, `${sid}-t`, "Bash", { command: "ls" }), answer(sid, `${sid}-t`)]);
  await synced();
  const before = totals();
  // What migration 9 leaves behind.
  db!.run("UPDATE tool_calls SET detail = NULL, failed = NULL");
  db!.run("UPDATE files SET ino = -1");
  expect((await synced(undefined, 0)).changed).toBe(1);
  expect(rows().filter((r) => r.detail !== null)).toHaveLength(1);
  expect((await synced(undefined, 0)).changed).toBe(1);
  expect((await synced(undefined, 0)).changed).toBe(1);
  expect((await synced(undefined, 0)).changed).toBe(0);
  expect(rows().map((r) => [r.detail !== null, r.failed])).toEqual([[true, 0], [true, 0], [true, 0]]);
  expect(totals()).toEqual(before);
});

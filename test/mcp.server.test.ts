import { describe, expect, test } from "bun:test";
import { handleMessage, serveStdio, type McpTool } from "../src/mcp/mcp.server.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { APPROVE_TOOL_ENABLED, buildTools } from "../src/mcp/mcp.tools.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { baseConfig, withCells } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const config = withCells(baseConfig());
const BRAIN_TOOLS = ["brain_list", "brain_search", "brain_add", "brain_edit", "brain_remove", "brain_recall", "remind_add", "remind_list", "remind_done", "remind_remove", "remind_edit", "remind_snooze", "remind_history", "job_report", "job_add", "job_list", "app_read", "app_change", "usage", "open_link", "manager_switch_division"];
const TERMINAL_TOOLS = ["terminal_list", "terminal_read", "terminal_open", "terminal_run", "terminal_suggest", "terminal_interrupt", "terminal_rename"];
const VOICE_TOOLS = ["speak", "voice_samples", "voice_use"];
const GOOD ={ changes: [{ row: "coder", capability: "shell", decision: "allow" }], reason: "tests need bun" };

function tools(call: (r: HostCall) => Promise<unknown>, approve?: boolean): McpTool[] {
  return buildTools({ managerId: "m1", call, loadConfig: () => config, project: "/work/acme" }, approve);
}
const callTool = async (t: McpTool[], name: string, args: unknown) =>
  (await handleMessage(t, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: { result: { content: { text: string }[] } }) => r.result.content[0]!.text;

describe("protocol", () => {
  const t = tools(async () => ({}));
  test("initialize negotiates the version and offers tools; notifications get no reply", async () => {
    const r = (await handleMessage(t, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })) as { result: Record<string, any> };
    expect(r.result.protocolVersion).toBe("2025-06-18");
    expect(r.result.capabilities).toEqual({ tools: {} });
    expect(r.result.serverInfo.name).toBe("claude-manager");
    expect((await handleMessage(t, { jsonrpc: "2.0", method: "notifications/initialized" }))).toBeNull();
    const old = (await handleMessage(t, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } })) as { result: Record<string, any> };
    expect(old.result.protocolVersion).toBe("2025-06-18");
  });
  test("tools/list names request_policy_change with its schema", async () => {
    const r = (await handleMessage(t, { jsonrpc: "2.0", id: 3, method: "tools/list" })) as { result: { tools: { name: string; inputSchema: any }[] } };
    expect(r.result.tools.map((x) => x.name)).toEqual(["request_policy_change", "list_workers", "grant_worker", "record_decision", "revoke_grant", "list_grants", "status", "chat_recall", ...BRAIN_TOOLS, "guide", "requests_pending", "request_file", "tasks_close", "request_decide","owner_question","proof_share","feedback_send","telegram_photo", "telegram_video", "telegram_send", ...TERMINAL_TOOLS, "sleep", "show_owner", "drive_dashboard", ...VOICE_TOOLS, "browser_page"]);
    expect(r.result.tools[0]!.inputSchema.required).toEqual(["changes", "reason"]);
  });
  test("unknown method, unknown tool and junk are JSON-RPC errors", async () => {
    expect(await handleMessage(t, { jsonrpc: "2.0", id: 4, method: "nope" })).toMatchObject({ error: { code: -32601 } });
    expect(await handleMessage(t, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "x" } })).toMatchObject({ error: { code: -32602 } });
    expect(await handleMessage(t, { hello: 1 })).toMatchObject({ error: { code: -32600 } });
  });
  test("serveStdio frames by newline across chunk splits, answers a parse error, waits for in-flight calls", async () => {
    const slow: McpTool = { name: "slow", description: "", inputSchema: {}, handler: async () => { await Bun.sleep(30); return { content: [{ type: "text", text: "done" }] }; } };
    const out: string[] = [];
    const msg = (o: object) => JSON.stringify(o);
    const input = [`${msg({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slow" } })}\n{bad json\n${msg({ jsonrpc: "2.0", id: 2, method: "pi`, `ng" })}\n`];
    await serveStdio([slow], (async function* () { yield* input; })(), (l) => out.push(l));
    const parsed = out.map((l) => { expect(l.endsWith("\n")).toBe(true); expect(l.slice(0, -1)).not.toContain("\n"); return JSON.parse(l); });
    expect(parsed.map((p) => p.id)).toEqual([null, 2, 1]); // the slow call answers last
    expect(parsed[0].error.code).toBe(-32700);
  });
});

describe("request_policy_change", () => {
  test("ok: sends policy.request to the host and returns the filed id", async () => {
    const sent: HostCall[] = [];
    const r = await callTool(tools(async (req) => { sent.push(req); return { status: "filed", id: "req-1", message: "Filed for the owner." }; }), "request_policy_change", { ...GOOD, blocked: { worker: "coder" } });
    expect(r.result.isError).toBeUndefined();
    expect(JSON.parse(textOf(r))).toEqual({ status: "filed", id: "req-1", message: "Filed for the owner." });
    expect(sent[0]).toMatchObject({ verb: "policy.request", args: { managerId: "m1", reason: "tests need bun", blocked: { worker: "coder" } } });
    expect((sent[0] as any).args.changes[0]).toMatchObject({ row: "coder", capability: "shell", decision: "allow", before: "ask" });
  });
  test("`cap` is accepted for `capability`", async () => {
    const r = await callTool(tools(async () => ({ status: "filed", id: "x", message: "m" })), "request_policy_change", { ...GOOD, changes: [{ row: "coder", cap: "shell", decision: "allow" }] });
    expect(r.result.isError).toBeUndefined();
  });
  test("any cell can be requested, push and main included; a bad cell never reaches the host", async () => {
    const sent: HostCall[] = [];
    const t = tools(async (req) => { sent.push(req); return { status: "filed", id: "x", message: "m" }; });
    for (const changes of [[{ row: "coder", capability: "push", decision: "allow" }], [{ row: "main", capability: "web", decision: "allow" }]]) {
      expect((await callTool(t, "request_policy_change", { ...GOOD, changes })).result.isError).toBeUndefined();
    }
    expect(sent).toHaveLength(2);
    expect((await callTool(t, "request_policy_change", { ...GOOD, changes: [{ row: "ghost", capability: "web", decision: "allow" }] })).result.isError).toBe(true);
    expect(sent).toHaveLength(2);
  });
  test("bad reason is a tool error; an already-set cell is a plain answer", async () => {
    const t = tools(async () => ({ status: "filed", id: "x", message: "m" }));
    expect((await callTool(t, "request_policy_change", { ...GOOD, reason: "" })).result.isError).toBe(true);
    const same = await callTool(t, "request_policy_change", { ...GOOD, changes: [{ row: "coder", capability: "read", decision: "allow" }] });
    expect(same.result.isError).toBeUndefined();
    expect(textOf(same)).toContain("already allow");
  });
  test("host refusal text comes back as a tool error", async () => {
    const r = await callTool(tools(async () => { throw new HostCallError("too many pending requests; wait for the owner.", 400); }), "request_policy_change", GOOD);
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toBe("too many pending requests; wait for the owner.");
  });
  test("an answered reply is a plain result", async () => {
    const r = await callTool(tools(async () => ({ status: "answered", message: "Already allowed." })), "request_policy_change", GOOD);
    expect(r.result.isError).toBeUndefined();
    expect(textOf(r)).toBe("Already allowed.");
  });
  test("a non-400 host error is treated as not filed", async () => {
    const r = await callTool(tools(async () => { throw new HostCallError("boom", 500); }), "request_policy_change", GOOD);
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("NOT filed");
  });
  test("host down: a tool error that says so and never implies approval", async () => {
    const r = await callTool(tools(async () => { throw new HostDownError("connect ENOENT host.sock"); }), "request_policy_change", GOOD);
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("host is not reachable");
    expect(textOf(r)).toContain("ENOENT");
    expect(textOf(r)).toContain("NOT filed");
    expect(textOf(r)).toContain("nothing was approved");
  });
  test("an unrecognisable host answer is not read as filed", async () => {
    const r = await callTool(tools(async () => "ok"), "request_policy_change", GOOD);
    expect(r.result.isError).toBe(true);
  });
});

describe("list_workers", () => {
  test("returns the calling manager's workers.list result", async () => {
    const sent: HostCall[] = [];
    const workers = [{ taskId: "t1", type: "coder", status: "running" }];
    const r = await callTool(tools(async (req) => { sent.push(req); return { workers }; }), "list_workers", {});
    expect(sent).toEqual([{ verb: "workers.list", args: { managerId: "m1" } }]);
    expect(JSON.parse(textOf(r))).toEqual({ workers });
  });
  test("a host error is a tool error", async () => {
    const r = await callTool(tools(async () => { throw new HostCallError("manager m1 not found", 404); }), "list_workers", {});
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toBe("list_workers failed: manager m1 not found");
  });
});

describe("grant_worker", () => {
  const RISK = { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" };
  const OK = { agentType: "coder", caps: ["shell"], ttlMin: 30, reason: "tests need bun", riskCheck: RISK, summary: "bun test" };
  const until = new Date(2026, 0, 1, 9, 5).toISOString();
  test("sends grants.set with the manager id and summarises the overlays", async () => {
    const sent: any[] = [];
    const r = await callTool(tools(async (req) => { sent.push(req); return { overlays: [{ id: "g1", row: "coder", cap: "shell", until }] }; }), "grant_worker", OK);
    expect(r.result.isError).toBeUndefined();
    expect(sent).toEqual([{ verb: "grants.set", args: { managerId: "m1", agentType: "coder", caps: ["shell"], ttlMin: 30, reason: "tests need bun" } }]);
    expect(textOf(r)).toBe("Granted to coder until 09:05 (overlays: shell g1). Recorded for the owner.");
    expect(readDecisions().items).toMatchObject([{
      decision: "granted", worker: "coder", managerId: "m1", project: "/work/acme", reason: "tests need bun", summary: "bun test",
      riskCheck: RISK, grant: { caps: ["shell"], ttlMin: 30, overlayId: "g1" },
    }]);
  });
  test("without a reason or riskCheck it is rejected before the host and nothing is recorded", async () => {
    let called = 0;
    const t = tools(async () => { called++; return {}; });
    const noReason = await callTool(t, "grant_worker", { ...OK, reason: undefined });
    expect(textOf(noReason)).toContain("reason must be 10");
    const noRisk = await callTool(t, "grant_worker", { ...OK, riskCheck: undefined });
    expect(textOf(noRisk)).toContain("riskCheck is required");
    expect((await callTool(t, "grant_worker", { ...OK, riskCheck: { ...RISK, risk: "none" } })).result.isError).toBe(true);
    expect(called).toBe(0);
    expect(readDecisions().items).toEqual([]);
  });
  test("invalid input never reaches the host", async () => {
    let called = 0;
    const t = tools(async () => { called++; return {}; });
    for (const bad of [
      { ...OK, caps: [] }, { ...OK, caps: ["root"] }, { ...OK, reason: " " }, { ...OK, reason: "short" }, { ...OK, reason: "x".repeat(301) }, { ...OK, agentType: "" },
    ]) expect((await callTool(t, "grant_worker", bad)).result.isError).toBe(true);
    expect(called).toBe(0);
  });
  test("a host 400 (outside the delegated scope or TTL) passes its reason through", async () => {
    const r = await callTool(tools(async () => { throw new HostCallError("push is outside the delegated scope", 400); }), "grant_worker", OK);
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("push is outside the delegated scope");
  });
  test("409 and 404 surface the host message", async () => {
    const r = await callTool(tools(async () => { throw new HostCallError("the policy is off", 409); }), "grant_worker", OK);
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("the policy is off");
  });
  test("host down: nothing was granted", async () => {
    const r = await callTool(tools(async () => { throw new HostDownError("ENOENT"); }), "grant_worker", OK);
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("Nothing was granted");
  });
  test("an unrecognisable answer is not read as granted", async () => {
    expect((await callTool(tools(async () => "ok"), "grant_worker", OK)).result.isError).toBe(true);
  });
});

describe("record_decision", () => {
  const RISK = { reversible: false, outsideProject: true, touchesSecrets: false, risk: "high" };
  const ARGS = { worker: "coder", decision: "declined", reason: "rm -rf outside the project", riskCheck: RISK, summary: "rm -rf ../shared" };
  test("records a decline, never calls the host", async () => {
    let called = 0;
    const r = await callTool(tools(async () => { called++; return {}; }), "record_decision", ARGS);
    expect(r.result.isError).toBeUndefined();
    expect(textOf(r)).toStartWith("Recorded: declined for coder");
    expect(called).toBe(0);
    expect(readDecisions().items).toMatchObject([{ decision: "declined", managerId: "m1", project: "/work/acme", riskCheck: RISK, summary: "rm -rf ../shared" }]);
  });
  test("stores by and ver and lists them in the schema", async () => {
    const t = tools(async () => ({}));
    await callTool(t, "record_decision", { ...ARGS, by: "me", ver: "r-1a2b3c4d" });
    expect(readDecisions().items).toMatchObject([{ by: "me", ver: "r-1a2b3c4d" }]);
    const props = (t.find((x) => x.name === "record_decision")!.inputSchema as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(["by", "ver"]));
  });
  test("rejects granted, a short reason and a missing riskCheck", async () => {
    const t = tools(async () => ({}));
    expect(textOf(await callTool(t, "record_decision", { ...ARGS, decision: "granted" }))).toContain("use grant_worker");
    expect(textOf(await callTool(t, "record_decision", { ...ARGS, reason: "no" }))).toContain("reason is required");
    expect(textOf(await callTool(t, "record_decision", { ...ARGS, riskCheck: undefined }))).toContain("riskCheck is required");
    expect(readDecisions().items).toEqual([]);
  });
});

describe("revoke_grant and list_grants", () => {
  test("revoke_grant sends grants.revoke", async () => {
    const sent: any[] = [];
    const r = await callTool(tools(async (req) => { sent.push(req); return {}; }), "revoke_grant", { id: "g1" });
    expect(sent).toEqual([{ verb: "grants.revoke", args: { managerId: "m1", id: "g1" } }]);
    expect(textOf(r)).toContain("Revoked grant g1");
    expect((await callTool(tools(async () => ({})), "revoke_grant", {})).result.isError).toBe(true);
  });
  test("revoke_grant host down is a tool error", async () => {
    const r = await callTool(tools(async () => { throw new HostDownError("ENOENT"); }), "revoke_grant", { id: "g1" });
    expect(r.result.isError).toBe(true);
  });
  test("list_grants returns the host list", async () => {
    const sent: any[] = [];
    const overlays = [{ id: "g1", row: "coder", cap: "shell" }];
    const r = await callTool(tools(async (req) => { sent.push(req); return { overlays }; }), "list_grants", {});
    expect(sent).toEqual([{ verb: "grants.list", args: { managerId: "m1" } }]);
    expect(JSON.parse(textOf(r))).toEqual({ overlays });
  });
});

describe("dormant approve tool", () => {
  test("the flag is off and the tool is absent by default", () => {
    expect(APPROVE_TOOL_ENABLED).toBe(false);
    expect(buildTools({ managerId: "m", call: async () => ({}), loadConfig: () => config }).map((t) => t.name)).toEqual(["request_policy_change", "list_workers", "grant_worker", "record_decision", "revoke_grant", "list_grants", "status", "chat_recall", ...BRAIN_TOOLS, "guide", "requests_pending", "request_file", "tasks_close", "request_decide","owner_question","proof_share","feedback_send","telegram_photo", "telegram_video", "telegram_send", ...TERMINAL_TOOLS, "sleep", "show_owner", "drive_dashboard", ...VOICE_TOOLS, "browser_page"]);
  });
  test("when on: relays allow/deny from the host and denies on host error", async () => {
    const args = { tool_name: "Bash", input: { command: "ls" }, tool_use_id: "tu1" };
    let sent: HostCall | undefined;
    const allow = tools(async (r) => { sent = r; return { behavior: "allow", updatedInput: { command: "ls" } }; }, true);
    expect(allow.map((t) => t.name)).toEqual(["approve", "request_policy_change", "list_workers", "grant_worker", "record_decision", "revoke_grant", "list_grants", "status", "chat_recall", ...BRAIN_TOOLS, "guide", "requests_pending", "request_file", "tasks_close", "request_decide","owner_question","proof_share","feedback_send","telegram_photo", "telegram_video", "telegram_send", ...TERMINAL_TOOLS, "sleep", "show_owner", "drive_dashboard", ...VOICE_TOOLS, "browser_page"]);
    expect(JSON.parse(textOf(await callTool(allow, "approve", args)))).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
    expect(sent).toMatchObject({ verb: "approval.request", args: { sessionId: "m1", toolName: "Bash", input: { command: "ls" }, toolUseId: "tu1" } });
    const deny = tools(async () => ({ behavior: "deny", message: "no" }), true);
    expect(JSON.parse(textOf(await callTool(deny, "approve", args)))).toEqual({ behavior: "deny", message: "no" });
    for (const bad of [async () => { throw new Error("down"); }, async () => ({ behavior: "allow" }), async () => null]) {
      expect(JSON.parse(textOf(await callTool(tools(bad, true), "approve", args))).behavior).toBe("deny");
    }
  });
});

describe("mcp serve over stdio (fast path)", () => {
  test("bun src/cli.ts mcp serve: handshake, tools/list, and host-down error", async () => {
    const proc = Bun.spawn(["bun", "src/cli.ts", "mcp", "serve"], {
      cwd: `${import.meta.dir}/..`, stdin: "pipe", stdout: "pipe", stderr: "pipe",
      env: { ...process.env, CLAUDE_MANAGER_HOME: ctx.app, CLAUDE_CONFIG_DIR: ctx.claude, HOME: ctx.home },
    });
    const lines = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "request_policy_change", arguments: GOOD } },
    ];
    proc.stdin.write(lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    await proc.stdin.end();
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    const byId = Object.fromEntries(out.trim().split("\n").map((l) => JSON.parse(l)).map((m) => [m.id, m]));
    expect(byId[1].result.serverInfo.name).toBe("claude-manager");
    expect(byId[2].result.tools[0].name).toBe("request_policy_change");
    // A fresh home has no policy: refused locally, so the call reports a tool error, never a filed request.
    expect(byId[3].result.isError).toBe(true);
  }, 20_000);
});

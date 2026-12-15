import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runGroup } from "../src/commands/app.command.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { outsideSessions } from "../src/managers/outside.sessions.ts";
import { outsideListText } from "../src/control/ops.text.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const MID = "4b0cf840-1111-4222-8333-444455556666";
let host: { stop(): void } | null = null;
let status = "waiting";
let turn: { lastTurnOk?: boolean; lastError?: { class: string; message: string; at: string; retrying?: boolean } } = {};
let sent: string[] = [];
let onSend: () => void = () => {};
beforeEach(() => { status = "waiting"; turn = {}; sent = []; onSend = () => {}; });
afterEach(() => { host?.stop(); host = null; });

const file = () => join(ctx.claude, "projects", "p", `${MID}.jsonl`);
let n = 0;
function line(type: "user" | "assistant", content: unknown, ts = "2026-12-10T10:00:00.000Z") {
  const e = { type, uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, timestamp: ts, message: { role: type, ...(type === "assistant" ? { model: "m" } : {}), content } };
  mkdirSync(join(ctx.claude, "projects", "p"), { recursive: true });
  appendFileSync(file(), `${JSON.stringify(e)}\n`);
}
const text = (t: string) => [{ type: "text", text: t }];
const tool = [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "ls" } }];

function startHost() {
  const handlers = {
    status: () => ({ manager: { id: MID, sessionId: MID, status, ...turn }, events: [], openCalls: [], approvals: [], health: [] }),
    send: (a: { text: string }) => { sent.push(a.text); onSend(); return { id: MID }; },
  } as unknown as HostHandlers;
  host = serveHost({ handlers, log: () => {} });
}

async function cli(args: string[]) {
  const lines: string[] = [];
  const deps = { out: (t: string) => void lines.push(t), env: {}, ask: null, ensure: (async () => ({})) as never, pollMs: 10, graceMs: 200 };
  try {
    const code = await runGroup("managers", args, deps);
    return { code, text: lines.join("\n"), json: args.includes("--json") ? JSON.parse(lines.at(-1)!) : null };
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    return { code: err.exitCode, text: err.message, json: null };
  }
}

describe("managers reply", () => {
  test("skips tool-only and empty assistant items and prints the last one with text", async () => {
    startHost();
    line("user", "hi");
    line("assistant", text("first answer"));
    line("assistant", text("the real final"));
    line("assistant", tool);
    const r = await cli(["reply", MID, "--json"]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ ok: true, id: MID, text: "the real final" });
    expect((await cli(["reply", MID])).text).toBe("the real final");
  });

  test("a manager with no text yet is a failure naming the id", async () => {
    startHost();
    line("assistant", tool);
    const r = await cli(["reply", MID]);
    expect(r.code).toBe(1);
    expect(r.text).toContain(`managers reply ${MID}`);
  });
});

describe("managers message --wait", () => {
  test("sends, waits for the turn to end and prints its final text", async () => {
    startHost();
    line("user", "old");
    line("assistant", text("old answer"));
    onSend = () => {
      status = "working";
      setTimeout(() => { line("user", "ping"); line("assistant", tool); }, 30);
      setTimeout(() => { line("assistant", text("pong done")); status = "waiting"; }, 80);
    };
    const r = await cli(["message", MID, "--text", "ping", "--wait", "--json"]);
    expect(r.code).toBe(0);
    expect(sent).toHaveLength(1);
    expect(r.json).toMatchObject({ ok: true, id: MID, status: "waiting", text: "pong done" });
    expect(typeof r.json.turnEndedAt).toBe("string");
  });

  test("a JSON reply names the manager that wrote it (label, machine, project) from the host state; plain text stays bare", async () => {
    saveState({ version: 1, managers: [{ id: MID, cwd: "/w/shop", createdAt: "2026-01-01", restarts: [], label: "office · shop" } as unknown as ManagerRecord], pins: {} });
    startHost();
    line("assistant", text("done here"));
    const r = await cli(["reply", MID, "--json"]);
    expect(r.json.from).toMatchObject({ label: "office · shop", project: "shop", managerId: MID });
    expect(typeof r.json.from.machine).toBe("string");
    expect((await cli(["reply", MID])).text).toBe("done here");
  });

  test("does not mistake the idle status right after the send for the end of the turn", async () => {
    startHost();
    onSend = () => { setTimeout(() => { status = "working"; }, 40); setTimeout(() => { line("assistant", text("late reply")); status = "waiting"; }, 120); };
    const r = await cli(["message", MID, "--text", "ping", "--wait"]);
    expect(r.text).toBe("late reply");
  });

  test("a turn that outlasts --timeout fails and says how to fetch the reply later", async () => {
    startHost();
    onSend = () => { status = "working"; };
    const r = await cli(["message", MID, "--text", "slow", "--wait", "--timeout", "1s"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain(`managers message ${MID}: still working`);
    expect(r.text).toContain(`managers reply ${MID}`);
  });

  test("a turn that ends without any reply text fails instead of printing nothing", async () => {
    startHost();
    onSend = () => { status = "working"; setTimeout(() => { line("assistant", tool); status = "waiting"; }, 30); };
    const r = await cli(["message", MID, "--text", "quiet", "--wait", "--timeout", "5s"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("no reply text was seen");
    expect(r.text).toContain(`managers reply ${MID}`);
  });

  test("a timeout while an approval is pending says how to answer it", async () => {
    startHost();
    onSend = () => { status = "needs_you"; };
    const r = await cli(["message", MID, "--text", "x", "--wait", "--timeout", "1s"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("approval is pending");
  });

  test("a turn that failed (auth) fails at once with the class and message, not after --timeout", async () => {
    startHost();
    onSend = () => {
      status = "working";
      setTimeout(() => { turn = { lastTurnOk: false, lastError: { class: "auth", message: "Claude connection A rejected the request (401)", at: new Date().toISOString() } }; status = "waiting"; }, 30);
    };
    const t0 = Date.now();
    const r = await cli(["message", MID, "--text", "x", "--wait", "--timeout", "30s"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("the turn failed (auth): Claude connection A rejected the request (401)");
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  test("a failure the host is retrying on another connection is waited out, and an older failure is ignored", async () => {
    startHost();
    turn = { lastTurnOk: false, lastError: { class: "auth", message: "old", at: "2020-01-01T00:00:00.000Z" } };
    onSend = () => {
      status = "working";
      setTimeout(() => { turn = { lastTurnOk: false, lastError: { class: "auth", message: "switching to B", at: new Date().toISOString(), retrying: true } }; status = "suspended"; }, 30);
      setTimeout(() => { status = "working"; }, 80);
      setTimeout(() => { turn = { lastTurnOk: true }; line("assistant", text("done on B")); status = "waiting"; }, 130);
    };
    const r = await cli(["message", MID, "--text", "x", "--wait", "--timeout", "10s"]);
    expect(r.code).toBe(0);
    expect(r.text).toBe("done on B");
  });

  test("a bad, missing or flag-like --timeout is a usage error", async () => {
    startHost();
    expect((await cli(["wait", MID, "--timeout", "soon"])).code).toBe(2);
    expect((await cli(["wait", MID, "--timeout"])).code).toBe(2);
    expect((await cli(["wait", MID, "--timeout", "--json"])).code).toBe(2);
  });
});

describe("managers wait", () => {
  test("returns at once for an idle manager and blocks while it works", async () => {
    startHost();
    expect((await cli(["wait", MID, "--json"])).json).toMatchObject({ ok: true, id: MID, status: "waiting" });
    status = "working";
    setTimeout(() => { status = "suspended"; }, 60);
    expect((await cli(["wait", MID, "--until", "idle", "--json"])).json).toMatchObject({ status: "suspended" });
  });
});

describe("outside peer address", () => {
  const live = { id: "s1", title: "t", project_cwd: "/p", model: "m", last_ts: "2026-12-10T10:00:00Z", context_used: 0, context_window: 1, context_left_pct: 100, cost_usd: 0 };
  test("is the registry name of the live process, for both sources", () => {
    const rows = outsideSessions([live], [{ sessionId: "s1", status: "idle", name: "claude-smart-model-d6" }, { sessionId: "s2", status: "busy", name: "panel-termux-34" }], []);
    expect(rows.find((r) => r.sessionId === "s1")!.peer).toBe("claude-smart-model-d6");
    expect(rows.find((r) => r.sessionId === "s2")!.peer).toBe("panel-termux-34");
  });
  test("is absent without a live process, and the list prints it", () => {
    expect(outsideSessions([live], [], [])[0]!.peer).toBeUndefined();
    const line = outsideListText({ items: [{ sessionId: "s1xxxxxxxx", status: "idle", cwd: "/w/app", title: "T", peer: "app-d6" }] });
    expect(line).toContain("peer=app-d6");
  });
});

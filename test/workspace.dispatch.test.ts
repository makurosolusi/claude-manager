import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownerAddressLine, ownerLanguageLine } from "../src/brain/brain.inject.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import type { Approval } from "../src/host/approvals.ts";
import { uploadsDir } from "../src/host/chat.attachments.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, hostSubscribe } from "../src/host/host.client.ts";
import { identityLine } from "../src/host/manager.label.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { featureMapBlock } from "../src/features/features.map.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Dispatch level: the real daemon and socket, a stand-in claude that echoes what it receives. It proves that `send` with
// imageIds and `approval.answer` with `always` reach the child as the CLI expects them.

// test-only child: a user line is echoed as assistant text; the text "ask" first sends a can_use_tool request with a
// suggestion and echoes the host's answer.
const CHILD = `
  const out = (m) => console.log(JSON.stringify(m));
  const say = (text) => out({ type: "assistant", message: { id: "a" + Math.random(), content: [{ type: "text", text }] } });
  const lines = console[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  for (;;) {
    const m = await next();
    if (m.type !== "user") continue;
    out({ type: "system", subtype: "init", cwd: "/p", session_id: "11111111-2222-4333-8444-555555555555", model: "m", tools: [], permissionMode: "default" });
    // the host puts the manager's identity line before the first turn's text, so match the end
    if (typeof m.message.content === "string" && m.message.content.endsWith("ask")) {
      out({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "t1", permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] } });
      let r = await next();
      while (r.type !== "control_response") r = await next();
      say(JSON.stringify(r.response.response));
    } else say(JSON.stringify(m.message.content));
    out({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid });
  }`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // test-only

let daemon: DaemonHandle | undefined;
const unsubs: (() => void)[] = [];
afterEach(async () => {
  for (const u of unsubs.splice(0)) u();
  await daemon?.shutdown("test");
  daemon = undefined;
});
const home = useTempHome();

async function until<T>(get: () => T | undefined | false, what: string, ms = 15_000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await Bun.sleep(10)) {
    const v = get();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms`);
  }
}

async function boot() {
  daemon = await startManagerHost({
    settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 },
    claudeVersion: async () => MIN_CLAUDE,
    registry: { claudeBin: ["bun", "-e", CHILD, "--"], timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, interruptAckMs: 500 } },
  });
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: realpathSync(dir) } });
  const events: HostEvent[] = [];
  unsubs.push(hostSubscribe(m.id, (e) => events.push(e)));
  await until(() => events.length > 0, "snapshot");
  const evs = () => events.flatMap((e) => (e.type === "ev" ? [e.ev as UiEvent] : []));
  const reply = (n: number) => until(() => evs().filter((e) => e.type === "message")[n]?.text, `reply ${n}`);
  return { m, events, reply };
}

describe("workspace verbs through the host socket", () => {
  test("send with imageIds reaches the child as image blocks before the text", async () => {
    const { m, reply } = await boot();
    const id = crypto.randomUUID();
    mkdirSync(uploadsDir(), { recursive: true });
    writeFileSync(join(uploadsDir(), id), PNG);
    await hostCall({ verb: "send", args: { managerId: m.id, text: "what is this?", uuid: crypto.randomUUID(), imageIds: [id] } });
    expect(JSON.parse(await reply(0))).toEqual([
      { type: "text", text: "Image 1:" }, // each picture is named before it (T-1038, picture.marks.ts)
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } },
      // the first turn starts with the manager's identity line, the feature map and how to speak to the owner
      { type: "text", text: [identityLine(m), featureMapBlock(), ownerLanguageLine(), ownerAddressLine(), "what is this?"].filter(Boolean).join("\n\n") },
    ]);
  }, 20_000);

  test("approval.answer with always sends the suggestions back as updatedPermissions; a plain allow does not", async () => {
    const { m, events, reply } = await boot();
    const pending = (n: number) => until(() => events.filter((e) => e.type === "approval")[n]?.approval as Approval | undefined, `approval ${n}`);
    await hostCall({ verb: "send", args: { managerId: m.id, text: "ask", uuid: crypto.randomUUID() } });
    const first = await pending(0);
    expect(first.suggestions).toEqual([{ type: "setMode", mode: "acceptEdits", destination: "session" }]);
    const done = await hostCall<Approval>({ verb: "approval.answer", args: { approvalId: first.id, decision: "allow", always: true, by: "d1" } });
    expect(done).toMatchObject({ status: "allowed", always: true });
    expect(JSON.parse(await reply(0))).toEqual({ behavior: "allow", updatedInput: { command: "ls" }, updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] });

    await hostCall({ verb: "send", args: { managerId: m.id, text: "ask", uuid: crypto.randomUUID() } });
    const second = await pending(1);
    await hostCall({ verb: "approval.answer", args: { approvalId: second.id, decision: "allow", by: "d1" } });
    expect(JSON.parse(await reply(1))).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
  }, 20_000);

  test("always on a deny is a 400 and the approval stays pending", async () => {
    const { m, events } = await boot();
    await hostCall({ verb: "send", args: { managerId: m.id, text: "ask", uuid: crypto.randomUUID() } });
    const a = await until(() => events.find((e) => e.type === "approval")?.approval as Approval | undefined, "approval");
    await expect(hostCall({ verb: "approval.answer", args: { approvalId: a.id, decision: "deny", always: true, by: "d1" } })).rejects.toMatchObject({ status: 400 });
    expect((await hostCall<{ items: Approval[] }>({ verb: "approvals", args: {} })).items.map((x) => x.id)).toEqual([a.id]);
  }, 20_000);

  test("a remembered Always rule leaves the Protection matrix alone: its PreToolUse hook still denies, and no approval is raised for it", async () => {
    const { m, events, reply } = await boot();
    await hostCall({ verb: "send", args: { managerId: m.id, text: "ask", uuid: crypto.randomUUID() } });
    const a = await until(() => events.find((e) => e.type === "approval")?.approval as Approval | undefined, "approval");
    await hostCall({ verb: "approval.answer", args: { approvalId: a.id, decision: "allow", always: true, by: "d1" } });
    await reply(0); // the child got updatedPermissions: the rule is remembered
    // The CLI runs PreToolUse hooks before its permission rules (code.claude.com/docs/en/permissions.md, "Precedence among rules, hooks, and mods"),
    // so what matters here is that the hook's verdict does not depend on anything Always changed.
    const h = hookEnv();
    try {
      const input = JSON.stringify({ hook_event_name: "PreToolUse", session_id: m.id, cwd: h.project, tool_name: "Bash", tool_input: { command: "touch x" }, agent_id: "w1", agent_type: "coder" });
      const out = await runHookProc(["bun", join(import.meta.dir, "..", "src", "cli.ts")], h.env, input);
      expect(JSON.parse(out.stdout).hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    } finally {
      h.cleanup();
    }
    expect((await hostCall<{ items: Approval[] }>({ verb: "approvals", args: {} })).items).toEqual([]);
  }, 20_000);
});

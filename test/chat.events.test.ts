import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { chatArgv, CHAT_BASE_ARGV } from "../src/host/chat.argv.ts";
import { mapLine, newMapState, publicEvent, TOOL_RESULT_PREVIEW_MAX, type UiEvent } from "../src/host/chat.events.ts";
import { parsePermissionRequest, permissionResponse } from "../src/host/chat.permission.ts";
import { mapUser } from "../src/host/chat.events.map.ts";
import { OpenCalls, Ring } from "../src/host/chat.ring.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "stream-json");
const SID = "11111111-2222-4333-8444-555555555555"; // test-only

async function fixtureLines(name: string): Promise<unknown[]> {
  const text = await Bun.file(join(FIXTURES, `${name}.jsonl`)).text();
  return text
    .trim()
    .split("\n")
    .map((l) => l.replaceAll("{{SESSION_ID}}", SID).replaceAll("{{USER_UUID}}", "u-1").replaceAll("{{REQUEST_ID}}", "r-1"))
    .map((l) => JSON.parse(l))
    .filter((m) => !("__cue" in m));
}

const TURN = ["lifecycle", "lifecycle", "meta", "-", "user"];
const STREAMED = ["-", "-", "delta", "delta", "-", "-", "message", "turn_end"];
const EXPECTED: Record<string, string[]> = {
  "multi-turn": [...TURN, ...STREAMED, ...TURN, ...STREAMED],
  interrupt: [...TURN, "message", "-", "tool_result", "notice", "turn_end"],
  "permission-allow": [...TURN, "message", "-", "tool_result", "-", "-", "delta", "-", "-", "message", "turn_end"],
  "permission-deny": [...TURN, "message", "-", "tool_result", "message", "turn_end"],
  "ask-user": [...TURN, "message", "-", "tool_result", "message", "turn_end"],
  "resume-missing": ["turn_end"],
  crash: [...TURN, "-", "-", "delta", "delta"],
};

async function mapFixture(name: string) {
  const st = newMapState();
  const events = (await fixtureLines(name)).map((l) => mapLine(l, st));
  return { st, events, types: events.map((e): string => e?.type ?? "-") };
}

describe("mapLine on every fixture line", () => {
  for (const [name, types] of Object.entries(EXPECTED)) {
    test(name, async () => {
      const r = await mapFixture(name);
      expect(r.types).toEqual(types);
      expect(r.st.unknown).toBe(0);
    });
  }

  test("multi-turn values: meta, replayed user, deltas tagged with the stream message id, turn_end", async () => {
    const { events } = await mapFixture("multi-turn");
    const meta = events.find((e) => e?.type === "meta");
    expect(meta).toMatchObject({ sessionId: SID, model: "claude-haiku-5-5", toolsCount: 7, cwd: "/PROJ", unknown: 0 });
    expect(meta?.type === "meta" && meta.capabilities).toContain("interrupt_receipt_v1");
    expect(events.find((e) => e?.type === "user")).toEqual({ type: "user", uuid: "u-1", text: "the codeword is PELICAN" });
    expect(events.filter((e) => e?.type === "delta")).toEqual([
      { type: "delta", msgId: "msg_1", kind: "text", text: "Got" },
      { type: "delta", msgId: "msg_1", kind: "text", text: " it." },
      { type: "delta", msgId: "msg_2", kind: "text", text: "PELI" },
      { type: "delta", msgId: "msg_2", kind: "text", text: "CAN" },
    ]);
    expect(events.find((e) => e?.type === "lifecycle")).toEqual({ type: "lifecycle", commandUuid: "u-1", state: "queued" });
    expect(events.filter((e) => e?.type === "turn_end").at(-1)).toEqual({
      type: "turn_end", subtype: "success", isError: false, costUsd: 0.0023, durationMs: 900, terminalReason: "completed", userMessageUuid: "u-1",
      contextPct: 0, // 12 tokens of a 200k window
    });
  });

  test("interrupt values: tool_use row, errored tool_result, notice, interrupted turn_end", async () => {
    const { events } = await mapFixture("interrupt");
    expect(events.find((e) => e?.type === "message")).toMatchObject({ msgId: "msg_1", text: "", toolUses: [{ id: "toolu_1", name: "Bash", input: { command: "sleep 60" } }] });
    expect(events.find((e) => e?.type === "tool_result")).toEqual({ type: "tool_result", toolUseId: "toolu_1", isError: true, preview: "Interrupted by user" });
    expect(events.find((e) => e?.type === "notice")).toEqual({ type: "notice", text: "[Request interrupted by user]" });
    expect(events.at(-1)).toMatchObject({ type: "turn_end", isError: true, terminalReason: "interrupted" });
  });

  test("the harness's image resize hint is no notice; a real notice still is", () => {
    const hint = "[Image: original 390x2976, displayed at 262x2000. Multiply coordinates by 1.49 to map to original image.]";
    const st = newMapState();
    expect(mapUser({ message: { content: hint } }, st)).toBeNull();
    expect(mapUser({ message: { content: [{ type: "text", text: `${hint}\n${hint}` }] } }, st)).toBeNull();
    expect(mapUser({ message: { content: "[Request interrupted by user]" } }, st)).toEqual({ type: "notice", text: "[Request interrupted by user]" });
    expect(mapUser({ message: { content: `${hint}\nsomething else` } }, st)).toEqual({ type: "notice", text: `${hint}\nsomething else` });
  });

  test("resume-missing maps to an errored turn_end with no terminal reason", async () => {
    const { events } = await mapFixture("resume-missing");
    expect(events[0]).toMatchObject({ type: "turn_end", subtype: "error_during_execution", isError: true, costUsd: 0, terminalReason: null, userMessageUuid: null });
  });
});

describe("mapLine on synthetic lines", () => {
  test("worker, retry, denied, thinking delta, api error, long tool_result preview", () => {
    const st = newMapState();
    expect(mapLine({ type: "assistant", parent_tool_use_id: "toolu_9", message: { content: [] } }, st)).toEqual({ type: "worker", parentToolUseId: "toolu_9", kind: "assistant" });
    expect(mapLine({ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: 500, error: "overloaded" }, st)).toEqual({
      type: "retry", attempt: 2, max: 10, delayMs: 500, error: "overloaded",
    });
    expect(mapLine({ type: "system", subtype: "permission_denied", tool_name: "Bash" }, st)).toEqual({ type: "denied", tool: "Bash" });
    mapLine({ type: "stream_event", event: { type: "message_start", message: { id: "m9" } } }, st);
    expect(mapLine({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hm" } } }, st)).toEqual({
      type: "delta", msgId: "m9", kind: "thinking", text: "", // that it thinks, never what
    });
    expect(mapLine({ type: "assistant", error: "authentication_failed", message: { id: "x", content: [{ type: "text", text: "Not logged in" }] } }, st)).toMatchObject({
      type: "message", text: "Not logged in", error: "authentication_failed",
    });
    const long = mapLine({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "x".repeat(5000) }] }] } }, st);
    expect(long?.type === "tool_result" && long.preview.length).toBe(TOOL_RESULT_PREVIEW_MAX + 1);
    expect(st.unknown).toBe(0);
  });

  test("a message carries the model that answered, except <synthetic>", () => {
    const st = newMapState();
    const line = (model: string) => ({ type: "assistant", message: { id: "m1", model, content: [{ type: "text", text: "hi" }] } });
    expect(mapLine(line("gpt-5.5"), st)).toMatchObject({ type: "message", model: "gpt-5.5" });
    expect(mapLine(line("<synthetic>"), st)).not.toHaveProperty("model");
    expect(mapLine({ type: "assistant", message: { id: "m2", content: [] } }, st)).not.toHaveProperty("model");
  });

  test("unknown types and odd input are counted, return null, never throw", () => {
    const st = newMapState();
    for (const odd of [null, 42, "x", [], {}, { type: "keep_alive" }, { type: "system", subtype: "brand_new" }, { type: "stream_event" }, { type: "assistant", message: null }]) {
      expect(() => mapLine(odd, st)).not.toThrow();
    }
    expect(st.unknown).toBe(7); // the two stream_event/assistant shapes are known types
    expect(mapLine({ type: "system", subtype: "init" }, st)).toMatchObject({ type: "meta", unknown: 7, toolsCount: 0, capabilities: [] });
  });

  test("a multi-call turn reads the last main-thread call's fill, not the summed result usage (T-877)", () => {
    const st = newMapState();
    const call = (id: string, input: number, read: number, write: number, extra: Record<string, unknown> = {}) =>
      mapLine({ type: "assistant", ...extra, message: { id, content: [], usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: 50 } } }, st);
    call("m1", 10, 200_000, 40_000);
    call("m2", 5, 240_000, 10_000);
    call("w1", 1, 900_000, 0, { parent_tool_use_id: "toolu_1" }); // a subagent's call is not this context
    call("m3", 0, 0, 0); // a <synthetic> line's zero usage keeps the last real call
    // The CLI sums every call: 1,285,000 tokens, more than the 1M window, which read as 100% before.
    const summed = { input_tokens: 15, cache_read_input_tokens: 1_200_000, cache_creation_input_tokens: 85_000 };
    const end = mapLine({ type: "result", subtype: "success", usage: summed, modelUsage: { m: { contextWindow: 1_000_000 } } }, st);
    expect(end).toMatchObject({ type: "turn_end", contextPct: 25 }); // 5 + 240,000 + 10,000 of 1M
    expect(st.lastCall).toBeUndefined();
    // The next turn without assistant usage falls back to the result's own usage.
    expect(mapLine({ type: "result", subtype: "success", usage: { input_tokens: 100_000 }, modelUsage: { m: { contextWindow: 1_000_000 } } }, st)).toMatchObject({ contextPct: 10 });
  });
});

const delta = (msgId: string, text: string, kind: "text" | "thinking" = "text"): UiEvent => ({ type: "delta", msgId, kind, text });
const notice = (text: string): UiEvent => ({ type: "notice", text });

describe("Ring", () => {
  test("merges consecutive deltas of one message and kind only", () => {
    const r = new Ring();
    for (const e of [delta("m1", "a"), delta("m1", "b"), delta("m1", "t", "thinking"), delta("m1", "c"), notice("n"), delta("m1", "d"), delta("m2", "e")]) r.push(e);
    expect(r.snapshot().map((e) => (e.type === "delta" ? e.text : "|"))).toEqual(["ab", "t", "c", "|", "d", "e"]);
  });

  test("merging doesn't mutate the pushed event or an earlier snapshot", () => {
    const r = new Ring();
    const first = delta("m1", "a");
    r.push(first);
    const before = r.snapshot();
    r.push(delta("m1", "b"));
    expect(first).toEqual(delta("m1", "a"));
    expect(before).toEqual([delta("m1", "a")]);
    expect(r.snapshot()).toEqual([delta("m1", "ab")]);
  });

  test("event cap drops the oldest", () => {
    const r = new Ring(3);
    for (let i = 0; i < 7; i++) r.push(notice(`n${i}`));
    expect(r.snapshot()).toEqual([notice("n4"), notice("n5"), notice("n6")]);
  });

  test("byte cap drops the oldest, counts merged text, and keeps at least the newest", () => {
    const r = new Ring(2000, 200);
    for (let i = 0; i < 10; i++) r.push(notice(`${i}`.padEnd(40, "x")));
    expect(r.size).toBeLessThanOrEqual(200);
    expect(r.snapshot().at(-1)).toEqual(notice("9".padEnd(40, "x")));
    for (let i = 0; i < 10; i++) r.push(delta("m1", "y".repeat(30)));
    expect(r.snapshot()).toHaveLength(1);
    expect(r.size).toBe(JSON.stringify(r.snapshot()[0]).length);
  });

  test("the default caps are 2,000 events and 2 MiB", () => {
    const r = new Ring();
    for (let i = 0; i < 2100; i++) r.push(notice(String(i)));
    expect(r.snapshot()).toHaveLength(2000);
    for (let i = 0; i < 40; i++) r.push(notice("z".repeat(100_000)));
    expect(r.size).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  test("a started lifecycle begins a new turn", () => {
    const r = new Ring();
    r.push(tool("t0"));
    r.push({ type: "lifecycle", commandUuid: "u", state: "queued" });
    expect(r.snapshot()).toHaveLength(2);
    r.push({ type: "lifecycle", commandUuid: "u", state: "started" });
    expect(r.snapshot()).toHaveLength(1);
  });
});

const tool = (id: string): UiEvent => ({ type: "message", msgId: "m", text: "", toolUses: [{ id, name: "Bash", input: {} }] });

describe("OpenCalls", () => {
  test("lists calls without a result; a started lifecycle begins a new turn", () => {
    const c = new OpenCalls();
    for (const e of [tool("t0"), { type: "lifecycle", commandUuid: "u", state: "started" } as UiEvent, tool("t1"), tool("t2")]) c.track(e);
    c.track({ type: "tool_result", toolUseId: "t1", isError: false, preview: "" });
    expect(c.list().map((t) => t.id)).toEqual(["t2"]);
  });

  test("a call stays open after the ring evicted its message", () => {
    const r = new Ring(3);
    const c = new OpenCalls();
    for (const e of [tool("long"), ...Array.from({ length: 10 }, (_, i) => notice(`n${i}`))]) {
      r.push(e);
      c.track(e);
    }
    expect(r.snapshot().some((e) => e.type === "message")).toBe(false);
    expect(c.list().map((t) => t.id)).toEqual(["long"]);
  });
});

describe("chatArgv", () => {
  test("new: base flags, session id, stdio permission tool, options in order", () => {
    expect(chatArgv({ id: SID, mode: "new", agent: "manager", model: "opus", mcpConfig: "{}", settingsJson: "{\"hooks\":{}}", addDirs: ["/b1", "/b2"] })).toEqual([
      ...CHAT_BASE_ARGV, "--session-id", SID, "--agent", "manager", "--model", "opus", "--mcp-config", "{}",
      "--permission-prompt-tool", "stdio", "--settings", "{\"hooks\":{}}", "--add-dir", "/b1", "--add-dir", "/b2",
    ]);
  });

  test("resume and fork", () => {
    expect(chatArgv({ id: SID, mode: "resume" })).toEqual([...CHAT_BASE_ARGV, "--resume", SID, "--permission-prompt-tool", "stdio"]);
    expect(chatArgv({ id: SID, mode: "fork" })).toEqual([...CHAT_BASE_ARGV, "--resume", SID, "--fork-session", "--permission-prompt-tool", "stdio"]);
  });

  test("a bad agent or model is a 400, so a value can't smuggle in a flag", () => {
    for (const bad of ["--dangerously-skip-permissions", "-x", "a b", "a/b", "x".repeat(65)]) {
      expect(() => chatArgv({ id: SID, mode: "new", agent: bad })).toThrow(CliError);
      expect(() => chatArgv({ id: SID, mode: "new", model: bad })).toThrow(CliError);
    }
    expect(() => chatArgv({ id: SID, mode: "new", agent: "--dangerously-skip-permissions" })).toThrow("invalid agent");
    expect(chatArgv({ id: SID, mode: "new", agent: "my.agent_1:v2", model: "claude-opus-4-1" })).toContain("claude-opus-4-1");
  });

  test("--plugin-dir only when pluginDir is given, and only an absolute path", () => {
    expect(chatArgv({ id: SID, mode: "new" })).not.toContain("--plugin-dir");
    expect(chatArgv({ id: SID, mode: "new", pluginDir: "/h/.claude-manager/mod/claude-manager" }).slice(-2)).toEqual(["--plugin-dir", "/h/.claude-manager/mod/claude-manager"]);
    for (const bad of ["--dangerously-skip-permissions", "rel/dir", "/a\0b"]) expect(() => chatArgv({ id: SID, mode: "new", pluginDir: bad })).toThrow(/invalid plugin dir/);
  });
});

describe("permission adapter", () => {
  const raw = { type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "toolu_1", agent_id: "a1" } };

  test("parses can_use_tool only", () => {
    expect(parsePermissionRequest(raw)).toEqual({ requestId: "p1", toolName: "Bash", input: { command: "ls" }, toolUseId: "toolu_1", agentId: "a1", suggestions: [] });
    expect(parsePermissionRequest({ type: "control_request", request_id: "i", request: { subtype: "interrupt" } })).toBeNull();
    expect(parsePermissionRequest({ type: "assistant" })).toBeNull();
  });

  test("allow always carries updatedInput; deny carries the message", () => {
    const req = parsePermissionRequest(raw)!;
    expect(permissionResponse(req, { behavior: "allow" })).toEqual({
      type: "control_response", response: { subtype: "success", request_id: "p1", response: { behavior: "allow", updatedInput: { command: "ls" } } },
    });
    expect(permissionResponse(req, { behavior: "allow", updatedInput: { command: "pwd" } }).response.response.updatedInput).toEqual({ command: "pwd" });
    expect(permissionResponse(req, { behavior: "deny", message: "no" }).response.response).toEqual({ behavior: "deny", message: "no" });
  });
});

/** Lines of a real capture (test/fixtures/stream-json/real), sent by claude (`out`) or by the host (`in`). */
async function realLines(name: string, dir: "in" | "out"): Promise<any[]> {
  const text = await Bun.file(join(FIXTURES, "real", `${name}.jsonl`)).text();
  return text.trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.dir === dir);
}

describe("real captures (claude 2.1.335)", () => {
  test("init maps slash commands, skills and the permission mode", async () => {
    const init = (await realLines("approval-setmode", "out")).find((m) => m.subtype === "init");
    const ev = mapLine(init) as Extract<UiEvent, { type: "meta" }>;
    expect(ev.type).toBe("meta");
    expect(ev.slashCommands).toEqual(init.slash_commands);
    expect(ev.slashCommands?.length).toBeGreaterThan(0);
    expect(ev.skills).toEqual(init.skills);
    expect(ev.permissionMode).toBe("default");
  });

  test("a Write approval carries its setMode suggestion; allow with updatedPermissions goes back verbatim", async () => {
    const req = parsePermissionRequest((await realLines("approval-setmode", "out")).find((m) => m.request?.subtype === "can_use_tool"))!;
    expect(req.suggestions).toEqual([{ type: "setMode", mode: "acceptEdits", destination: "session" }]);
    const res = permissionResponse(req, { behavior: "allow", updatedPermissions: req.suggestions });
    expect(res.response.response.updatedPermissions).toEqual(req.suggestions);
    const sent = (await realLines("approval-setmode", "in")).find((m) => m.type === "control_response");
    expect(sent.response.response.updatedPermissions).toEqual(req.suggestions); // what the real CLI accepted
    expect(permissionResponse(req, { behavior: "allow" }).response.response).not.toHaveProperty("updatedPermissions");
  });

  test("a Bash approval carries addRules and addDirectories suggestions", async () => {
    const req = parsePermissionRequest((await realLines("approval-bash-rules", "out"))[0])!;
    expect(req.suggestions.map((s) => s.type)).toEqual(["addRules", "addDirectories"]);
    expect(req.suggestions[0]).toMatchObject({ behavior: "allow", destination: "localSettings", rules: [{ toolName: "Bash" }] });
  });

  test("/clear: conversation_reset is silent and the next init carries a new session id", async () => {
    const lines = await realLines("clear", "out");
    const st = newMapState();
    const events = lines.map((l) => mapLine(l, st));
    const metas = events.filter((e): e is Extract<UiEvent, { type: "meta" }> => e?.type === "meta");
    expect(metas.length).toBeGreaterThanOrEqual(1);
    expect(metas[0]!.sessionId).not.toBe(lines.find((l) => l.type === "command_lifecycle")!.session_id);
    expect(st.unknown).toBe(0);
    expect(mapLine(lines.find((l) => l.type === "conversation_reset"), st)).toBeNull();
    expect(st.unknown).toBe(0);
  });

  test("the set_permission_mode ack is {mode}", async () => {
    const lines = [...(await realLines("approval-setmode", "in")), ...(await realLines("approval-setmode", "out"))];
    expect(lines.find((m) => m.request?.subtype === "set_permission_mode").request.mode).toBe("acceptEdits");
    expect(lines.find((m) => m.response?.request_id === "cm-mode-1").response).toEqual({ subtype: "success", request_id: "cm-mode-1", response: { mode: "acceptEdits" } });
  });
});

describe("mode events", () => {
  test("a status line with permissionMode maps to a mode event (real capture); one without stays silent", async () => {
    const lines = await realLines("approval-setmode", "out");
    const withMode = lines.find((m) => m.subtype === "status" && m.permissionMode);
    expect(mapLine(withMode)).toEqual({ type: "mode", permissionMode: "acceptEdits" });
    const st = newMapState();
    expect(mapLine(lines.find((m) => m.subtype === "status" && !m.permissionMode), st)).toBeNull();
    expect(st.unknown).toBe(0);
  });
});

describe("images on user and tool_result events", () => {
  const REAL = join(FIXTURES, "real", "approval-setmode.jsonl");
  const realLine = async (n: number) => JSON.parse((await Bun.file(REAL).text()).split("\n")[n - 1]!);
  const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; // test-only: the 1x1 PNG of that capture
  const sha = new Bun.CryptoHasher("sha256").update(Buffer.from(PNG_B64, "base64")).digest("hex");

  test("the replayed user turn keeps its image (real capture line 6), keyed by sha256; clients never get the base64", async () => {
    const ev = mapLine(await realLine(6), newMapState());
    expect(ev).toMatchObject({ type: "user", uuid: "fed1bb9f-7331-43e6-9a61-13bff93df5fd", text: expect.stringContaining("Name this image") });
    const images = (ev as Extract<UiEvent, { type: "user" }>).images!;
    expect(images).toEqual([{ key: sha, mime: "image/png", size: 70, data: PNG_B64 }]);
    expect(publicEvent(ev!)).toMatchObject({ images: [{ key: sha, mime: "image/png", size: 70 }] });
    const st = newMapState();
    st.sent = { "fed1bb9f-7331-43e6-9a61-13bff93df5fd": [{ key: sha, mime: "image/png", size: 70, name: "shot.png" }] };
    expect((mapLine(await realLine(6), st) as Extract<UiEvent, { type: "user" }>).images![0]!.name).toBe("shot.png"); // the owner's file name, noted at send
    expect(JSON.stringify(publicEvent(ev!))).not.toContain(PNG_B64);
  });

  test("an echo without the images gets the refs noted at send, once", () => {
    const st = newMapState();
    st.sent = { "u-9": [{ key: sha, mime: "image/png", size: 70 }] };
    const echo = { type: "user", isReplay: true, uuid: "u-9", message: { role: "user", content: "look" } };
    expect(mapLine(echo, st)).toEqual({ type: "user", uuid: "u-9", text: "look", images: [{ key: sha, mime: "image/png", size: 70 }] });
    expect(st.sent["u-9"]).toBeUndefined();
    expect(mapLine(echo, st)).toEqual({ type: "user", uuid: "u-9", text: "look" });
  });

  const imageBlock = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
  const SHRUNK_B64 = Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from("small")]).toString("base64"); // test-only: stands for Claude Code's shrunken copy

  test("an echo with a shrunken copy keeps the picture noted at send, with no bytes to store again", () => {
    const st = newMapState();
    st.sent = { "u-9": [{ key: sha, mime: "image/png", size: 70, name: "wide.png" }] };
    const echo = { type: "user", isReplay: true, uuid: "u-9", message: { role: "user", content: [imageBlock(SHRUNK_B64)] } };
    expect((mapLine(echo, st) as Extract<UiEvent, { type: "user" }>).images).toEqual([{ key: sha, mime: "image/png", size: 70, name: "wide.png" }]);
  });

  test("an echo with more images than noted keeps the noted ones and takes the rest from the echo", () => {
    const st = newMapState();
    st.sent = { "u-9": [{ key: sha, mime: "image/png", size: 70 }] };
    const echo = { type: "user", isReplay: true, uuid: "u-9", message: { role: "user", content: [imageBlock(SHRUNK_B64), imageBlock(PNG_B64)] } };
    expect((mapLine(echo, st) as Extract<UiEvent, { type: "user" }>).images).toEqual([{ key: sha, mime: "image/png", size: 70 }, { key: sha, mime: "image/png", size: 70, data: PNG_B64 }]);
  });

  test("a tool result's screenshot rides on the tool_result event", () => {
    const line = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_s", content: [{ type: "text", text: "shot" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } }] }] } };
    const ev = mapLine(line, newMapState());
    expect(ev).toMatchObject({ type: "tool_result", toolUseId: "toolu_s", preview: "shot", images: [{ key: sha, mime: "image/png", size: 70 }] });
  });
});

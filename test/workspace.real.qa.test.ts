import { describe, expect, test } from "bun:test";
import { applyEvent, emptyChat, type WireEvent } from "../src/web/lib/managers.model.ts";

// Real QA against claude 2.1.335 (haiku, logged-in): when the model thinks first, the CLI emits one `assistant` line per
// content block, all with the same message id: [thinking] (host maps it to text ""), then [text] / [tool_use].
const msg = (msgId: string, text: string, toolUses: { id: string; name: string; input: unknown }[] = []) => ({ type: "message", msgId, text, toolUses }) as unknown as WireEvent;
const run = (...evs: WireEvent[]) => evs.reduce(applyEvent, emptyChat());

describe("one Claude message split over several assistant lines (thinking first)", () => {
  test("the text line after a thinking-only line with the same id still shows the reply", () => {
    const s = run(msg("msg_1", ""), msg("msg_1", "1\n2\n3"));
    expect(s.messages.filter((m) => m.id === "msg_1").map((m) => m.text).join("")).toBe("1\n2\n3");
  });

  test("a tool_use line after a thinking-only line with the same id still opens the tool (approval/Changes rely on it)", () => {
    const s = run(msg("msg_2", ""), msg("msg_2", "", [{ id: "toolu_1", name: "Edit", input: { file_path: "/p/a.txt" } }]));
    expect(Object.keys(s.tools)).toContain("toolu_1");
  });
});

// Real QA: the owner's ~/.claude/settings.json has defaultMode "bypassPermissions"; the host passes no --permission-mode, so the
// chat ran in bypass (an Edit applied with no approval card) while the Mode chip read "Ask first".
describe("Mode chip label", () => {
  test("a chat running in bypassPermissions is not labelled 'Ask first'", async () => {
    const { modeLabel } = await import("../src/web/lib/workspace.model.ts");
    expect(modeLabel("bypassPermissions")).not.toBe("Ask first");
  });
});

describe("real CLI capture: thinking line, then text line, one message id", () => {
  test("replaying the captured stream shows the reply once, also when replayed twice", async () => {
    const { mapLine, newMapState } = await import("../src/host/chat.events.ts");
    const raw = (await Bun.file("test/fixtures/stream-json/real/thinking-first.jsonl").text()).split("\n").filter(Boolean);
    const st = newMapState();
    const evs = raw.map((l) => mapLine(JSON.parse(l), st)).filter((e): e is NonNullable<typeof e> => e !== null) as WireEvent[];
    const s = run(...evs, ...evs);
    const msgs = s.messages.filter((m) => m.role === "assistant");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.text).toBe("1\n2\n3\n4\n5");
  });

  test("text deltas still stream after the thinking-only line landed", () => {
    const s = run(msg("msg_3", ""), { type: "delta", msgId: "msg_3", kind: "text", text: "hi" } as unknown as WireEvent);
    expect(s.streaming.msg_3?.text).toBe("hi");
  });

  test("a tool_use line replayed does not duplicate the tool or the text", () => {
    const tu = [{ id: "toolu_9", name: "Read", input: {} }];
    const s = run(msg("msg_4", "a"), msg("msg_4", "", tu), msg("msg_4", "", tu), msg("msg_4", "a"));
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toMatchObject({ text: "a", toolIds: ["toolu_9"] });
  });
});

describe("Mode chip shows the real mode", () => {
  test("labels: known modes in plain words, unknown mode shown raw, none reads as Default", async () => {
    const { modeLabel } = await import("../src/web/lib/workspace.model.ts");
    expect(modeLabel("bypassPermissions")).toBe("Don't ask");
    expect(modeLabel("default")).toBe("Ask first");
    expect(modeLabel("acceptEdits")).toBe("Edit without asking");
    expect(modeLabel("plan")).toBe("Plan only");
    expect(modeLabel("dontAsk")).toBe("Only what's allowed"); // it skips, "Don't ask" runs: never the same words
    expect(modeLabel("auto")).not.toBe("Ask first");
    expect(modeLabel("someNewMode")).toBe("someNewMode");
    expect(modeLabel(null)).toBe("Default");
  });

  test("the picker offers bypassPermissions only behind a yes (owner order 2026-12-04: an explicit option)", async () => {
    const { MODES } = await import("../src/web/lib/workspace.model.ts");
    const { needsYes } = await import("../src/web/components/workspace.chips.tsx");
    expect(MODES.map((m) => m.value)).toContain("bypassPermissions");
    expect(MODES.filter((m) => needsYes(m.value, "default")).map((m) => m.value)).toEqual(["bypassPermissions"]);
  });

  test("a chat started without a pick passes no --permission-mode (Claude Code's own setting applies)", async () => {
    const { chatArgv } = await import("../src/host/chat.argv.ts");
    expect(chatArgv({ id: "s", mode: "new" })).not.toContain("--permission-mode");
    expect(chatArgv({ id: "s", mode: "new", permissionMode: "plan" })).toContain("--permission-mode");
  });
});

describe("last model per project", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
  test("remembers per project, forgets on default, survives broken storage", async () => {
    const { readLastModel, rememberModel } = await import("../src/web/lib/workspace.model.ts");
    const st = mem();
    expect(readLastModel("/a", st)).toBeUndefined();
    rememberModel("/a", "haiku", st);
    expect(readLastModel("/a", st)).toBe("haiku");
    expect(readLastModel("/b", st)).toBeUndefined();
    rememberModel("/a", null, st);
    expect(readLastModel("/a", st)).toBeUndefined();
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } };
    expect(readLastModel("/a", broken)).toBeUndefined();
    expect(() => rememberModel("/a", "x", broken)).not.toThrow();
  });
});

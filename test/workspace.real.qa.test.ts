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

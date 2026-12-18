import { describe, expect, test } from "bun:test";
import { NO_CHAT, NO_SELECTION, terminalMenuItems, type Say } from "../src/web/components/terminal.menu.tsx";

const make = (selection: string, chat: string | null, written: string[] = []) => {
  const calls: string[] = [];
  const term = { getSelection: () => selection, selectAll: () => calls.push("all"), clear: () => calls.push("clear"), paste: (t: string) => calls.push(`paste:${t}`), focus: () => calls.push("focus") };
  const said: Say[] = [];
  const items = terminalMenuItems({ term, chat, say: (s) => said.push(s), rename: () => calls.push("rename"), clipboard: { writeText: async (t) => void written.push(t), readText: async () => "pasted" } });
  return { items, calls, said, byId: (id: string) => items.find((i) => i.id === id)! };
};

describe("terminal context menu", () => {
  test("entries in the asked order, separators before Ask manager and Rename", () => {
    const { items } = make("x", "m1");
    expect(items.map((i) => i.label)).toEqual(["Copy", "Paste", "Select all", "Clear", "Ask manager", "Mention to manager", "Rename terminal…"]);
    expect(items.filter((i) => i.separated).map((i) => i.id)).toEqual(["ask", "rename"]);
  });
  test("with nothing selected the selection entries are disabled, the rest are not", () => {
    const { byId } = make("", "m1");
    for (const id of ["copy", "ask", "mention"]) expect(byId(id).disabled).toBe(NO_SELECTION);
    for (const id of ["paste", "all", "clear", "rename"]) expect(byId(id).disabled).toBeUndefined();
  });
  test("manager entries need an open chat", () => {
    const { byId } = make("text", null);
    expect(byId("ask").disabled).toBe(NO_CHAT);
    expect(byId("mention").disabled).toBe(NO_CHAT);
    expect(byId("copy").disabled).toBeUndefined();
  });
  test("copy writes the selection and says Copied", async () => {
    const written: string[] = [];
    const { byId, said } = make("hello", "m1", written);
    byId("copy").onSelect();
    await Promise.resolve();
    await Promise.resolve();
    expect(written).toEqual(["hello"]);
    expect(said).toEqual([{ tone: "success", text: "Copied" }]);
  });
  test("paste sends the clipboard to the terminal; select all, clear and rename act", async () => {
    const { byId, calls } = make("", null);
    byId("paste").onSelect();
    await Promise.resolve();
    await Promise.resolve();
    byId("all").onSelect();
    byId("clear").onSelect();
    byId("rename").onSelect();
    expect(calls).toEqual(["paste:pasted", "focus", "all", "clear", "rename"]);
  });
});

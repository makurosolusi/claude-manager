// #377: the desk. Answering with keys (H11), from message to message (H13), headings and names for a screen reader (H15-H18).
import { beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import { ApprovalCard } from "../src/web/components/approval.card.tsx";
import { EmptyState } from "../src/web/components/empty.state.tsx";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { newestOf, pressAnswer } from "../src/web/lib/approval.keys.ts";
import { messageStep, TOP_GAP_PX } from "../src/web/lib/chat.keys.ts";
import { MORE_SHORTCUTS } from "../src/web/lib/shortcuts.list.ts";
import { answerKeyOf, isAnswerFocusKey, messageKeyOf } from "../src/web/lib/shortcuts.ts";
import { movedText } from "../src/web/lib/workspace.dock.reorder.ts";

beforeEach(resetSession);
const noop = () => {};
const NONE = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
const approval = (over: Partial<Approval> = {}): Approval => ({ id: "a1", managerId: "m1", requestId: "r1", tool: "Bash", kind: "tool", input: { command: "git push origin main" }, createdAt: "2026-12-23T10:00:00Z", expiresAt: null, status: "pending", ...over });

describe("H11: the newest approval answers to Y and N", () => {
  const card = (over: Partial<Approval> = {}, readOnly = false) => renderToStaticMarkup(<ApprovalCard approval={approval(over)} deviceNames={{}} readOnly={readOnly} />);
  test("the card can take the focus and shows it; its two answers are marked, Always never is", () => {
    const html = card({ suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git push:*" }], behavior: "allow", destination: "localSettings" }] } as Partial<Approval>);
    expect(html).toMatch(/<article[^>]*tabindex="-1"/);
    expect(html).toMatch(/<article[^>]*class="[^"]*focus:ring-2/);
    expect([...html.matchAll(/data-answer="(\w+)"/g)].map((m) => m[1])).toEqual(["allow", "deny"]);
    expect(html).toMatch(/data-twice="true"[^>]*data-answer="allow"|data-answer="allow"[^>]*data-twice="true"/); // two presses, by key too
    expect(html.match(/<button[^>]*Always[^>]*>/)?.[0] ?? "").not.toContain("data-answer");
  });
  test("a question, an answered card and a read-only one have nothing for the keys", () => {
    for (const html of [card({ kind: "question", tool: "AskUserQuestion", input: { questions: [] } }), card({ status: "allowed" }), card({}, true)]) expect(html).not.toContain("data-answer");
  });
  test("only Y and N, plain, once per press", () => {
    expect(["y", "Y", "n", "a", "Enter"].map((key) => answerKeyOf({ ...NONE, key }))).toEqual(["allow", "allow", "deny", null, null]);
    for (const over of [{ repeat: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }]) expect(answerKeyOf({ ...NONE, key: "y", ...over })).toBeNull();
  });
  test("they press the card's own button, and only when the card itself has the focus", () => {
    const pressed: string[] = [];
    const el = { querySelector: (s: string) => ({ click: () => void pressed.push(s) }) };
    expect(pressAnswer({ ...NONE, key: "y" }, {}, el)).toBe(false); // the focus is on a button or a field in it
    expect(pressed).toEqual([]);
    expect([pressAnswer({ ...NONE, key: "y" }, el, el), pressAnswer({ ...NONE, key: "n" }, el, el)]).toEqual([true, true]);
    expect(pressed).toEqual(["[data-answer=allow]", "[data-answer=deny]"]);
  });
  test("the focus key goes to the one asked for last and is in the sheet", () => {
    expect(newestOf([["a", { at: "2026-12-23T10:00:00Z" }], ["b", { at: "2026-12-23T11:00:00Z" }], ["c", { at: "2026-12-23T09:00:00Z" }]])).toBe("b");
    expect(newestOf([])).toBeNull();
    expect(isAnswerFocusKey({ ...NONE, key: "Å", code: "KeyA", altKey: true, shiftKey: true })).toBe(true);
    expect(MORE_SHORTCUTS.map((s) => s.what)).toEqual(expect.arrayContaining(["Go to the newest approval", "Allow or refuse, on that approval", "Next or previous message", "Newest message"]));
  });
});

describe("H13: from message to message", () => {
  test("J and K step, G goes to the newest; not while typing, with another key held, or once a list used the key", () => {
    const page = { closest: () => null }, field = { closest: () => ({}) };
    expect(["j", "k", "g", "G", "x"].map((key) => messageKeyOf({ ...NONE, key }, page))).toEqual(["next", "previous", "newest", "newest", null]);
    expect([messageKeyOf({ ...NONE, key: "j" }, field), messageKeyOf({ ...NONE, key: "j", metaKey: true }, page), messageKeyOf({ ...NONE, key: "j", defaultPrevented: true }, page)]).toEqual([null, null, null]);
  });
  test("from the focused message, else from the one at the top; it stops at both ends", () => {
    const tops = [-400, -50, TOP_GAP_PX, 300];
    expect([messageStep(tops, 1, 1), messageStep(tops, -1, 1), messageStep(tops, 1, 3), messageStep(tops, -1, 0)]).toEqual([2, 0, null, null]);
    expect([messageStep(tops, 1, -1), messageStep(tops, -1, -1), messageStep([], 1, -1)]).toEqual([3, 1, null]);
  });
});

describe("H15-H18: for a screen reader", () => {
  test("each message has one heading: his with its first words, a reply with who answered", () => {
    const events = [{ type: "user", uuid: "u1", text: "Make the login page" }, ...["r1", "r2"].map((msgId) => ({ type: "message", msgId, text: `part ${msgId}`, toolUses: [] }))];
    const view = events.reduce((v, ev) => reduceView(v, ev as never), emptyView());
    const earlier = { items: [{ id: "o1", role: "user", text: "Older words", tools: [] }, { id: "o2", role: "assistant", text: "one", tools: [] }, { id: "o3", role: "assistant", text: "two", tools: [] }], before: null, loading: false, error: null };
    const html = renderToStaticMarkup(<ChatThread view={view} earlier={earlier as never} onLoadEarlier={noop} hasTranscript pending={[]} onDismissPending={noop} running={false} />);
    const heads = [...html.matchAll(/<h2 class="sr-only[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(heads).toEqual(["You: Older words", "Claude", "You: Make the login page", "Claude"]);
    expect(html.match(/data-message=""/g)).toHaveLength(4);
  });
  test("an empty place is no heading and no area", () => {
    const html = renderToStaticMarkup(<EmptyState title="No notes yet" />);
    expect(html).toContain("No notes yet");
    expect(html).not.toMatch(/<h\d|<section/);
  });
  test("the areas have names", () => {
    const html = renderToStaticMarkup(<WorkspaceFrame rail={() => null} title="Login page" newChatHref="#/workspace" open setOpen={noop}>chat</WorkspaceFrame>);
    expect(html).toMatch(/role="region"[^>]*aria-label="Chat"|aria-label="Chat"[^>]*role="region"/);
    expect(html).toContain('role="dialog" aria-modal="true" aria-label="Projects and chats"');
  });
  test("a moved widget is said with its new place", () => {
    expect(movedText("coming", ["work", "coming", "files"], ["work", "coming", "files"])).toBe("Reminders moved to position 2 of 3");
  });
});

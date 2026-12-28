// #455 (T-1202, job D): notes say which task they are about, the report is split per task, a chosen task hides the others.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Topic } from "../src/board/board.types.ts";
import { MessageList } from "../src/web/components/manager.chat.list.tsx";
import { emptyView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { asks, sectionsOf, topicsOf } from "../src/web/lib/answer.topic.ts";
import { applyEvents, emptyChat } from "../src/web/lib/managers.model.ts";

const topics: Topic[] = [
  { id: 1, name: "Login page", hue: 0, steps: [11], runs: [] },
  { id: 2, name: "Sleep report", hue: 1, steps: [], runs: [] },
];
const user = { type: "user", uuid: "u1", text: "two jobs please" };
const say = (msgId: string, text: string, task?: number) => ({
  type: "message", msgId, text,
  toolUses: task === undefined ? [] : [{ id: `c${msgId}`, name: "Agent", input: { description: "build it", prompt: `task: T-${task}` } }],
});
const chatOf = (...events: object[]) => applyEvents(emptyChat(), events);
const viewOf = (...events: object[]): ChatView => ({ ...emptyView(), chat: chatOf(...events) });

const earlier = { items: [], before: null, loading: false, error: null };
const thread = (view: ChatView, extra: { only?: number; restarts?: { key: string; text: string; at: string }[]; topics?: Topic[] } = {}) =>
  renderToStaticMarkup(<ChatThread view={view} earlier={earlier} onLoadEarlier={() => {}} hasTranscript={false} pending={[]} onDismissPending={() => {}} running={false} topics={topics} {...extra} />);
const count = (html: string, part: string) => html.split(part).length - 1;

const partsOf = (...events: object[]) => {
  const chat = chatOf(...events);
  return [...topicsOf(chat.messages, topics, { tools: chat.tools })].map(([id, a]) => [id, a.texts.flat().map((p) => [p.topic?.id, p.named])]);
};

describe("which task a note is about", () => {
  test("the marker, else the call after it, else the note before; the name shows where the task changes", () => {
    expect(partsOf(user, say("m1", "[T-1] Looking at the form.", 2), say("m2", "Still on it."), say("m3", "Now the report.", 2), say("m4", "[T-11] A step of the first."))).toEqual([
      ["m1", [[1, true]]],
      ["m2", [[1, false]]],
      ["m3", [[2, true]]],
      ["m4", [[1, true]]],
    ]);
  });

  test("an unknown id gives no label, and a new turn starts without one", () => {
    expect(partsOf(user, say("m1", "[T-99] Elsewhere."), say("m2", "[T-1] Here."), { ...user, uuid: "u2" }, say("m3", "Fresh."))).toEqual([
      ["m1", [[undefined, false]]],
      ["m2", [[1, true]]],
      ["m3", [[undefined, false]]],
    ]);
  });

  test("a new title of a request draws its message again", () => {
    const chat = chatOf(user, say("m1", "[T-1] Form."));
    const key = (list: Topic[]) => topicsOf(chat.messages, list).get("m1")!.key;
    expect(key([{ ...topics[0]!, title: "A new title" }])).not.toBe(key(topics));
  });

  test("sectionsOf cuts at the marks and keeps what stands before the first", () => {
    expect(sectionsOf("Hello\nA\nB", [{ at: 6, id: 1 }, { at: 8, id: 2 }])).toEqual([{ text: "Hello" }, { id: 1, text: "A" }, { id: 2, text: "B" }]);
  });

  test("a question ends a line with a question mark", () => {
    expect(asks("Which one do you want?\nI can wait.")).toBe(true);
    expect(asks("Open /x?page=2 to see it.")).toBe(false);
  });
});

describe("merged lines", () => {
  const line = (text: string, marks?: { at: number; id: number }[]) => ({ type: "message", msgId: "m1", text, toolUses: [], ...(marks ? { marks } : {}) });

  test("a later line's marks move with its text, and a replay adds nothing", () => {
    const once = chatOf(line("First.", [{ at: 0, id: 1 }]), line("Second.", [{ at: 0, id: 2 }]));
    expect(once.messages[0]!.text).toBe("First.\nSecond.");
    expect(once.messages[0]!.marks).toEqual([{ at: 0, id: 1 }, { at: 7, id: 2 }]);
    expect(applyEvents(once, [line("Second.", [{ at: 0, id: 2 }])]).messages).toBe(once.messages);
  });

  test("an older host's markers are taken off in the page", () => {
    const chat = chatOf(line("[T-1] First."), line("[T-2] Second."));
    expect(chat.messages[0]!.text).toBe("First.\nSecond.");
    expect(chat.messages[0]!.marks).toEqual([{ at: 0, id: 1 }, { at: 7, id: 2 }]);
  });
});

describe("the chat", () => {
  test("a divider names the task where it changes, then only the bar and a name for a screen reader", () => {
    const html = thread(viewOf(user, say("m1", "[T-1] Form.", 1), say("m2", "More.", 1), say("m3", "[T-2] Report.", 2), say("m4", "All done.")));
    expect(count(html, 'data-topic="1"')).toBe(1);
    expect(count(html, 'data-topic="2"')).toBe(1);
    expect(html).toContain("text-(--bot-teal)");
    expect(count(html, 'sr-only">About: </span>Login page')).toBe(1);
    expect(html).toContain("About: Login page</span>"); // the second note of the task
  });

  test("no topic known: exactly as without topics", () => {
    const view = viewOf(user, say("m1", "Looking.", 77), say("m2", "All done."));
    expect(thread(view)).toBe(thread(view, { topics: [] }));
  });

  test("a report has one section per task, with its name and without the heading that repeats it", () => {
    const html = thread(viewOf(user, say("m1", "Working.", 1), say("m2", "## [T-1] Login page\nDone: the form.\n\n## [T-2] Next\nNot yet: the file.")));
    const report = html.slice(html.indexOf('data-voice="report"'));
    expect(count(report, "<section")).toBe(2);
    expect(report).toContain("Login page");
    expect(report).toContain("Sleep report");
    expect(count(report, "Login page</span>")).toBe(1);
    expect(report).not.toContain(">Login page</h2>");
    expect(report).toContain("Next</h2>"); // a heading that says something else stays
  });

  test("a chosen task shows only its notes; his message, questions and errors stay", () => {
    const view = viewOf(
      user,
      say("m1", "[T-1] Form note.", 1),
      say("m2", "[T-2] Report note.", 2),
      say("m3", "[T-2] Which colour do you want?", 2),
      { ...say("m4", "[T-2] It broke.", 2), error: "boom happened" },
      say("m5", "## [T-1]\nLogin finished.\n\n## [T-2]\nReport finished."),
    );
    const html = thread(view, { only: 1 });
    for (const kept of ["two jobs please", "Form note.", "Which colour do you want?", "boom happened", "Login finished."]) expect(html).toContain(kept);
    for (const hidden of ["Report note.", "Report finished."]) expect(html).not.toContain(hidden);
    expect(thread(view)).toContain("Report note.");
  });
});

describe("a restart row", () => {
  const restarts = [{ key: "restart:x", text: "Restarted after crash", at: "2026-12-24T09:30:00Z" }];
  const at = (h: string) => Date.parse(`2026-12-24T${h}:00Z`);
  const view = viewOf({ ...user, at: at("09:00") }, { ...say("m1", "Before."), at: at("09:10") }, { ...user, uuid: "u2", text: "after it", at: at("10:00") });
  const order = (html: string) => [html.indexOf("Before."), html.indexOf("Restarted after crash"), html.indexOf("after it")];

  test("stands at its time in the workspace chat and in the manager's page", () => {
    const list = renderToStaticMarkup(<MessageList view={view} earlier={earlier} onLoadEarlier={() => {}} pending={[]} onDismissPending={() => {}} hasTranscript={false} restarts={restarts} />);
    for (const html of [thread(view, { restarts }), list]) {
      const [before, row, after] = order(html);
      expect(before).toBeLessThan(row!);
      expect(row).toBeLessThan(after!);
      expect(count(html, "Restarted after crash")).toBe(1);
    }
  });
});

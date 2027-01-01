// T-1421 (docs/plans/chat-reply.md, Stage 4): Reply on one task's part of an answer, on the page.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Topic } from "../src/board/board.types.ts";
import { takeMarks } from "../src/managers/topic.mark.ts";
import { replyBlock, splitReply, type ReplyRef } from "../src/tasks/reply.line.ts";
import { emptyView, reduceView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { SentText } from "../src/web/components/pointing.chip.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { ReplyStrip } from "../src/web/components/workspace.reply.to.tsx";
import { dropCarried, getReply, sendWithReply, setReply, takeReply } from "../src/web/lib/chat.reply.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const stored = new Map<string, string>();
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeAll(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, writable: true,
    value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) },
  });
});
afterAll(() => { if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage); else delete (globalThis as { localStorage?: Storage }).localStorage; });
beforeEach(() => { setReply("c1", null); });

const topics: Topic[] = [
  { id: 1, name: "Login page", hue: 0, steps: [11], runs: [] },
  { id: 2, name: "Sleep report", hue: 1, steps: [], runs: [] },
];
const noop = () => {};
const emptyBox = () => "";
const NO_EARLIER = { items: [], before: null, loading: false, error: null };
const asked = { type: "user", uuid: "u1", text: "two jobs please" };
const say = (msgId: string, text: string, toolUses: object[] = []) => ({ type: "message", msgId, text, toolUses });
const work = say("m0", "", [{ id: "c0", name: "Bash", input: { command: "bun test" } }]);
const REPORT = "## [T-1]\nLogin is done.\n\n## [T-2]\nThe file is missing.";
const viewOf = (...events: object[]) => events.reduce<ChatView>((v, ev) => reduceView(v, ev as never), emptyView());

interface More { only?: number; topics?: Topic[]; earlier?: object[]; pending?: { key: string; text: string }[]; chatId?: string }
const draw = (events: object[], more: More = {}) => (
  <ChatThread view={viewOf(...events)} earlier={{ ...NO_EARLIER, items: more.earlier ?? [] } as never} onLoadEarlier={noop} hasTranscript={false} pending={more.pending ?? []} onDismissPending={noop} running={false} chatId={"chatId" in more ? more.chatId : "c1"} topics={more.topics ?? topics} only={more.only} />
);
const html = (events: object[], more?: More) => renderToStaticMarkup(draw(events, more));
const namesOf = (page: string) => [...page.matchAll(/data-reply-button="[^"]*" aria-label="(Reply[^"]*)"/g)].map((m) => m[1]!).filter((n) => n !== "Reply to: two jobs please");

/** Draws the chat, runs `act` on it and takes it down again. */
async function drawn(act: (box: HTMLElement, show: (node: ReturnType<typeof draw>) => void) => void | Promise<void>) {
  const restoreDom = installTinyDom();
  const box = tinyBox();
  const root = createRoot(box);
  try {
    await act(box, (node) => flushSync(() => root.render(node)));
  } finally {
    flushSync(() => root.unmount());
    await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
    restoreDom();
  }
}

const part: ReplyRef = { id: "m1", mine: false, at: null, text: "Login is done.\nThe file is missing.", part: "The file is missing.", task: 2 };

describe("the buttons", () => {
  test("no task: only the message's own, as before", () => {
    expect(namesOf(html([asked, say("m1", "All done.")]))).toEqual(["Reply to: All done."]);
  });

  test("one task: only the message's own, and it carries the task", async () => {
    const events = [asked, say("m1", "[T-11] A step is done.")];
    expect(namesOf(html(events))).toEqual(["Reply to Login page: A step is done."]);
    await drawn((box, show) => {
      show(draw(events));
      press(box, "Reply to Login page: A step is done.");
      expect(getReply("c1")).toEqual({ id: "m1", mine: false, at: null, text: "A step is done.", task: 1 });
    });
  });

  test("a report about two tasks: one on each section, and the message's own carries none", async () => {
    const events = [asked, work, say("m1", REPORT)];
    const page = html(events);
    expect(page).toContain('data-voice="report"');
    expect(namesOf(page)).toEqual(["Reply to Login page: Login is done.", "Reply to Sleep report: The file is missing.", expect.stringMatching(/^Reply to: /)]);
    await drawn((box, show) => {
      show(draw(events));
      press(box, "Reply to Sleep report: The file is missing.");
      expect(getReply("c1")).toMatchObject({ id: "m1", mine: false, part: "The file is missing.", task: 2 });
      expect(replyBlock(getReply("c1")!)).toBe("[Replying to part of your message (m1) about T-2]\n> The file is missing.\n\n");
      press(box, namesOf(page)[2]!);
      expect(getReply("c1")).not.toHaveProperty("task");
      expect(getReply("c1")).not.toHaveProperty("part");
    });
  });

  test("notes about two tasks have them too, live and loaded from before; a part about no task has none", () => {
    const text = "Hello.\n[T-1] Form note.\n[T-2] Report note.";
    const live = html([asked, say("m1", text)]);
    expect(live).not.toContain('data-voice="report"');
    const earlier = html([], { earlier: [{ id: "a1", role: "assistant", text: "Hello.\nForm note.\nReport note.", marks: [{ at: 7, id: 1 }, { at: 18, id: 2 }], tools: [], ts: null }] });
    for (const page of [live, earlier]) expect(namesOf(page)).toEqual(["Reply to Login page: Form note.", "Reply to Sleep report: Report note.", expect.stringMatching(/^Reply to: Hello\./)]);
  });

  test("a note whose every part has one gets none for the whole as well", () => {
    const text = "[T-1] Form note. [T-2] Report note.";
    const note = { ...say("m1", text, [{ id: "c1", name: "Bash", input: { command: "ls" } }]) };
    const before = (id: string, said: string) => ({ id, role: "assistant", ...takeMarks(said), tools: [], ts: null });
    for (const page of [html([asked, note, say("m2", "[T-1] Next.")]), html([], { earlier: [before("a1", text), before("a2", "[T-1] Next.")] })])
      expect(namesOf(page)).toEqual(["Reply to Login page: Form note.", "Reply to Sleep report: Report note.", "Reply to Login page: Next."]);
  });

  test("44 px on touch, shown with a mouse too, on the head of the request's block", () => {
    const section = html([asked, work, say("m1", REPORT)]).match(/<section data-topic="2".*?<\/section>/)![0];
    for (const cls of ["[@media(hover:none)]:size-11", "[&amp;_[data-reply-button]]:opacity-100!", "*:my-0!"]) expect(section).toContain(cls);
    expect(section).not.toContain("[@media(hover:hover)]:pb-6");
    // Heading, then its button, then the text: the order he sees is the order of focus.
    expect(section.indexOf("Sleep report")).toBeLessThan(section.indexOf("data-reply-button"));
    expect(section.indexOf("data-reply-button")).toBeLessThan(section.indexOf("The file is missing.</"));
  });

  test("a report about one task: one Reply, on its block's head, with its word from sm up", () => {
    const page = html([asked, work, say("m1", "## [T-1]\nLogin is done.")]);
    expect(namesOf(page)).toEqual(["Reply to Login page: Login is done."]);
    expect(page.match(/<section data-topic="1".*?<\/section>/s)![0]).toContain('<span class="max-sm:hidden">Reply</span>');
  });

  test("none where he cannot reply", () => {
    expect(namesOf(html([asked, work, say("m1", REPORT)], { chatId: undefined }))).toEqual([]);
  });
});

describe("the strip and the quote in the sent message", () => {
  test("the strip names the task with its colour, or its number while the page does not know it", () => {
    setReply("c1", part);
    const known = renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" topics={topics} />);
    expect(known).toContain('aria-label="Replying to rabbit, Sleep report"');
    expect(known).toContain("text-(--bot-teal)");
    expect(known).toContain("The file is missing.");
    expect(known).toContain("</span></span> · The file is missing.");
    const unknown = renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" />);
    expect(unknown).toContain('aria-label="Replying to rabbit, T-2"');
    expect(unknown).toContain(">T-2</span>");
  });

  test("the sent message shows it too, on its way, live and loaded from before", () => {
    const text = `${replyBlock(part)}make the file`;
    for (const page of [html([{ ...asked, text }]), html([], { pending: [{ key: "p1", text }] }), html([], { earlier: [{ id: "u0", role: "user", text, tools: [], ts: null }] })]) {
      const from = page.indexOf('data-reply-to="m1"');
      const quote = page.slice(from, page.indexOf("make the file", from));
      expect(quote).toContain("Sleep report");
      expect(quote).toContain("text-(--bot-teal)");
      expect(page).not.toContain("about T-2");
    }
    expect(html([{ ...asked, text }], { topics: [] })).toContain(">T-2</span>");
    expect(renderToStaticMarkup(<SentText text={`${replyBlock({ ...part, task: undefined })}x`}>{(t) => t}</SentText>)).not.toContain("T-2");
  });

  test("a reply that quotes a notice of the app is still his message, never a notice card", () => {
    const text = `${replyBlock({ ...part, part: "[claude-manager] New task from the owner: T-2 Sleep report" })}make the file`;
    for (const page of [html([{ ...asked, text }]), html([], { earlier: [{ id: "u0", role: "user", text, tools: [], ts: null }] })]) {
      expect(page).toContain('data-reply-to="m1"');
      expect(page).toContain("You: make the file</h2>");
      for (const card of ["You added a task", "Handled by the manager", "[claude-manager]"]) expect(page).not.toContain(card);
    }
    expect(html([{ ...asked, text: "[claude-manager] New task from the owner: T-2 Sleep report" }])).toContain("Handled by the manager");
  });

  test("a row already drawn is drawn again when the task gets its name", async () => {
    const events = [{ ...asked, text: `${replyBlock(part)}make the file` }];
    await drawn((box, show) => {
      show(draw(events, { topics: [topics[0]!] }));
      expect(markupOf(box)).toContain("T-2");
      show(draw(events));
      expect(markupOf(box)).toContain("Sleep report");
      expect(markupOf(box)).not.toContain(">T-2<");
    });
  });

  test("the quote leads to that part; a whole message leads to the message", async () => {
    await drawn((box, show) => {
      const urls: string[] = [];
      const before = globalThis.history;
      globalThis.history = { state: null, replaceState: (_: unknown, __: string, url: string) => void urls.push(decodeURIComponent(url)) } as unknown as History;
      location.hash = "#/workspace?chat=c1";
      try {
        show(draw([{ ...asked, text: `${replyBlock(part)}make the file` }, { ...asked, uuid: "u2", text: `${replyBlock({ ...part, part: undefined, text: "Whole.", id: "m9" })}all of it` }]));
        press(box, "Go to that message: Sleep report: The file is missing.");
        press(box, "Go to that message: Sleep report: Whole.");
      } finally {
        location.hash = "";
        globalThis.history = before;
      }
      expect(urls[0]).toContain("msg:m1~2/");
      expect(urls[1]).toContain("msg:m9/");
    });
  });
});

describe("the task stays with the pending reply", () => {
  test("over a reload; a broken number is left out and the reply stays", () => {
    setReply("c1", part);
    stored.set("cm.reply.again", stored.get("cm.reply.c1")!);
    expect(getReply("again")).toEqual(part);
    for (const [i, task] of [0, -3, "2", 1.5, null].entries()) {
      stored.set(`cm.reply.bad${i}`, JSON.stringify({ ...part, task }));
      const { task: _, ...rest } = part;
      expect(getReply(`bad${i}`)).toEqual(rest);
    }
  });

  test("over a failed send, a new try and a message put back in the box", async () => {
    setReply("c1", part);
    let sent = "";
    await sendWithReply("c1", "make the file", async (t) => { sent = t; return false; }, emptyBox);
    expect(splitReply(sent).reply).toMatchObject({ task: 2, part: true });
    expect(getReply("c1")).toEqual(part);
    dropCarried("c1", sent);
    expect(getReply("c1")).toBeNull();
    expect(takeReply("c1", sent, "")).toBe("make the file");
    expect(replyBlock(getReply("c1")!)).toBe(replyBlock(part));
  });

  test("words for one task never go with a reply about another part of the same message", () => {
    setReply("c1", { ...part, part: "Login is done.", task: 1 });
    takeReply("c1", `${replyBlock(part)}make the file`, "typed since");
    expect(getReply("c1")).toBeNull();
  });
});

describe("one chosen task", () => {
  const about = (uuid: string, task: number, words: string) => ({ ...asked, uuid, text: `${replyBlock({ ...part, task })}${words}` });

  test("his reply about it and the answer stay, marked or not; the answer about another one goes", () => {
    const page = html([
      about("u1", 2, "make the file"), say("m2", "On it."),
      about("u2", 2, "and the title"), say("m3", "[T-2] Title set."),
      about("u3", 1, "ship the login"), say("m4", "Shipped."),
    ], { only: 2 });
    for (const kept of ["make the file", "On it.", "and the title", "Title set.", "ship the login"]) expect(page).toContain(kept);
    expect(page).not.toContain("Shipped.");
  });

  test("a report that answers it without a marker stays; one with markers follows them", () => {
    const step = say("s1", "", [{ id: "cs1", name: "Bash", input: { command: "ls" } }]);
    expect(html([about("u1", 2, "make the file"), step, say("m2", "The file is there.")], { only: 2 })).toContain("The file is there.");
    const marked = html([about("u1", 2, "make the file"), step, say("m2", REPORT)], { only: 2 });
    expect(marked).toContain("The file is missing.</p>");
    expect(marked).not.toContain("Login is done.</p>");
    expect(namesOf(marked)).toContain("Reply to Sleep report: The file is missing.");
  });

  test("a next message that is no reply starts without a task", () => {
    expect(html([about("u1", 2, "make the file"), say("m2", "On it."), { ...asked, uuid: "u2" }, say("m3", "Fresh.")], { only: 2 })).not.toContain("Fresh.");
  });
});

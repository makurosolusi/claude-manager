// #455 (T-1202, job D): notes say which task they are about, the report is split per task, a chosen task hides the others.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Topic } from "../src/board/board.types.ts";
import { MessageList } from "../src/web/components/manager.chat.list.tsx";
import { emptyView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import type { MessageFate } from "../src/board/journey.types.ts";
import { asks, callTopics, sectionsOf, startOf, topicsOf } from "../src/web/lib/answer.topic.ts";
import { applyEvents, emptyChat } from "../src/web/lib/managers.model.ts";
import { RequestOpenContext } from "../src/web/lib/request.open.ts";

/** Both closed before the chat began, so only what the chat says puts them in play. */
const topics: Topic[] = [
  { id: 1, name: "Login page", hue: 0, steps: [11], runs: [], from: 0, to: 0 },
  { id: 2, name: "Sleep report", hue: 1, steps: [], runs: [], from: 0, to: 0 },
];
const user = { type: "user", uuid: "u1", text: "two jobs please" };
const say = (msgId: string, text: string, task?: number) => ({
  type: "message", msgId, text,
  toolUses: task === undefined ? [] : [{ id: `c${msgId}`, name: "Agent", input: { description: "build it", prompt: `task: T-${task}` } }],
});
const chatOf = (...events: object[]) => applyEvents(emptyChat(), events);
const viewOf = (...events: object[]): ChatView => ({ ...emptyView(), chat: chatOf(...events) });

const earlier = { items: [], before: null, loading: false, error: null };
/** `open`: on a page that can open a request's details. */
const thread = (view: ChatView, { open, ...extra }: { open?: boolean; only?: number; restarts?: { key: string; text: string; at: string }[]; topics?: Topic[] } = {}) =>
  renderToStaticMarkup(
    <RequestOpenContext.Provider value={open ? () => {} : null}>
      <ChatThread view={view} earlier={earlier} onLoadEarlier={() => {}} hasTranscript={false} pending={[]} onDismissPending={() => {}} running={false} topics={topics} {...extra} />
    </RequestOpenContext.Provider>,
  );
const count = (html: string, part: string) => html.split(part).length - 1;

/** A message with calls of its own: `[tool name, input]`. */
const calls = (msgId: string, text: string, ...uses: [string, object][]) => ({ type: "message", msgId, text, toolUses: uses.map(([name, input], i) => ({ id: `c${msgId}${i || ""}`, name, input })) });
const ended = (uuid: string, call: string, summary = "Agent finished") => ({ type: "user", uuid, text: `<task-notification>\n<task-id>run-${call}</task-id>\n<tool-use-id>${call}</tool-use-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>` });
const filed = (uuid: string, task: number): MessageFate => ({ uuid, at: 0, state: "working", task });
type Facts = { fates?: MessageFate[]; running?: boolean; reports?: string[]; topics?: Topic[] };
const aboutOf = (events: object[], { fates, running, reports = [], topics: list = topics }: Facts = {}) => {
  const chat = chatOf(...events);
  return topicsOf(chat.messages, list, { tools: chat.tools, fates, running, voices: new Map(reports.map((id) => [id, ["report" as const]])) });
};
/** What every text is about: a request's number, his message's uuid, or "?". */
const saidOf = (events: object[], facts?: Facts) => [...aboutOf(events, facts).values()].flatMap((a) => a.texts.flat().map((p) => (p.kind === "request" ? p.topic.id : p.kind === "message" ? p.uuid : p.pending ? "…" : "?")));

describe("what a text is about", () => {
  test("its own marker, also one of a step; the next note says it again", () => {
    expect(saidOf([user, say("m1", "[T-1] Looking at the form.", 2), say("m2", "[T-1] Still on it."), say("m3", "[T-11] A step of it.")])).toEqual([1, 1, 1]);
  });

  test("a number the page does not know is not named, never the text before it; words before the first marker neither", () => {
    expect(saidOf([user, say("m1", "[T-1] Here."), say("m2", "[T-99] Elsewhere."), say("m3", "And then.")])).toEqual([1, "?", "?"]);
    expect(saidOf([user, say("m1", "Hello.\n[T-1] Here.\n[T-2] There.")])).toEqual(["?", 1, 2]);
  });

  test("the one request its next calls name; two, or one the page does not know, is no fact", () => {
    expect(saidOf([user, say("m1", "Now the report.", 2)])).toEqual([2]);
    expect(saidOf([user, calls("m1", "Both.", ["Agent", { prompt: "task: T-1" }], ["Agent", { prompt: "task: T-2" }])])).toEqual(["?"]);
    expect(saidOf([user, say("m0", "[T-1] Here."), say("m1", "Elsewhere.", 77)])).toEqual([1, "?"]);
  });

  test("the tools of claude-manager name a request without a brief", () => {
    for (const [tool, input] of [["request_file", { into: 2 }], ["tasks_close", { ids: [2] }], ["proof_share", { task: 2 }], ["owner_question", { task: 2 }], ["request_decide", { task: 2 }], ["TaskCreate", { description: "parent: T-2" }]] as [string, object][]) {
      expect([tool, saidOf([user, calls("m1", "Next.", [tool === "TaskCreate" ? tool : `mcp__cm__${tool}`, input])])]).toEqual([tool, [2]]);
    }
    expect(saidOf([user, calls("m1", "Closing.", ["mcp__cm__tasks_close", { ids: [1, 2] }])])).toEqual(["?"]);
  });

  test("the first text after a helper ended is about what it was started for; the one after it only while nothing else is in play", () => {
    const start = [user, say("m1", "[T-1] Started.", 1)];
    const other = say("m0", "[T-2] The other.", 2);
    expect(saidOf([...start, ended("n1", "cm1"), say("m2", "It is back."), say("m3", "Checking it.")])).toEqual([1, 1, 1]);
    expect(saidOf([user, other, ...start.slice(1), ended("n1", "cm1"), say("m2", "It is back."), say("m3", "Checking it.")])).toEqual([2, 1, 1, "?"]);
    // A call nobody loaded: its summary names the request.
    expect(saidOf([ended("n1", "gone", "Agent \"T-11 A: form\" finished"), say("m2", "It is back.")])).toEqual([1]);
    expect(saidOf([...start, ended("n1", "gone"), say("m2", "It is back.")])).toEqual([1, "?"]);
    // Two that ended for two requests.
    expect(saidOf([user, other, ...start.slice(1), ended("n1", "cm1"), ended("n2", "cm0"), say("m2", "Both are back.")])).toEqual([2, 1, "?"]);
  });

  test("on screen, where no line says that a helper ended, the texts are about the same as in the stored chat", () => {
    const over = { type: "turn_end", userMessageUuid: null, costUsd: 0, durationMs: 1 };
    const back = (call: string) => ({ type: "task", phase: "notification", taskId: `run-${call}`, toolUseId: call, status: "completed" });
    const first = [user, say("m0", "[T-2] The other.", 2), say("m1", "[T-1] Started.", 1), over];
    const news = say("m2", "It is back.");
    for (const call of ["cm0", "cm1", "gone"]) expect([call, saidOf([...first, back(call), news])]).toEqual([call, saidOf([...first, ended("n1", call), news])]);
    expect(saidOf([...first, back("cm0"), news])).toEqual([2, 1, 2]);
    expect(saidOf([...first, back("cm0"), back("cm1"), news])).toEqual([2, 1, "?"]);
    // A turn nobody says the reason of; one of his begins as always.
    expect(saidOf([user, say("m1", "[T-1] Started."), over, news])).toEqual([1, "?"]);
    expect(saidOf([user, say("m1", "[T-1] Started."), over, { ...user, uuid: "u2" }, news])).toEqual([1, "u2"]);
    // While a turn is at work nothing says which text knows of it: another request is in play, its own goes on.
    const alone = [user, say("m1", "[T-1] Started.", 1)];
    expect(saidOf([...alone, back("cm1"), news])).toEqual([1, 1]);
    expect(saidOf([...alone, back("gone"), news])).toEqual([1, "?"]);
    const old = [user, say("m0", "[T-2] The other.", 2), ...Array.from({ length: 41 }, (_, i) => say(`b${i}`, "[T-1] Here."))];
    expect([saidOf([...old, news]).at(-1), saidOf([...old, back("cm0"), news]).at(-1)]).toEqual([1, "?"]);
    // One that came too late for the turn before began this one.
    expect(saidOf([...first.slice(0, -1), back("cm0"), over, news])).toEqual([2, 1, 2]);
    // The page applies the host's ring again on every reconnect.
    const ring = [...first, back("cm0"), news, back("cm1")].map((ev, at) => ({ ...ev, at: at + 1 }));
    const once = chatOf(...ring);
    const again = applyEvents(once, ring);
    expect([again.messages, again.woke, again.rested]).toEqual([once.messages, once.woke, once.rested]);
  });

  test("a helper that was handed on without a number is not about the note that stood above the call", () => {
    const on = calls("m1", "[T-1] Passing it on.", ["SendMessage", { to: "run-x", message: "go on" }]);
    expect(saidOf([user, say("m0", "[T-2] The other."), on, ended("n1", "cm1"), say("m2", "It is back.")])).toEqual([2, 1, "?"]);
    const named = calls("m1", "[T-1] Passing it on.", ["SendMessage", { to: "run-x", summary: "T-2: go on", message: "go on" }]);
    expect(saidOf([user, named, ended("n1", "cm1"), say("m2", "It is back.")])).toEqual([1, 2]);
  });

  test("the first answer to a message filed under a request, only while no other is in play", () => {
    const fates = [filed("u2", 11)];
    const next = { ...user, uuid: "u2", text: "and the form?" };
    expect(saidOf([next, say("m1", "On it."), say("m2", "More.")], { fates })).toEqual([1, 1]);
    // Two messages about different things before one answer.
    expect(saidOf([user, next, say("m1", "On it.")], { fates })).toEqual(["?"]);
    expect(saidOf([user, say("m0", "[T-2] Working."), next, say("m1", "On it.")], { fates })).toEqual([2, "?"]);
    expect(saidOf([next, say("m1", "On it.")], { fates: [...fates, filed("u2", 2)] })).toEqual(["?"]);
  });

  test("a message filed under nothing is the topic itself, whatever else is in play", () => {
    const next = { ...user, uuid: "u2", text: "how is it going?" };
    expect(saidOf([user, say("m0", "[T-2] Working."), next, say("m1", "Fine.")])).toEqual([2, "u2"]);
    const [part] = aboutOf([next, say("m1", "Fine.")]).get("m1")!.texts[0]!;
    expect(part).toEqual({ kind: "message", uuid: "u2", start: "how is it going?", text: "Fine." });
  });

  test("the start of a long message ends on a word, with a mark that it goes on", () => {
    expect(startOf("fitur percakapan bisa dibilang lancar namun masih itu ada beberapa bug yang muncul")).toBe("fitur percakapan bisa dibilang lancar namun masih itu ada…");
    expect(startOf("[Gambar 1] how is it going?")).toBe("how is it going?");
    expect(startOf("")).toBe("");
  });

  test("[re:…] names his message, and so its request; one that fits none or two is not named", () => {
    const a = { type: "user", uuid: "abc123aa-1", text: "the form" };
    const fates = [filed(a.uuid, 1)];
    const working = say("m0", "[T-2] Working.");
    expect(saidOf([a, working, say("m1", "[re:abc123] Done.")], { fates })).toEqual([2, 1]);
    expect(saidOf([a, working, say("m1", "[re:abc123] Done.")])).toEqual([2, a.uuid]);
    expect(saidOf([a, working, say("m1", "[re:ffffff] Done.")], { fates })).toEqual([2, "?"]);
    expect(saidOf([a, { ...a, uuid: "abc123bb-2" }, working, say("m1", "[re:abc123] Done.")], { fates })).toEqual([2, "?"]);
  });

  test("the text before it counts in the same turn only, and a request leaves play after 40 texts", () => {
    expect(saidOf([user, say("m1", "[T-1] Here."), say("m2", "More.")])).toEqual([1, 1]);
    expect(saidOf([user, say("m1", "[T-1] Here."), ended("n1", "gone"), say("m2", "Fresh.")])).toEqual([1, "?"]);
    const long = (n: number) => saidOf([user, say("a", "[T-2] Old."), ...Array.from({ length: n }, (_, i) => say(`b${i}`, "[T-1] Here.")), say("z", "More.")]).at(-1);
    expect([long(38), long(39), long(40)]).toEqual(["?", "?", 1]);
  });

  test("of a stored answer only its own calls count, not those of the answers after it", () => {
    const about = (mid: string, tasks: number[] = [2]) => topicsOf([
      { id: "u1", role: "user", text: "two jobs please" },
      { id: "a", mid: "m0", role: "assistant", text: "Here.", marks: [{ at: 0, id: 1 }] },
      { id: "b", mid: "m0", role: "assistant", text: "", steps: [{ id: "s0", name: "Agent", tasks: [2] }] },
      { id: "c", mid: "m1", role: "assistant", text: "Meanwhile I look at it." },
      { id: "d", mid: "m1", role: "assistant", text: "", steps: [{ id: "s1", name: "Bash" }] },
      { id: "e", mid, role: "assistant", text: "", steps: [{ id: "s2", name: "Agent", tasks }, { id: "s3", name: "Bash" }] },
    ], topics);
    const said = (m: ReturnType<typeof about>) => m.get("c")!.texts[0]![0]!.topic?.id;
    expect([said(about("m1")), said(about("m2")), said(about("m1", [1]))]).toEqual([2, undefined, 1]);
    // A step without a name of its own: known from the note of the same answer, and from one before it only while no other is in play.
    expect(callTopics(about("m1"))(["s3"]).map((t) => t.id)).toEqual([2]);
    expect(callTopics(about("m2"))(["s3"])).toEqual([]);
  });

  test("a text between two requests, one that is back and one it goes on with, is about neither alone", () => {
    const start = [user, say("m0", "[T-2] The other.", 2), say("m1", "[T-1] Started.", 1)];
    expect(saidOf([...start, ended("n1", "cm1"), say("m2", "It is back, now the other.", 2)])).toEqual([2, 1, "?"]);
    expect(saidOf([...start, ended("n1", "cm1"), say("m2", "It is back, now its review.", 1)])).toEqual([2, 1, 1]);
  });

  test("a request that was open when the first loaded message came may have been named before it", () => {
    const at = (from?: number, to?: number): Topic[] => [topics[0]!, { ...topics[1]!, from, to }];
    const events = [{ ...user, at: 100 }, { ...say("m1", "[T-1] Here."), at: 101 }, { ...say("m2", "More."), at: 102 }];
    const last = (list: Topic[], more: object[] = events) => saidOf(more, { topics: list }).at(-1);
    // The last one: from an older host, which does not say since when.
    expect([last(at(50)), last(at(50, 120)), last(at(50, 90)), last(at(101)), last(at())]).toEqual(["?", "?", 1, 1, "?"]);
    const long = [events[0]!, ...Array.from({ length: 41 }, (_, i) => say(`b${i}`, "[T-1] Here.")), say("z", "More.")];
    expect([last(at(50), long.toSpliced(1, 1)), last(at(50), long)]).toEqual(["?", 1]);
  });

  test("an unmarked report is about the one request of its turn, and about none when there were two", () => {
    const reports = ["r"];
    expect(saidOf([user, say("m1", "[T-1] Here.", 1), say("r", "All done.")], { reports })).toEqual([1, 1]);
    expect(saidOf([user, say("m1", "[T-1] Here."), say("m2", "[T-2] There."), say("r", "All done.")], { reports })).toEqual([1, 2, "?"]);
    // Another request of an earlier turn does not count against it.
    expect(saidOf([user, say("m0", "[T-2] There."), { ...user, uuid: "u2" }, say("m1", "[T-1] Here.", 1), say("r", "All done.")], { reports })).toEqual([2, 1, 1]);
    expect(saidOf([user, say("r", "Just an answer.")], { reports })).toEqual(["u1"]);
  });

  test("while a turn is written its newest text waits for its calls, and a finished text does not change with what follows", () => {
    const events = [user, say("m1", "[T-1] Here."), say("m2", "Next step.")];
    expect(saidOf(events, { running: true })).toEqual([1, "…"]);
    expect(saidOf([...events, { type: "message", msgId: "m2", text: "", toolUses: [{ id: "x", name: "Agent", input: { prompt: "task: T-2" } }] }], { running: true })).toEqual([1, 2]);
    expect(saidOf([user, say("m1", "[T-1] Here.")], { running: true })).toEqual([1]);
    const key = (list: object[]) => aboutOf(list, { running: true }).get("m1")!.key;
    expect(key([...events, say("m3", "[T-2] Later.")])).toBe(key(events));
  });

  test("calls are about what they name, else about the note before them", () => {
    const of = (events: object[], ...ids: string[]) => callTopics(aboutOf(events))(ids).map((t) => t.id);
    const bash: [string, object] = ["Bash", { command: "ls" }];
    const note = calls("m1", "[T-1] Here.", bash, ["Agent", { prompt: "task: T-2" }], ["Agent", { prompt: "task: T-1" }]);
    expect(of([user, note], "cm1")).toEqual([1]);
    expect(of([user, note], "cm1", "cm11")).toEqual([2]);
    expect(of([user, note], "cm11", "cm12")).toEqual([2, 1]);
    expect(of([user, calls("m1", "", bash)], "cm1")).toEqual([]);
    expect(of([user, calls("m1", "[T-1] Here.", ["Agent", { prompt: "task: T-99" }])], "cm1")).toEqual([]);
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
  const lines = (html: string) => html.split("data-topic-line=").slice(1).map((x) => x.slice(1, x.indexOf('"', 1)));

  test("every note has the whole line, clickable, with its time in the same line", () => {
    const html = thread(viewOf(user, { ...say("m1", "[T-1] Form."), at: 1 }, { ...say("m2", "[T-1] More."), at: 2 }, say("m3", "[T-2] Report.", 2), say("m4", "All done.")), { open: true });
    expect(count(html, 'aria-label="Open details: Login page"')).toBe(2);
    expect(html).toContain("text-(--bot-teal)");
    expect(count(html, "<time")).toBeGreaterThanOrEqual(2);
    const line = html.slice(html.indexOf('data-topic-line="request"'), html.indexOf("Form."));
    // It looks like something to click before the mouse is on it, in a browser: brighter than its line, and underlined.
    expect(line).toMatch(/class="[^"]*text-foreground underline [^"]*">Login page</);
    expect(line).toContain("truncate");
    expect(line).toContain("Working note");
    expect(line).toContain("<time");
    expect(line).toContain("shrink-0 items-center gap-1.5 whitespace-nowrap");
  });

  test("a text nobody named says so, without a click", () => {
    const html = thread(viewOf(user, calls("m1", "Both.", ["Agent", { prompt: "task: T-1" }], ["Agent", { prompt: "task: T-2" }]), say("m2", "[T-1] Done.")));
    expect(lines(html)).toEqual(["none"]); // the report's block has its own head
    expect(html).toContain('title="The manager did not say which request this is about."');
    expect(html).toMatch(/class="min-w-0 truncate">Topic not named</);
  });

  test("an answer to a message that is no request names it on top, and not again below", () => {
    const view = viewOf({ ...user, text: "how is it going?" }, { ...say("m1", "Fine."), answers: ["u1"] });
    view.chat.messages.at(-1)!.answers = ["u1"];
    const html = thread(view);
    expect(count(html, "Answering: how is it going?</span>")).toBe(1);
    expect(count(html, 'data-jump="u1"')).toBe(1);
    expect(count(thread(view, { topics: [] }), 'data-jump="u1"')).toBe(1); // the line under it, as before
  });

  test("what no fact names still says which message of his it answers, when the host recorded it; a report in its head", () => {
    const both: [string, object][] = [["Agent", { prompt: "task: T-1" }], ["Agent", { prompt: "task: T-2" }]];
    const view = (...answers: string[]) => {
      const v = viewOf({ ...user, text: "two jobs please" }, calls("m1", "Both.", ...both), { type: "user", uuid: "u2", text: "and quickly" }, say("m2", "All done."));
      if (answers.length) v.chat.messages.at(-1)!.answers = answers;
      return v;
    };
    expect(lines(thread(view())).at(-1)).toBe("none");
    const one = thread(view("u1"));
    expect(lines(one)).toEqual(["none", "message"]);
    expect(count(one, 'data-jump="u1"')).toBe(1);
    expect(one.indexOf("Answering: two jobs please</span>")).toBeLessThan(one.indexOf("All done."));
    // Two of his: the first on top, the other under the answer.
    const two = thread(view("u1", "u2"));
    expect([count(two, 'data-jump="u1"'), count(two, 'data-jump="u2"')]).toEqual([1, 1]);
    expect(lines(two)).toEqual(["none", "message"]);
    // His message is not loaded: it is said all the same.
    expect(thread(view("u9"))).toContain("Answering an earlier message of yours");
    // While it is being written nothing is said yet.
    const open = aboutOf([user, say("m1", "All done.")], { running: true });
    expect(open.get("m1")!.texts[0]![0]).toMatchObject({ kind: "none", pending: true });
  });

  test("no requests at all: no line, nothing not named", () => {
    const view = viewOf(user, say("m1", "Looking.", 77), say("m2", "All done."));
    expect(lines(thread(view, { topics: [] }))).toEqual([]);
    expect(thread(view, { topics: [] })).not.toContain("Topic not named");
  });

  test("a steps row names up to two requests and counts the rest, each its own button beside the one that opens the steps", () => {
    const use = (n: number): [string, object] => ["Bash", { description: `task: T-${n}`, command: "ls" }];
    const more: Topic[] = [...topics, { id: 3, name: "Third one", hue: 2, steps: [], runs: [] }];
    const view = viewOf(user, calls("m1", "[T-1] Here.", use(1), use(2), use(3)), say("m2", "[T-1] Done."));
    const html = thread(view, { open: true, topics: more });
    const row = html.slice(html.indexOf("aria-expanded"), html.indexOf("Done."));
    expect(row).toContain("3 work steps");
    expect(row).toContain('"Open details: Login page"');
    expect(row).toContain('"Open details: Sleep report"');
    expect(row).toContain('title="Third one"');
    expect(row).toContain("+1</span>");
    let depth = 0;
    for (const tag of html.match(/<\/?button/g)!) expect((depth += tag === "<button" ? 1 : -1)).toBeLessThan(2);
  });

  test("steps, hand-off and proof cards about nothing known say nothing", () => {
    const view = viewOf(user, calls("m1", "", ["Bash", { command: "ls" }], ["Agent", { description: "look" }]), say("m2", "[T-1] Done."));
    const html = thread(view);
    expect(html.slice(0, html.indexOf("data-topic-line"))).not.toContain("not named");
    expect(count(html, "Topic not named")).toBe(0);
    expect(count(html, 'data-topic="1"')).toBe(1);
  });

  test("hand-off and proof cards carry the request their call names", () => {
    const proof = JSON.stringify({ cmProof: 7, task: 1, kind: "picture", caption: "the form", after: { file: "a.webp", at: 1 } });
    const view = viewOf(user, calls("m1", "", ["Agent", { description: "build", prompt: "task: T-2" }], ["mcp__cm__proof_share", { task: 1 }]), { type: "tool_result", toolUseId: "cm11", ok: true, summary: proof, preview: proof });
    const html = thread(view, { open: true });
    const card = html.slice(html.indexOf("<details"), html.indexOf("</summary>"));
    expect(card).toContain('"Open details: Sleep report"');
    const figure = html.slice(html.indexOf("<figure"), html.indexOf("</figure>"));
    expect(figure).toContain('"Open details: Login page"');
  });

  test("a report that names no request says so in its head", () => {
    const html = thread(viewOf(user, say("m1", "[T-1] Here.", 1), say("m2", "[T-2] There.", 2), say("m3", "## Result\nAll of it is done.\n\n- one\n- two")));
    const report = html.slice(html.indexOf('data-voice="report"'));
    expect(report.indexOf("Topic not named")).toBeGreaterThan(0);
    expect(report.indexOf("Topic not named")).toBeLessThan(report.indexOf("All of it is done."));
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

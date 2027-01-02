// "Answer at once" on the page (docs/plans/answer-at-once-build-t2801.md, W3): where the sentence said for the manager stands, what
// is read for each chat, and the warm-up.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AtOnceRow } from "../src/web/components/at.once.row.tsx";
import { emptyView, placeRows, reduceView } from "../src/web/components/manager.session.model.tsx";
import type { PendingSend } from "../src/web/components/manager.session.actions.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { atOnceOf, lastSaidAt, loadAtOnce, stillTrue, takeAtOnce, WARM_EVERY_MS, warmAtOnce } from "../src/web/lib/at.once.ts";
import * as client from "../src/web/lib/managers.client.ts";
import * as quick from "../src/web/lib/quick.client.ts";

const earlier = { items: [], before: null, loading: false, error: null } as never;
const noop = () => {};
const RANI = { role: "manager", nickname: "Rani", title: "Manager", manager: true };
const HIS = { type: "user", uuid: "u1", text: "why is login slow" };
const ANSWER = { type: "message", msgId: "m1", text: "The query has no index.", toolUses: [] };
const row = (id: string, after: string | undefined, at = "2027-01-02T10:00:01Z") => ({ key: id, move: id, at, after, node: <AtOnceRow text={`said ${id}`} speaker={RANI} /> });

const draw = (events: object[], rows: ReturnType<typeof row>[], pending: PendingSend[] = [], only?: number, running = false) => {
  const view = events.reduce<ReturnType<typeof emptyView>>((v, e) => reduceView(v, e as never), emptyView());
  return renderToStaticMarkup(<ChatThread view={view} earlier={earlier} onLoadEarlier={noop} hasTranscript={false} pending={pending} onDismissPending={noop} running={running} restarts={rows} only={only} />);
};
const order = (html: string, ...parts: string[]) => {
  const at = parts.map((p) => html.indexOf(p));
  expect(at.every((i) => i >= 0)).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
};

describe("where the sentence stands", () => {
  test("between his message and the answer", () => {
    order(draw([HIS, ANSWER], [row("a", "u1")]), "why is login slow", "said a", "no index");
  });

  test("behind the pending bubble, and behind the message once it lands, under the same name", () => {
    const pending = [{ key: "k1", uuid: "u1", text: "why is login slow" }];
    const waiting = draw([], [row("a", "u1")], pending);
    order(waiting, "why is login slow", "said a");
    const landed = draw([HIS], [row("a", "u1")], pending);
    order(landed, "why is login slow", "said a");
    expect(landed.split("said a")).toHaveLength(2);
    for (const html of [waiting, landed]) expect(html).toContain('data-move="a" data-mine="true"');
  });

  const first = { key: "k1", uuid: "u1", text: "found it yet" };
  const second = { key: "k2", uuid: "u2", text: "what is still open" };

  test("two waiting messages: each sentence directly under its own", () => {
    order(draw([], [row("a", "u1"), row("b", "u2")], [first, second]), "found it yet", "said a", "what is still open", "said b");
    order(draw([], [row("b", "u2")], [first, second]), "found it yet", "what is still open", "said b");
  });

  test("the first is taken in while the second waits: both stay with their message", () => {
    const html = draw([{ type: "user", uuid: "u1", text: first.text }], [row("a", "u1"), row("b", "u2")], [first, second]);
    order(html, "found it yet", "said a", "what is still open", "said b");
    expect(html.split("said a")).toHaveLength(2);
  });

  test("a message that was not sent keeps its sentence below the error line", () => {
    order(draw([], [row("a", "u1")], [{ ...first, error: "offline" }, second]), "found it yet", "offline", "said a", "what is still open");
  });

  test("a follow-up goes by time: both below his message, in this order", () => {
    order(draw([HIS], [row("a", "u1"), row("b", undefined, "2027-01-02T10:00:16Z")]), "why is login slow", "said a", "said b");
  });

  test("two behind one message keep their order; an unknown message gets no row", () => {
    order(draw([HIS, ANSWER], [row("a", "u1"), row("b", "u1")]), "said a", "said b", "no index");
    expect(draw([HIS], [row("a", "gone")])).toBe(draw([HIS], []));
  });

  test("with a topic filter it stays with his message", () => {
    order(draw([HIS, ANSWER], [row("a", "u1")], [], 7), "why is login slow", "said a");
  });

  test("placeRows puts a row behind its message, whatever its time", () => {
    const shown = [{ id: "u1", ts: "2027-01-02T11:00:00Z" }, { id: "m1", ts: "2027-01-02T11:00:01Z" }];
    expect([...placeRows([{ at: "2027-01-02T10:00:00Z", after: "u1" }], shown).keys()]).toEqual(["m1"]);
    expect([...placeRows([{ at: "2027-01-02T10:00:00Z", after: "m1" }], shown).keys()]).toEqual([null]);
    expect(placeRows([{ at: "2027-01-02T10:00:00Z", after: "no" }], shown).size).toBe(0);
  });

  test("the row is muted, says who it was said for, and has no buttons", () => {
    const html = renderToStaticMarkup(<AtOnceRow text="One moment, I'm checking <b>" speaker={RANI} />);
    // The face, then the name for a screen reader only, then the words.
    order(html, 'aria-hidden="true"', ">Rani: </span>", "One moment");
    expect(html).toContain('data-avatar="manager" data-m="still" viewBox="0 0 128 128" width="20"');
    expect(html).toContain("text-muted-foreground");
    expect(html).toContain("One moment, I&#x27;m checking &lt;b&gt;");
    expect(html).toContain("Said at once by the app, while Rani was starting on it.");
    expect(html).toContain("aria-describedby");
    expect(html).not.toContain("<button");
  });
});

const item = (id: string, over: object = {}) => ({ id, after: "u1", text: `said ${id}`, at: "2027-01-02T10:00:01Z", kind: "named", ...over });
const ids = (chat: string) => atOnceOf(chat).map((i) => i.id);

describe("a follow-up only while it is true", () => {
  const items = [item("first", { at: "2027-01-02T10:00:01Z" }), item("follow", { kind: "follow", at: "2027-01-02T10:00:15Z" })] as never;
  const said = (time: string, over: object = {}) => ({ role: "assistant", text: "note", at: Date.parse(`2027-01-02T${time}Z`), ...over });
  const drawn = (working: boolean, messages: Parameters<typeof lastSaidAt>[0]) => stillTrue(items, { working, lastSaidAt: lastSaidAt(messages) }).map((i) => i.id);
  const before = said("09:59:00");

  test("stays while the manager works and wrote nothing since", () => {
    expect(drawn(true, [before])).toEqual(["first", "follow"]);
    expect(drawn(true, [])).toEqual(["first", "follow"]);
  });

  test("goes once the manager writes words, live or from the transcript", () => {
    expect(drawn(true, [before, said("10:00:20")])).toEqual(["first"]);
    expect(drawn(true, [{ role: "assistant", text: "note", ts: "2027-01-02T10:00:20Z" }])).toEqual(["first"]);
  });

  test("a tool call, his message and a system row are not words of the manager", () => {
    const others = [said("10:00:20", { text: "" }), said("10:00:21", { role: "user" }), said("10:00:22", { role: "notice" })];
    expect(drawn(true, [before, ...others])).toEqual(["first", "follow"]);
  });

  test("goes when the answer is finished, also right after a reload", () => {
    expect(drawn(false, [before])).toEqual(["first"]);
    expect(drawn(false, [])).toEqual(["first"]);
  });

  test("no sentences stay none, an unreadable time counts as the oldest", () => {
    expect(stillTrue([], { working: true })).toEqual([]);
    expect(drawn(true, [{ role: "assistant", text: "note", ts: "broken" }])).toEqual(["first", "follow"]);
  });
});

describe("the line under a waiting message", () => {
  const two = [{ key: "k1", uuid: "u1", text: "one" }, { key: "k2", uuid: "u2", text: "two" }];
  const follows = "full answer follows";
  const old = "will see it at its next step";

  test("says the full answer follows under each message with a sentence", () => {
    expect(draw([], [row("a", "u1"), row("b", "u2")], two, undefined, true).split(follows)).toHaveLength(3);
  });

  test("is the old line without a sentence", () => {
    const html = draw([], [], two, undefined, true);
    expect(html.split(old)).toHaveLength(3);
    expect(html).not.toContain(follows);
  });

  test("says sending while the message is not accepted", () => {
    const html = draw([], [row("a", "u1")], [{ key: "k1", text: "one" }], undefined, true);
    expect(html).toContain("Sending…");
    expect(html).not.toContain(follows);
  });
});

describe("what is read for a chat", () => {
  let get: ReturnType<typeof spyOn<typeof client, "call">>;
  let warn: ReturnType<typeof spyOn<Console, "warn">>;
  beforeEach(() => { get = spyOn(client, "call"); warn = spyOn(console, "warn").mockImplementation(noop); });
  afterEach(() => { get.mockRestore(); warn.mockRestore(); });
  const answer = (items: unknown) => get.mockImplementation((async () => ({ items })) as never);

  test("reads the chat's list and leaves out entries without the right fields", async () => {
    answer([item("a"), item("b", { kind: "other" }), item("c", { after: 3 }), item("d", { text: " " }), null]);
    await loadAtOnce("m/1");
    expect(get).toHaveBeenCalledWith("GET", "/api/managers/m%2F1/at-once");
    expect(ids("m/1")).toEqual(["a"]);
  });

  test("a 404 or an answer without a list is an empty list", async () => {
    get.mockImplementation((async () => { throw new Error("404"); }) as never);
    await loadAtOnce("m-404");
    answer(undefined);
    await loadAtOnce("m-none");
    expect(ids("m-404")).toEqual([]);
    expect(ids("m-none")).toEqual([]);
  });

  test("a frame replaces the list, shorter too, and a read asked before it is thrown away", async () => {
    let done!: (v: unknown) => void;
    get.mockImplementation((() => new Promise((r) => { done = r; })) as never);
    const read = loadAtOnce("m-race");
    takeAtOnce("m-race", [item("a"), item("b")]);
    takeAtOnce("m-race", [item("b")]);
    done({ items: [item("old")] });
    await read;
    expect(ids("m-race")).toEqual(["b"]);
  });

  test("a failed read leaves the list on screen as it is; a read that worked without a list empties it", async () => {
    answer([item("a"), item("b"), item("c")]);
    await loadAtOnce("m-keep");
    const shown = atOnceOf("m-keep");
    get.mockImplementation((async () => { throw new Error("offline"); }) as never);
    await loadAtOnce("m-keep");
    expect(atOnceOf("m-keep")).toBe(shown);
    answer(undefined);
    await loadAtOnce("m-keep");
    expect(ids("m-keep")).toEqual([]);
  });

  test("a frame that came while a failing read ran stays", async () => {
    let fail!: (e: Error) => void;
    get.mockImplementation((() => new Promise((_r, reject) => { fail = reject; })) as never);
    const read = loadAtOnce("m-late-fail");
    takeAtOnce("m-late-fail", [item("a")]);
    fail(new Error("offline"));
    await read;
    expect(ids("m-late-fail")).toEqual(["a"]);
  });

  test("a late answer of the former chat stays with that chat", async () => {
    let done!: (v: unknown) => void;
    get.mockImplementation((() => new Promise((r) => { done = r; })) as never);
    const read = loadAtOnce("m-former");
    done({ items: [item("a")] });
    await read;
    expect(ids("m-next")).toEqual([]);
    expect(ids("m-former")).toEqual(["a"]);
  });
});

describe("warm-up", () => {
  test("one ready per chat in a minute; a refusal shows nothing", async () => {
    const post = spyOn(quick, "postQuick").mockImplementation(async () => { throw new Error("refused"); });
    const debug = spyOn(console, "debug").mockImplementation(noop);
    const start = 1_000_000;
    for (let i = 0; i < 10; i++) warmAtOnce("m-warm", start + i);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toMatchObject({ do: "ready", managerId: "m-warm" });
    warmAtOnce("m-other", start);
    warmAtOnce("m-warm", start + WARM_EVERY_MS + 1000);
    expect(post).toHaveBeenCalledTimes(3);
    await Bun.sleep(0);
    expect(debug).toHaveBeenCalled();
    post.mockRestore();
    debug.mockRestore();
  });
});

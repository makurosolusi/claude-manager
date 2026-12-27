// Which of the owner's messages each answer is for (turn.links.ts): the rows of the table in docs/plans/chat-reply.md, stage 2.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { mapLine, newMapState, type UiEvent } from "../src/host/chat.events.ts";
import type { KeptTurn } from "../src/host/host.condense.store.ts";
import { ownWords, unreadOf } from "../src/host/manager.reattach.ts";
import { matterBlock } from "../src/tasks/matter.line.ts";
import { TurnLinkTracker, withTurnLinks, type TurnLinks } from "../src/host/turn.links.ts";
import { takeMarks } from "../src/managers/topic.mark.ts";
import type { TranscriptPage } from "../src/managers/transcript.read.ts";
import { refLine, replyBlock, splitReply, stripReply } from "../src/tasks/reply.line.ts";
import { chat as chatIn, dbs } from "./host.condense.fixture.ts";
import { regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});

const A = "aaaaaa11-0000-4000-8000-000000000001";
const B = "bbbbbb22-0000-4000-8000-000000000002";
const B2 = "bbbbbb22-0000-4000-8000-000000000003";
const APP = "cccccc33-0000-4000-8000-000000000004";
const SESSION = "5e551011-0000-4000-8000-000000000000";

const echo = (uuid: string, text: string): UiEvent => ({ type: "user", uuid, text });
const says = (msgId: string, text: string) => mapLine({ type: "assistant", message: { id: msgId, content: [{ type: "text", text }] } }, newMapState())!;
const end = (uuid: string | null, o: Partial<Extract<UiEvent, { type: "turn_end" }>> = {}): Extract<UiEvent, { type: "turn_end" }> =>
  ({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 0, terminalReason: null, userMessageUuid: uuid, ...o });

/** Runs one turn and returns what its `turn_end` carries. */
function turn(events: UiEvent[], last = end(A), session = SESSION, sent?: Record<string, KeptTurn>, logs: string[] = [], tracker = new TurnLinkTracker()): TurnLinks | undefined {
  for (const ev of [...events, last]) tracker.see("m1", ev, session, sent, (l) => logs.push(l));
  return last.links;
}

const stored = () => readFileSync(join(appDir(), "host", "turn-links", `${SESSION}.jsonl`), "utf8");

describe("the table", () => {
  test("his message opened the turn: the first answer is for it, and it was replied", () => {
    expect(turn([echo(A, "hi"), says("m1", "hello"), says("m2", "more")])).toEqual({ answers: [["m1", A]], users: { [A]: { state: "replied", reply: "m1" } } });
  });

  test("sent mid-turn and marked: replied; the opener keeps its answer", () => {
    const links = turn([echo(A, "hi"), says("m1", "working"), echo(B, `and this?${refLine(B)}`), says("m2", "[re:bbbbbb] that one")]);
    expect(links).toEqual({ answers: [["m1", A], ["m2", B]], users: { [A]: { state: "replied", reply: "m1" }, [B]: { state: "replied", reply: "m2" } } });
  });

  test("sent mid-turn, no mark: read while it was working", () => {
    expect(turn([echo(A, "hi"), says("m1", "working"), echo(B, "also"), says("m2", "done")])!.users[B]).toEqual({ state: "read" });
  });

  test("a second message read before the first answer: no answer is taken for either without a mark", () => {
    expect(turn([echo(A, "hi"), echo(B, "also"), says("m1", "both done")])).toEqual({ answers: [], users: { [A]: { state: "read" }, [B]: { state: "read" } } });
  });

  test("an app-started turn with a task note: about that request; without one, nothing", () => {
    expect(turn([says("m1", "[T-7] finished")], end(null))).toEqual({ answers: [], users: {}, app: ["m1"] });
    expect(turn([echo(APP, "[claude-manager] a note"), says("m1", "[T-7] finished")], end(APP))).toEqual({ answers: [], users: {}, app: ["m1"] });
    expect(turn([says("m1", "finished")], end(null))).toBeUndefined();
  });

  test.each<[string, Partial<Extract<UiEvent, { type: "turn_end" }>>]>([
    ["failed", { isError: true }],
    ["stopped", { cut: { by: "owner" } }],
    ["interrupted", { terminalReason: "aborted" }],
  ])("a turn that %s: no reply yet, nothing under the answer", (_name, o) => {
    expect(turn([echo(A, "hi"), says("m1", "half")], end(A, o))).toEqual({ answers: [], users: { [A]: { state: "unanswered" } } });
  });
});

describe("marks", () => {
  const mid = (ref: string, extra: UiEvent[] = []) => turn([echo(A, "hi"), says("m1", "on it"), echo(B, "b"), ...extra, says("m2", `[re:${ref}] here`)])!;

  test("one that names no message, or two, is ignored", () => {
    expect(mid("123456").users[B]).toEqual({ state: "read" });
    expect(mid("zz").users[B]).toEqual({ state: "read" });
    expect(mid("bbbbbb", [echo(B2, "b2")]).users).toMatchObject({ [B]: { state: "read" }, [B2]: { state: "read" } });
  });

  test("none of them reaches his eyes, with a task mark, a heading or a colon", () => {
    for (const text of ["[re:bbbbbb] x", "[T-3] [re:bbbbbb] x", "[re:bbbbbb][T-3] x", "[msg bbbbbb] x"]) expect(takeMarks(text).text).toBe("x");
    expect(takeMarks("## [re:bbbbbb]\nx").text).toBe("x");
    expect(takeMarks("[T-3] [re:BBBBBB] x")).toEqual({ text: "x", marks: [{ at: 0, id: 3 }], refs: ["bbbbbb"] });
  });

  test("split over stream chunks at every place", () => {
    for (const raw of ["[re:ab12cd] yes\n[msg ab12cd] no", "## [T-3] [re:ab12cd]\nok"]) {
      for (let i = 1; i < raw.length; i++) {
        const st = newMapState();
        const delta = (text: string) => mapLine({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } }, st);
        const out = [delta(raw.slice(0, i)), delta(raw.slice(i)), mapLine({ type: "stream_event", event: { type: "content_block_stop" } }, st)];
        expect(out.map((e) => (e?.type === "delta" ? e.text : "")).join("")).toBe(takeMarks(raw).text);
      }
    }
  });

  test("his ref line is not shown, searched or counted as words", () => {
    const sent = `do it${refLine(B)}`;
    expect(sent).toBe("do it\n\n[msg bbbbbb]");
    expect(stripReply(sent)).toBe("do it");
    expect(splitReply(sent)).toEqual({ reply: null, text: "do it" });
    expect(ownWords(sent, undefined)).toBe("do it");
    const st = newMapState();
    st.parts = { [B]: { len: sent.length, at: 0, his: true } };
    expect(mapLine({ type: "user", isReplay: true, uuid: B, message: { content: sent } }, st)).toEqual({ type: "user", uuid: B, text: "do it", parts: { len: 5, at: 0, his: true } });
    expect(() => refLine("nope")).toThrow("not a message uuid");
  });
});

describe("his words in an unread turn", () => {
  test("start with what he typed, not with the quoted block", () => {
    const matterText = matterBlock({ task: 7, name: "Logout", state: "done", left: 0, pieces: [{ id: "msg_1", mine: false, at: null, kind: "answer", text: "quoted" }] });
    const replyText = replyBlock({ id: "msg_1", mine: false, at: null, text: "quoted" });
    for (const block of [matterText, replyText]) expect(ownWords(`${block}ship it`, undefined)).toBe("ship it");
    expect(unreadOf(["u1"], [ownWords(`${matterText}ship it`, undefined)!]).said).toBe("ship it");
  });
});

describe("the tracker", () => {
  test("a message the app wrote is not his, also when only its start is seen; a kept one of his is", () => {
    const sent: Record<string, KeptTurn> = {
      [A]: { uuid: A, of: [A], text: "push it", app: false },
      [APP]: { uuid: APP, of: [APP], text: "[claude-manager] go on", app: true },
    };
    const started = (commandUuid: string): UiEvent => ({ type: "lifecycle", commandUuid, state: "started" });
    expect(turn([started(A), started(APP), says("m1", "ok")], end(A), SESSION, sent)!.users).toEqual({ [A]: { state: "replied", reply: "m1" } });
  });

  test("a message he took back is left out, and an error line answers nothing", () => {
    const links = turn([echo(A, "hi"), echo(B, "no"), { type: "lifecycle", commandUuid: B, state: "cancelled" }, { ...(says("m0", "API Error: 500") as object), error: "unknown" } as UiEvent, says("m1", "yes")]);
    expect(links).toEqual({ answers: [["m1", A]], users: { [A]: { state: "replied", reply: "m1" } } });
  });

  test("a turn the host did not see from its start leaves no line; the next one does", () => {
    const t = new TurnLinkTracker();
    t.skip("m1");
    expect(turn([echo(B, "late"), says("m1", "x")], end(A), SESSION, undefined, [], t)).toBeUndefined();
    expect(turn([echo(A, "hi"), says("m2", "y")], end(A), SESSION, undefined, [], t)).toBeDefined();
  });

  test("the file holds ids only", () => {
    turn([echo(A, "secret words"), says("m1", "secret answer")]);
    expect(stored()).not.toContain("secret");
    expect(JSON.parse(stored().trim())).toMatchObject({ opener: A, read: [A], answers: [["m1", A]], ok: true });
  });

  test("a write that fails is logged, and the turn's end still carries the links", () => {
    mkdirSync(join(appDir(), "host"), { recursive: true });
    writeFileSync(join(appDir(), "host", "turn-links"), "in the way");
    const logs: string[] = [];
    expect(turn([echo(A, "hi"), says("m1", "x")], end(A), SESSION, undefined, logs)).toBeDefined();
    expect(logs).toEqual([expect.stringContaining("manager m1: recording what its answers are for failed")]);
  });
});

test("a reloaded page: each row says the same, and his rows have no ref line", () => {
  turn([echo(A, "hi"), says("m1", "working"), echo(B, "also"), says("m2", "[re:bbbbbb] done")]);
  turn([says("m3", "[T-2] news")], end(null));
  const row = (id: string, role: "user" | "assistant", text: string, mid?: string) => ({ id, role, text, ts: null, tools: [], ...(mid ? { mid } : {}) });
  const page: TranscriptPage = { before: null, skipped: 0, items: [row(A, "user", "hi"), row("r0", "assistant", "", "m1"), row("r1", "assistant", "working", "m1"), row(B, "user", `also${refLine(B)}`), row("r2", "assistant", "done", "m2"), row("r3", "assistant", "news", "m3")] };
  expect(withTurnLinks(page, SESSION).items.map(({ text, answers, link }) => ({ text, answers, link }))).toEqual([
    { text: "hi", answers: undefined, link: { state: "replied", reply: "m1" } },
    { text: "", answers: undefined, link: undefined },
    { text: "working", answers: [A], link: undefined },
    { text: "also", answers: undefined, link: { state: "replied", reply: "m2" } },
    { text: "done", answers: [B], link: undefined },
    { text: "news", answers: undefined, link: { state: "app" } },
  ]);
});

test("through the host: the turn's end carries the links, for the replay too, and they are stored", async () => {
  const s = await chatIn({ home: home.home });
  const uuid = crypto.randomUUID();
  await s.reg.send(s.id, "hello", uuid, "owner");
  await s.turnEnd(uuid);
  const ended = s.children[0]!.ring.snapshot().find((e) => e.type === "turn_end") as Extract<UiEvent, { type: "turn_end" }>;
  expect(ended.links!.users[uuid]).toMatchObject({ state: "replied" });
  expect(readFileSync(join(appDir(), "host", "turn-links", `${s.rec().sessionId ?? s.id}.jsonl`), "utf8")).toContain(uuid);
}, 15_000);

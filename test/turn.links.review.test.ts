// What a review of the reply links found: who counts as him, a message sent again under a new uuid, marks that ate real text, and the
// `[msg …]` line in every place his words are read.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDelta } from "../src/brain/brain.delta.ts";
import { mapLine, newMapState, type UiEvent } from "../src/host/chat.events.ts";
import { lastMessages } from "../src/host/host.brain.inject.ts";
import { parseEntry } from "../src/ingest/ingest.parser.ts";
import { asideContext } from "../src/server/side.question.api.ts";
import type { KeptTurn } from "../src/host/host.condense.store.ts";
import { GO_ON } from "../src/host/host.condense.turns.ts";
import { requeueTurns } from "../src/host/manager.reattach.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { TurnLinkTracker, withTurnLinks, type TurnLinks } from "../src/host/turn.links.ts";
import { heldBack, takeMarks } from "../src/managers/topic.mark.ts";
import type { TranscriptPage } from "../src/managers/transcript.read.ts";
import { ownWords } from "../src/policy/own.words.ts";
import { refLine, stripRef } from "../src/tasks/reply.line.ts";
import { TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { voiceSwitch } from "../src/voice/voice.words.ts";
import { chat as chatIn, dbs } from "./host.condense.fixture.ts";
import { regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});

const A = "aaaaaa11-0000-4000-8000-000000000001";
const A2 = "dddddd44-0000-4000-8000-000000000005";
const B = "bbbbbb22-0000-4000-8000-000000000002";
const C = "cccccc33-0000-4000-8000-000000000003";
const G = "eeeeee55-0000-4000-8000-000000000006";
const SESSION = "5e551011-0000-4000-8000-000000000009";

const echo = (uuid: string, text: string, again?: string[]): UiEvent => ({ type: "user", uuid, text, ...(again ? { again } : {}) });
const started = (commandUuid: string): UiEvent => ({ type: "lifecycle", commandUuid, state: "started" });
const says = (msgId: string, text: string) => mapLine({ type: "assistant", message: { id: msgId, content: [{ type: "text", text }] } }, newMapState())!;
const end = (uuid: string | null, isError = false): Extract<UiEvent, { type: "turn_end" }> =>
  ({ type: "turn_end", subtype: "success", isError, costUsd: 0, durationMs: 0, terminalReason: null, userMessageUuid: uuid });

function turn(events: UiEvent[], last: UiEvent & { type: "turn_end" }, sent?: Record<string, KeptTurn>): TurnLinks | undefined {
  const tracker = new TurnLinkTracker();
  for (const ev of [...events, last]) tracker.see("m1", ev, SESSION, sent, () => {});
  return last.links;
}

const kept = (uuid: string, text: string, app: boolean, tail?: KeptTurn["tail"]): KeptTurn => ({ uuid, of: [uuid], text, app, ...(tail ? { tail } : {}) });

describe("who counts as him", () => {
  const counted = (t: KeptTurn) => !!turn([started(A), says("m1", "ok")], end(A), { [A]: t })?.users[A];

  test("a message of the command line or of another manager is not his, though the turn is not marked as the app's", () => {
    for (const who of ["cli", "manager:abc"]) {
      const text = `[claude-manager] Message sent with the command line by ${who}:\ndo it`;
      expect(counted(kept(A, text, false, { chars: text.length }))).toBe(false);
      expect(turn([echo(A, text), says("m1", "ok")], end(A))).toBeUndefined();
    }
  });

  test("the page or phone (his tail), a queued one behind a note, an attachment's paths, and Telegram all count", () => {
    const note = "[claude-manager] a note";
    expect(counted(kept(A, "hi", false, { chars: 2, his: true }))).toBe(true);
    expect(counted(kept(A, `${note}\n\nhi`, true, { chars: 2, his: true }))).toBe(true);
    expect(counted(kept(A, "\n\nAttached files:\n- a.pdf", false, { chars: 25, his: true }))).toBe(true);
    const tg = `${TELEGRAM_LABEL}\nstatus?`;
    expect(counted(kept(A, tg, true, { chars: tg.length }))).toBe(true);
  });
});

describe("sent again under a new uuid", () => {
  const row = (id: string, text: string) => ({ id, role: "user" as const, text, ts: null, tools: [] });
  const reloaded = () => withTurnLinks({ before: null, skipped: 0, items: [row(A, "hi"), row(A2, "hi")] } as TranscriptPage, SESSION).items.map((m) => m.link);
  const mine = (uuid: string) => kept(uuid, "hi", false, { chars: 2, his: true });
  const refuse = () => turn([started(A), echo(A, "hi")], end(A, true), { [A]: mine(A) });

  test("refused, sent again and answered: the row the page keeps is replied, live and after a reload", () => {
    expect(refuse()!.users[A]).toEqual({ state: "unanswered" });
    const links = turn([started(A2), echo(A2, "hi", [A]), says("m9", "done")], end(A2), { [A2]: mine(A2) })!;
    const replied = { state: "replied" as const, reply: "m9" };
    expect(links).toEqual({ answers: [["m9", A]], users: { [A]: replied, [A2]: replied } });
    expect(reloaded()).toEqual([replied, replied]);
  });

  test("a mark that names the first uuid still finds it", () => {
    const links = turn([echo(B, "b"), says("m1", "on it"), echo(A2, `hi${refLine(A)}`, [A]), says("m2", "[re:aaaaaa] yes")], end(B), { [A2]: mine(A2) })!;
    expect(links.users[A]).toEqual({ state: "replied", reply: "m2" });
  });

  test("the app going on with his broken request answers it", () => {
    refuse();
    const links = turn([started(G), echo(G, GO_ON, [A, A2]), says("m9", "done")], end(G), { [G]: kept(G, GO_ON, true) })!;
    expect(links.users[A]).toEqual({ state: "replied", reply: "m9" });
    expect(links.users[G]).toBeUndefined();
  });

  test("going on with what was never known as his says nothing", () => {
    expect(turn([echo(G, GO_ON, [B]), says("m9", "done")], end(G), { [G]: kept(G, GO_ON, true) })).toBeUndefined();
  });
});

describe("marks", () => {
  test.each([
    "[msg 1] received",
    "[re: invoice](url)",
    "[re:nonsense]: x",
    "[re:ab12cd](url)",
    "[msg ab12cd][1]",
    "```\n[re:ab12cd] x\n[msg ab12cd]\n[T-3] y\n```\n",
    "~~~~\n```\n[re:ab12cd]\n~~~~",
    "- [ ] todo\n- [T-3] task",
    "a - [re:ab12cd] mid",
    "**bold** text",
  ])("keeps %p, streamed at any cut too", (raw) => {
    expect(takeMarks(raw).text).toBe(raw);
    for (let i = 1; i < raw.length; i++) expect(streamed([raw.slice(0, i), raw.slice(i)])).toBe(raw);
  });

  test.each([
    ["- [re:ab12cd] yes", "- yes"],
    ["  1. [re:ab12cd] yes", "  1. yes"],
    ["**[re:ab12cd]** yes", "yes"],
    ["**[re:ab12cd] Done** now", "**Done** now"],
    ["- **[re:ab12cd]** yes", "- yes"],
    ["```\ncode\n```\n[re:ab12cd] after", "```\ncode\n```\nafter"],
  ])("takes the mark of %p, streamed at any cut too", (raw, clean) => {
    expect(takeMarks(raw)).toMatchObject({ text: clean, refs: ["ab12cd"] });
    for (let i = 1; i < raw.length; i++) expect(streamed([raw.slice(0, i), raw.slice(i)])).toBe(clean);
  });

  test("a bullet is held only while a mark could follow", () => {
    for (const line of ["- ", "* [re:", "**", "1. [msg ab"]) expect(heldBack(line)).toBe(true);
    for (const line of ["- x", "[re:zz", "**a"]) expect(heldBack(line)).toBe(false);
  });
});

function streamed(chunks: string[]): string {
  const st = newMapState();
  const events = [
    ...chunks.map((text) => ({ type: "content_block_delta", delta: { type: "text_delta", text } })),
    { type: "content_block_stop" },
  ].map((event) => mapLine({ type: "stream_event", event }, st));
  return events.map((e) => (e?.type === "delta" ? e.text : "")).join("");
}

describe("his ref line", () => {
  const sent = `stop${refLine(B)}`;

  test("only the one that ends a message is taken", () => {
    expect(stripRef(sent)).toBe("stop");
    expect(stripRef("see\n[msg abcdef]\nin the log")).toBe("see\n[msg abcdef]\nin the log");
  });

  test("messages that go on together in a note each lose their own", () => {
    const rec = {} as ManagerRecord;
    requeueTurns(rec, undefined, [{ uuid: A, text: `one${refLine(A)}` }, { uuid: B, text: `two${refLine(B)}` }], () => {});
    expect(rec.note).toContain("one\n\n---\n\ntwo");
    expect(rec.note).not.toContain("[msg ");
  });

  test("his own words and a spoken switch do not see it", () => {
    expect(ownWords(sent)).toBe("stop");
    expect(voiceSwitch(`voice off${refLine(B)}`)).toBe("off");
  });

  test("no other reader of his words sees it; an answer and his own mid-text line stay", () => {
    const mid = "see\n[msg abcdef]\nin the log";
    const quoted = `quoting${refLine(B)}`;
    const entry = (uuid: string, type: "user" | "assistant", content: unknown) => ({ type, uuid, sessionId: "s", timestamp: "2026-12-25T00:00:00Z", message: { content } });
    const rows = [entry(A, "user", sent), entry(B, "assistant", [{ type: "text", text: quoted }]), entry(C, "user", mid)];
    expect(parseEntry(rows[0]!, { agentId: null, storePromptText: true }).prompt?.text).toBe("stop");
    expect(parseEntry(rows[2]!, { agentId: null, storePromptText: true }).prompt?.text).toBe(mid);
    const aside = asideContext([{ role: "user", text: sent, tools: [] }, { role: "assistant", text: quoted, tools: [] }]);
    expect(aside).toContain('"text":"stop"');
    expect(aside).toContain("quoting\\n\\n[msg ");
    const dir = mkdtempSync(join(tmpdir(), "ref-line-"));
    try {
      const path = join(dir, "t.jsonl");
      writeFileSync(path, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
      // The transcript reader takes a mark out of an answer itself (topic.mark.ts).
      expect(readDelta(path, 0, { showUserText: true }).text).toMatch(/^user: stop\nassistant: quoting\s+user: see\n\[msg abcdef\]\nin the log$/);
      expect(lastMessages({ id: A, transcriptPath: path } as ManagerRecord)).toMatch(/^user: stop\nassistant: quoting ?\nuser: see \[msg abcdef\] in the log$/);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

test("through the host: a tracker that throws loses no event, and is logged", async () => {
  const see = spyOn(TurnLinkTracker.prototype, "see").mockImplementation(() => {
    throw new Error("boom");
  });
  try {
    const s = await chatIn({ home: home.home });
    const logged: string[] = [];
    (s.reg as unknown as { log: (line: string) => void }).log = (l) => logged.push(l);
    const uuid = crypto.randomUUID();
    await s.reg.send(s.id, "hello", uuid, "owner");
    await s.turnEnd(uuid);
    expect(logged.some((l) => l.includes("boom"))).toBe(true);
  } finally {
    see.mockRestore();
  }
}, 15_000);

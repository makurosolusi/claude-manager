import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chatArgv } from "../src/host/chat.argv.ts";
import { mapLine, newMapState, type UiEvent } from "../src/host/chat.events.ts";
import { TurnLinkTracker } from "../src/host/turn.links.ts";
import { saidBlocks } from "../src/managers/said.blocks.ts";
import { readSubagent } from "../src/managers/subagent.read.ts";
import { readPage } from "../src/managers/transcript.read.ts";
import { ChatIndex } from "../src/search/search.index.ts";
import { ChatReader } from "../src/search/search.reader.ts";
import { readTrace } from "../src/supervise/worker.trace.ts";
import { answerAfter } from "../src/telegram/telegram.pending.transcript.ts";
import { applyEvents, emptyChat } from "../src/web/lib/managers.model.ts";
import { useTempHome } from "./test.home.ts";

// Longer words between two tool calls ("narration") come as a thinking block. Lines of one recorded chat, live and saved
// (test/fixtures/stream-json/real/README.md): thinking, text, tool; thinking, narration, tool; text.
type Json = Record<string, any>;
const home = useTempHome();
const SESSION = "00000000-0000-4000-8000-000000000001";
const recorded = async (name: string): Promise<Json[]> =>
  (await Bun.file(join(import.meta.dir, "fixtures/stream-json/real", name)).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));

const live = await recorded("narration.jsonl");
const saved = await recorded("narration-saved.jsonl");
const omitted = await recorded("narration-saved-omitted.jsonl");

const thinkingOf = (l: Json): string => l.message?.content?.[0]?.thinking ?? "";
const isNarrationLine = (l: Json) => l.type === "assistant" && l.narration_block_indexes !== undefined;
const narrationLine = live.find(isNarrationLine)!;
const NARRATION = thinkingOf(narrationLine);
const REAL = live.filter((l) => l.type === "assistant" && thinkingOf(l) && !isNarrationLine(l)).map(thinkingOf);
const TEXTS = live.filter((l) => l.type === "assistant" && l.message.content[0].type === "text").map((l) => l.message.content[0].text as string);
const WORDS = [TEXTS[0]!, NARRATION, TEXTS[1]!];
const asker = saved[0]!.uuid as string;

/** Every four words in a row of the real thinking, less those the request itself has. */
const PRIVATE = REAL.flatMap((t) => {
  const words = t.trim().split(/\s+/);
  return words.slice(3).map((_, i) => words.slice(i, i + 4).join(" "));
}).filter((p) => !saved[0]!.message.content.includes(p));
function expectNoThinking(v: unknown): void {
  const all = JSON.stringify(v);
  expect(PRIVATE.length).toBeGreaterThan(40);
  expect(PRIVATE.filter((p) => all.includes(p))).toEqual([]);
}

function events(lines: Json[]): UiEvent[] {
  const st = newMapState();
  return lines.map((l) => mapLine(l, st)).filter((e): e is UiEvent => e !== null);
}
const answersOf = (evs: UiEvent[]) => applyEvents(emptyChat(), evs).messages.filter((m) => m.role === "assistant").map(({ id, text }) => ({ id, text }));

async function transcript(lines: Json[]): Promise<string> {
  const dir = join(home.claude, "projects", "-PROJ");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${SESSION}.jsonl`);
  await Bun.write(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return path;
}
/** The answers of the saved chat, the rows of one message together as the live chat shows them. */
function savedAnswers(path: string) {
  const out: { id: string; text: string }[] = [];
  for (const m of readPage(path, { showUserText: true }).items.filter((i) => i.role === "assistant")) {
    const last = out.at(-1);
    if (last?.id !== m.mid) out.push({ id: m.mid!, text: m.text });
    else last!.text = [last!.text, m.text].filter(Boolean).join("\n");
  }
  return out;
}
async function searchable(): Promise<{ find: (q: string) => string[] }> {
  const ix = ChatIndex.open();
  await new ChatReader(ix, () => undefined).pass();
  return { find: (q) => ix.find(q, 20).map((f) => f.text) };
}

test("the recording has both kinds: real thinking with a summary, and narration", () => {
  expect(REAL).toHaveLength(2);
  expect(TEXTS).toHaveLength(2);
  expect(NARRATION).toStartWith("Salinitas laut");
  for (const mode of ["new", "resume", "fork"] as const) expect(chatArgv({ id: SESSION, mode }).join(" ")).toContain("--thinking-display summarized");
});

describe("the live chat", () => {
  test("words, tool, long words, tool, answer: all three, in order, once each, also when replayed", () => {
    const evs = events(live);
    expect(answersOf(evs).map((m) => m.text)).toEqual(WORDS);
    expect(answersOf([...evs, ...evs]).map((m) => m.text)).toEqual(WORDS);
  });

  test("real thinking reaches no event, but that it thinks still does", () => {
    const evs = events(live);
    expectNoThinking(evs);
    const thinking = evs.filter((e) => e.type === "delta" && e.kind === "thinking");
    expect(thinking.length).toBeGreaterThan(0);
    expect(thinking.every((e) => e.type === "delta" && e.text === "")).toBe(true);
  });

  test("a turn with narration only counts as answered", () => {
    const tracker = new TurnLinkTracker();
    const see = (ev: UiEvent) => tracker.see("m1", ev, SESSION, { [asker]: { uuid: asker, text: "hi" } as never }, () => undefined);
    see({ type: "user", uuid: asker, text: "hi" });
    for (const e of events([narrationLine])) see(e);
    const end = events([{ ...live.at(-1)!, user_message_uuid: asker }])[0]!; // the recorded result, for a message the host sent
    see(end);
    expect(end).toMatchObject({ type: "turn_end", links: { users: { [asker]: { state: "replied", reply: narrationLine.message.id } } } });
  });

  test("narration next to streamed text in one message: both, nothing twice", () => {
    // The recorded narration line, as one more block of the first message, after its streamed text.
    const at = live.findIndex((l) => l.type === "assistant" && l.message.content[0].type === "text");
    const same = { ...narrationLine, message: { ...narrationLine.message, id: live[at]!.message.id } };
    const evs = events(live.slice(0, at + 1).concat(same));
    expect(evs.some((e) => e.type === "delta" && e.kind === "text")).toBe(true);
    expect(answersOf(evs)).toEqual([{ id: same.message.id, text: `${TEXTS[0]}\n${NARRATION}` }]);
  });

  test("no list, not a list, or one that names no block: it stays thinking", () => {
    for (const list of [undefined, null, 0, "0", { 0: 0 }, [], [1], [-1], ["0"]]) {
      const evs = events([{ ...narrationLine, narration_block_indexes: list }]);
      expect(evs).toEqual([expect.objectContaining({ type: "message", text: "" })]);
    }
  });
});

describe("the saved chat", () => {
  test("a reload shows what the live chat showed", async () => {
    expect(savedAnswers(await transcript(saved))).toEqual(answersOf(events(live)));
  });

  test("every reader has the narration and none has real thinking", async () => {
    const path = await transcript(saved);
    const page = readPage(path, { showUserText: true });
    const telegram = await answerAfter(path, asker);
    const log = readSubagent(path);
    const trace = readTrace(path).events;
    expect(telegram).toEqual(WORDS.map((w) => w.trim()));
    expect(log.steps.filter((s) => s.kind === "text").map((s) => s.text)).toEqual(WORDS);
    expect(trace.filter((e) => e.kind === "text")).toHaveLength(3);
    expectNoThinking([page, telegram, log, trace]);
    const { find } = await searchable();
    expect(find("ventilasi hidrotermal")).toEqual([NARRATION.trim()]);
    expect(find("before making the tool call")).toEqual([]);
    expect(find("within the same reply")).toEqual([]);
  });

  test("a chat cut right after the narration keeps it", async () => {
    // No recording of a cut turn exists: the recorded rows end at the narration's.
    const path = await transcript(saved.slice(0, saved.findIndex((l) => l.staysIfReplyIsCut) + 1));
    expect(savedAnswers(path).at(-1)?.text).toBe(NARRATION);
    expect((await answerAfter(path, asker))?.at(-1)).toBe(NARRATION.trim());
  });

  test("an old transcript, whose blocks are empty, adds nothing", async () => {
    expect(omitted.filter((l) => l.staysIfReplyIsCut)).toHaveLength(1);
    const path = await transcript(omitted);
    const withoutThinking = omitted.filter((l) => l.message.content[0]?.type !== "thinking");
    const got = readPage(path, { showUserText: true }).items;
    const log = readSubagent(path);
    expect(got.every((m) => m.text !== "" || m.tools.length > 0)).toBe(true);
    await transcript(withoutThinking);
    expect(got).toEqual(readPage(path, { showUserText: true }).items);
    expect(log.steps).toEqual(readSubagent(path).steps);
  });

  test("a marked row with two thinking blocks does not say which one it means: neither is shown", () => {
    const row = saved.find((l) => l.staysIfReplyIsCut)!;
    const real = saved.find((l) => thinkingOf(l) && !l.staysIfReplyIsCut)!;
    expect(saidBlocks({ ...row, message: { ...row.message, content: [...real.message.content, ...row.message.content] } })).toEqual([]);
  });
});

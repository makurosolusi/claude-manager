import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TelegramStore } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { createPending, PENDING_MAX_AGE_MS, recoverPending } from "../src/telegram/telegram.pending.ts";
import { createRelay } from "../src/telegram/telegram.relay.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { removeTempDir } from "./test.home.ts";

const T0 = 1_800_000_000_000; // test-only clock start
const UUID = "3a2732cb-0000-4000-8000-000000000001"; // test-only

let dir: string;
let db: Database;
let store: TelegramStore;
let clock: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tg-pending-"));
  db = openTelegramDb(join(dir, "telegram.db"));
  store = createStore({ db, now: () => T0 });
  clock = T0;
});
afterEach(() => {
  db.close();
  removeTempDir(dir);
});

const line = (o: object) => `${JSON.stringify(o)}\n`;
const userLine = (uuid: string, content: unknown = "Berapa persen?") => line({ type: "user", uuid, message: { role: "user", content } });
const assistant = (text: string) => line({ type: "assistant", uuid: crypto.randomUUID(), message: { role: "assistant", content: [{ type: "tool_use", name: "x" }, { type: "text", text }] } });
async function transcript(...lines: string[]): Promise<string> {
  const path = join(dir, `${crypto.randomUUID()}.jsonl`);
  await Bun.write(path, lines.join(""));
  return path;
}

/** One host life: a relay over the shared store. `resent` collects the questions sent to the manager again. */
function host(managers: { id: string; status: string; transcriptPath?: string }[]) {
  const sent: OutItem[] = [];
  const resent: string[] = [];
  const pending = createPending(store, () => undefined);
  const relay = createRelay({
    push: (i) => void sent.push(i), nameOf: (id) => id, now: () => clock, persist: pending,
    setTimer: () => ({}), clearTimer: () => undefined, resend: (_id, text) => void resent.push(text),
  });
  const recover = () => recoverPending({ pending, relay, managers: () => managers as never, now: () => clock, log: () => undefined });
  return { sent, resent, pending, relay, recover };
}

describe("telegram pending replies", () => {
  test("a tracked message is stored, survives a restart, and goes when its answer is sent", async () => {
    const a = host([{ id: "m1", status: "working" }]);
    a.relay.track("m1", UUID, "Berapa persen?");
    expect(a.pending.load()).toEqual([{ key: UUID, uuid: UUID, managerId: "m1", question: "Berapa persen?", since: T0, asked: false }]);
    a.relay.dispose(); // the host stops: the record stays
    expect(a.pending.load()).toHaveLength(1);
    const b = host([{ id: "m1", status: "working" }]);
    await b.recover();
    expect(b.relay.size()).toBe(1);
    expect(b.relay.pending()).toEqual([{ key: UUID, managerId: "m1", since: T0 }]);
    b.relay.onEvent({ type: "ev", managerId: "m1", ev: { type: "user", uuid: UUID, text: "x" } } as never);
    b.relay.onEvent({ type: "ev", managerId: "m1", ev: { type: "message", msgId: "m", text: "Sekitar 90%", toolUses: [] } } as never);
    b.relay.onEvent({ type: "ev", managerId: "m1", ev: { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: UUID } } as never);
    expect(b.sent).toHaveLength(1);
    expect(b.sent[0]!.text).toContain("Sekitar 90%");
    expect(b.pending.load()).toEqual([]);
  });

  test("an answer already in the transcript is sent once, with the delay note, and not again after a second restart", async () => {
    const path = await transcript(userLine("older"), assistant("old answer"), userLine(UUID), assistant("Sekitar 90%, masih jalan."), userLine("next"), assistant("another turn"));
    const a = host([{ id: "m1", status: "waiting", transcriptPath: path }]);
    a.relay.track("m1", UUID, "Berapa persen?");
    a.relay.dispose();
    const b = host([{ id: "m1", status: "waiting", transcriptPath: path }]);
    await b.recover();
    expect(b.sent).toHaveLength(1);
    expect(b.sent[0]!.text).toContain("(Jawaban ini tertunda karena host dimulai ulang.)");
    expect(b.sent[0]!.text).toContain("Sekitar 90%, masih jalan.");
    expect(b.sent[0]!.text).not.toContain("another turn");
    expect(b.relay.size()).toBe(0);
    const c = host([{ id: "m1", status: "waiting", transcriptPath: path }]);
    await c.recover();
    expect(c.sent).toEqual([]);
    expect(c.resent).toEqual([]);
  });

  test("a tool result handed back is not a new turn: the text after it still answers", async () => {
    const toolResult = userLine("tr", [{ type: "tool_result", tool_use_id: "t", content: "ok" }]);
    const path = await transcript(userLine(UUID), assistant("checking"), toolResult, assistant("the final answer"));
    const b = host([{ id: "m1", status: "waiting", transcriptPath: path }]);
    host([]).pending.save({ key: UUID, uuid: UUID, managerId: "m1", question: "q", since: T0, asked: false });
    await b.recover();
    expect(b.sent[0]!.text).toContain("the final answer");
  });

  test("no answer and an idle manager: the question is asked once more, and not again at the next restart", async () => {
    const path = await transcript(userLine(UUID));
    host([]).pending.save({ key: UUID, uuid: UUID, managerId: "m1", question: "Berapa persen?", since: T0, asked: false });
    const b = host([{ id: "m1", status: "waiting", transcriptPath: path }]);
    await b.recover();
    expect(b.resent).toHaveLength(1);
    expect(b.resent[0]).toContain("Berapa persen?");
    expect(b.pending.load()[0]).toMatchObject({ key: UUID, asked: true });
    expect(b.pending.load()[0]!.uuid).not.toBe(UUID);
    b.relay.dispose();
    const c = host([{ id: "m1", status: "waiting", transcriptPath: path }]);
    await c.recover();
    expect(c.resent).toEqual([]);
  });

  test("a manager still at work keeps being followed: nothing is sent or asked", async () => {
    const path = await transcript(userLine(UUID));
    host([]).pending.save({ key: UUID, uuid: UUID, managerId: "m1", question: "q", since: T0, asked: false });
    const b = host([{ id: "m1", status: "working", transcriptPath: path }]);
    await b.recover();
    expect(b.sent).toEqual([]);
    expect(b.resent).toEqual([]);
    expect(b.relay.size()).toBe(1);
  });

  test("a message tracked in this host life is live, not left over: recovery leaves it alone", async () => {
    const b = host([{ id: "m1", status: "waiting" }]);
    b.relay.track("m1", UUID, "q");
    await b.recover();
    expect(b.sent).toEqual([]);
    expect(b.resent).toEqual([]);
  });

  test("entries older than the limit, and those of a manager that is gone, are dropped", async () => {
    const a = host([]);
    a.pending.save({ key: "old", uuid: "old", managerId: "m1", question: "q", since: T0 - PENDING_MAX_AGE_MS - 1, asked: false });
    a.pending.save({ key: "gone", uuid: "gone", managerId: "m9", question: "q", since: T0, asked: false });
    const b = host([{ id: "m1", status: "waiting" }]);
    await b.recover();
    expect(b.pending.load()).toEqual([]);
    expect(b.sent).toEqual([]);
    expect(b.resent).toEqual([]);
  });
});

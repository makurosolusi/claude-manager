// QC 26 (#371, T-1053): the rebuilt Workspace page walked as the owner, in a copy with the real host and a fake Claude.
// Each test fails on purpose until the bug it names is fixed.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { startBoard, type BoardReg } from "../src/board/board.host.ts";
import type { WorkView } from "../src/board/work.state.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import type { Exit } from "../src/host/chat.process.ts";
import { Ring } from "../src/host/chat.ring.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import type { CutBy, ManagerRecord } from "../src/host/host.types.ts";
import type { ChildExitHook, ManagerRegistry } from "../src/host/manager.registry.ts";
import { exitRecord, newRecord } from "../src/host/manager.spawn.ts";
import type { NeedsView, OwnerQuestion } from "../src/needs/needs.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { answerTurn } from "../src/tasks/questions.host.ts";
import { addQuestion } from "../src/tasks/questions.store.ts";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { classifySystemMessage } from "../src/web/lib/chat.system.ts";
import { applyEvent, emptyChat, type ChatState, type WireEvent } from "../src/web/lib/managers.model.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { TOP_SHORTCUTS } from "../src/web/lib/shortcuts.list.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { FLOAT_LABEL } from "../src/web/lib/workspace.floats.ts";
import { repliesOf } from "../src/web/lib/workspace.turn.ts";
import { chatWords } from "../src/web/lib/workspace.sidebar.words.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const T0 = Date.parse("2026-12-23T09:00:00.000Z"); // test-only clock
let stop = () => {};
afterEach(() => { stop(); stop = () => {}; closeManagersSocket(); });

describe("the work stops when the session that did it is gone", () => {
  // Seen: the host restarted in the middle of a turn while the chat was open. The left column said the chat sleeps, a bar said "The host
  // restarted while this manager was working", and the chat kept "Working…", a running clock and Stop until a reload, also after Resume.
  const cut = (kind: string): ChatState => [
    { type: "user", uuid: "u1", text: "perbaiki halaman laporan" },
    { type: "message", msgId: "m1", text: "Saya mulai.", toolUses: [{ id: "t1", name: "Read", input: { file_path: "/w/a.ts" } }] },
    { type: "system", kind, text: "Host restarted" },
  ].reduce((s, e) => applyEvent(s, e as unknown as WireEvent), emptyChat());

  test.each(["host-restart", "restarted", "restored"])("a %s event ends the turn of the session it replaced", (kind) => {
    expect(cut(kind).turn).toBe("idle");
  });
});

describe("the owner's words stay his when an app note rides ahead of them", () => {
  // The host sends a pending note and his text as one message (manager.delivery.ts `turnOf`), and Claude Code stores that one text, so a
  // real chat shows it too. Seen after a budget pause: his message was a grey "claude-manager Notice" card, with no bubble of his.
  const words = "tolong lanjutkan halaman laporan";
  const note = answerTurn([{ id: 4, text: "Boleh saya hapus berkas sementara?", answer: "Yes" } as OwnerQuestion]);
  const sent = `${note}\n\n${words}`;
  // The text alone cannot say where a note ends, so the host sends the place beside it (turn.parts.ts; chat.turn.parts.test.tsx has the host's side).
  const { messages } = [
    { type: "user", uuid: "u1", text: sent, parts: { len: sent.length, at: note.length + 2, his: true } },
    { type: "message", msgId: "a1", text: "Baik.", toolUses: [] },
  ].reduce((s, e) => applyEvent(s, e as unknown as WireEvent), emptyChat());

  test("they are not the body of a notice card", () => {
    const [card, own] = messages;
    expect(classifySystemMessage(card!.text, { role: "user" })?.body).toContain("Owner answered Q-4"); // the note alone stays a card
    expect(card!.text).not.toContain(words);
    expect(own).toMatchObject({ id: "u1", text: words, own: true });
  });

  test("they start a reply of their own", () => {
    expect(repliesOf(messages)).toEqual([{ user: "u1", ids: ["a1"] }]);
  });
});

test("on a phone the chat's own header says how much waits on him", async () => {
  // Seen at 390 px: three questions waited, one of them of the open chat, and nothing on the screen said so. The other pages' menu button has the badge.
  const three: NeedsView = { at: T0, count: 3, items: [], later: 0, partial: [], closed: [] };
  stop = subscribeNeeds({ you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket, () => {}, {
    fetch: async () => three, readOnly: () => false,
    doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear: () => {} },
  });
  await new Promise((r) => setImmediate(r));
  const html = renderToStaticMarkup(<WorkspaceFrame rail={() => null} title="Halaman laporan" newChatHref="#/workspace" open={false} setOpen={() => undefined} needs={{ shown: false, toggle: () => undefined }}>chat</WorkspaceFrame>);
  expect(html).toContain('aria-label="Chats"'); // the narrow header
  expect(html).toMatch(/<header.*data-phone-needs=""[^>]*aria-label="Needs you: 3".*>3<\/span>.*<\/header>/s); // the bell in the phone's bar
  expect(html).toMatch(/aria-label="3 waiting for you" class="[^"]*max-sm:hidden/); // one number on a phone: the menu button's is for wider screens
});

test("a question he put off no longer marks its chat as waiting on him", () => {
  // Seen: "Later, Tomorrow" on the only question of a chat took it off every count, but its row and project kept the amber "Waiting on you".
  const id = "aaaaaaaa-0000-4000-8000-000000000026", cwd = mkdtempSync(join(tmpdir(), "cm-qc26-"));
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const rec = { id, cwd, brainKey: "bk", projectKey: "pk", status: "suspended", exit: null } as unknown as ManagerRecord;
  const reg: BoardReg = { list: () => [rec], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: null, shells: [] }) } as unknown as BoardReg;
  const board = startBoard({ reg, db, log: () => {}, now: () => T0 });
  const q = addQuestion(db, { managerId: id, project: "pk", taskId: null, text: "Warna tombol yang mana?", recommend: null, options: [], source: "tool", askedAt: T0 });
  expect(board.state(id)).toMatchObject({ state: "waiting", reason: "question" });
  db.run("INSERT INTO needs_snooze (key, until, by) VALUES (?, ?, 'owner:loopback')", [`question:${q.id}`, T0 + 3_600_000]);
  expect(board.state(id)?.state).not.toBe("waiting");
});

test("a chat that had finished is not told as cut in the middle of its work by the budget", () => {
  // Seen: the answer was done, then the daily limit was passed. The chat said, in red and also after the limit was lifted:
  // "Error (interrupted): suspended mid-work by the budget guard (runaway); no person rejected it".
  const rec: ManagerRecord = { ...newRecord({ id: "m1", cwd: "/w", agent: "manager" }, new Date(T0)), status: "waiting", pid: 42, lastTurnOk: true };
  const exits: ChildExitHook[] = [], failed: string[] = [];
  const reg = {
    onChildExit: (cb: ChildExitHook) => void exits.push(cb), onResumeCancel: () => {}, list: () => [{ ...rec }],
    noteTurn: (_id: string, r: { ok: boolean; error?: { message: string } }) => { if (!r.ok) failed.push(r.error!.message); },
    recordExit: () => rec, sendNote: async () => {}, resume: async () => {}, dropResume: () => {},
  } as unknown as ManagerRegistry;
  new CrashResumer({ registry: reg, settings: MANAGERS_DEFAULTS, pushHealth: () => {}, notify: () => {}, log: () => {}, paused: () => true, unattended: () => false, report: () => true, now: () => T0, timers: { set: () => 0, clear: () => {} } });
  const by: CutBy = { by: "budget", rule: "the budget guard (runaway)" };
  const exit: Exit = { code: null, signal: "SIGINT", reason: "stopped", stderrTail: "" };
  const r = exitRecord(exit, "budget", new Date(T0), by);
  Object.assign(rec, { exit: r.record, status: r.status, pid: null });
  for (const cb of exits) cb({ ...rec }, exit, { openCalls: [], ring: new Ring(), turnOpen: false, pendingApprovals: 0, sent: true });
  expect(failed).toEqual([]);
});

describe("one name for one thing", () => {
  test("⌥⇧J opens the window that the More menu calls by the same name", () => {
    // Seen: "Jobs ⌥⇧J" in More, "Schedule ⌥⇧J" on the shortcuts sheet.
    const row = TOP_SHORTCUTS.find((s) => { const p = s.press(true); return p.altKey && p.shiftKey && p.key.toLowerCase() === "j"; });
    expect(row).toBeDefined();
    expect(row?.what).toBe(FLOAT_LABEL.jobs);
  });

  test("a chat paused by the weekly limit is not said to wait for the daily one", () => {
    // The pause is one for both limits (budget.model.ts), and the state does not say which, so the words may not either.
    const paused: WorkView = { state: "paused", reason: "budget", since: null, workers: 0, asks: 0 };
    expect(chatWords(paused)).toMatch(/^Paused/);
    expect(chatWords(paused)).not.toMatch(/daily/i);
  });
});

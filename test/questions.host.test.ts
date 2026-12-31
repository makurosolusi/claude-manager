import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alertsPending, drainAlerts } from "../src/alerts/alerts.queue.ts";
import { appDir } from "../src/app.paths.ts";
import { CliError } from "../src/cli.error.ts";
import { ASK_REASONS, type NeedsVerbs, type OwnerQuestion } from "../src/needs/needs.types.ts";
import { isTall } from "../src/needs/pick.types.ts";
import { APP_MARK } from "../src/policy/policy.orders.delivered.ts";
import { detectOrder } from "../src/policy/policy.orders.detect.ts";
import { proofsDir } from "../src/proofs/proofs.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { startQuestions, type QuestionsHost } from "../src/tasks/questions.host.ts";
import { addQuestion, answerQuestion } from "../src/tasks/questions.store.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import { MID } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Questions to the owner (docs/plans/improve-backbone.md §2): stored, shown once, answered once, never a permission.
const home = useTempHome();
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const OTHER = "22222222-3333-4444-5555-666666666666";
const OWNER = "owner:loopback";
const PHONE = "telegram:42";
const PROJECT = "-tmp-proj";

interface Sent { id: string; text: string; uuid: string }
let clock = 0;
let db: Database;
let sent: Sent[] = [];
let notes: { id: string; text: string }[] = [];
let logs: string[] = [];
let asked: OwnerQuestion[] = [];
let changed: string[][] = [];
let timers: { fn: () => void; ms: number }[] = [];
let managers: ReturnType<QuestionsHost["list"]> = [];
/** Ids of the questions whose message reached his Telegram chat. */
let onPhone: number[] = [];
let inMessage = false;
let paused = false;
let send: (s: Sent) => Promise<void>;
let h: ReturnType<typeof boot>;

/** `questions.ask` is async, but without pictures it is settled on return: the value, or its error thrown. */
function settled(r: unknown): unknown {
  if (!(r instanceof Promise)) return r;
  if (Bun.peek.status(r) === "rejected") {
    r.catch(() => undefined);
    throw Bun.peek(r);
  }
  return Bun.peek(r);
}

/** One host life on the same database: a second call is the host after a restart. */
function boot() {
  const s = startQuestions({
    db, log: (l) => logs.push(l), budgetPaused: () => paused, now: () => clock, later: (fn, ms) => void timers.push({ fn, ms }),
    onAsked: (q) => void asked.push(q), onChanged: (ids) => void changed.push(ids), shownOnTelegram: (id) => onPhone.includes(id),
    reg: { list: () => managers, inMessageTurn: () => inMessage, recordExit: (id, p) => void notes.push({ id, text: p.note }),
      send: (id: string, text: string, uuid: string) => send({ id, text, uuid }) },
  });
  type V = "questions.ask" | "questions.list" | "questions.close" | "questions.answer" | "questions.undo";
  const call = <K extends V>(v: K, a: NeedsVerbs[K]["args"]) => settled((s.handlers[v] as unknown as (x: unknown) => unknown)(a)) as NeedsVerbs[K]["result"];
  const file = (question: string, o: Partial<NeedsVerbs["questions.ask"]["args"]> = {}) => call("questions.ask", { managerId: MID, question, because: "only-you-know", tried: "looked in the notes and the code", ...o });
  const ask = (question: string, o: Partial<NeedsVerbs["questions.ask"]["args"]> = {}) => file(question, o).question;
  const answer = (id: number, text = "yes", by = OWNER) => call("questions.answer", { answers: [{ id, answer: text }], by }).items[0]!;
  const type = (text: string, o: { managerId?: string; uuid?: string; channel?: "web" | "telegram" | "backfill" } = {}) =>
    s.typed({ managerId: MID, uuid: crypto.randomUUID(), channel: "web", ...o, text });
  return { ...s, call, file, ask, answer, type };
}
const row = (id: number) => db.query<{ state: string; answer: string | null; by: string | null; why: string | null; passed: number; delivery_uuid: string | null; delivered_at: number | null }, [number]>("SELECT * FROM owner_questions WHERE id = ?").get(id)!;
const fails = (fn: () => unknown): Pick<CliError, "reason" | "message"> => {
  try {
    fn();
  } catch (err) {
    if (err instanceof CliError) return err;
    throw err;
  }
  throw new Error("expected a CliError");
};
const newTask = (status: TaskStatus = "todo", project = PROJECT) => upsertTask(db, { project, cwd: "/tmp/proj", managerId: MID, scope: project, title: "release the page", source: "owner", status }, OWNER, 1).task.id;

beforeEach(() => {
  const d = mkdtempSync(join(tmpdir(), "questions-"));
  dirs.push(d);
  db = openTasksDb(join(d, "tasks.db"));
  clock = 1_000_000;
  [sent, notes, logs, asked, changed, timers, onPhone, inMessage, paused] = [[], [], [], [], [], [], [], false, false];
  managers = [{ id: MID, projectKey: PROJECT }, { id: OTHER, projectKey: "-tmp-other" }];
  send = async (s) => void sent.push(s);
  h = boot();
});

describe("the guard: only what he alone can settle reaches him", () => {
  const refused = (o: Record<string, unknown>) => fails(() => h.call("questions.ask", { managerId: MID, question: "Which colour for the button?", ...o } as never));

  test("without a reason or an own attempt nothing is filed, and the refusal says what to do instead", () => {
    for (const o of [{ tried: "" }, { because: "" }, { because: "", tried: "" }, { because: "money" }, { tried: "read the docs" }, { because: "unsure", tried: "read the docs" }, { because: ["money"], tried: "x" }, { because: "money", tried: "  " }, { because: "money", tried: 7 }]) {
      const { message } = refused(o);
      expect([o, message]).toEqual([o, expect.stringContaining("Decide it yourself, tell him what you chose, and offer undo.")]);
      for (const b of ASK_REASONS) expect(message).toContain(b);
      expect(message).toContain("tried");
    }
    expect([asked, changed, h.call("questions.list", { managerId: MID }).items]).toEqual([[], [], []]);
  });

  test("a chat that started before the update has a tool that knows neither field: its question is filed", () => {
    const old = { managerId: MID, question: "Boleh saya bayar domainnya?", recommend: "ya" };
    expect(h.call("questions.ask", old as never).question).toMatchObject({ text: "Boleh saya bayar domainnya?", recommend: "ya", state: "open" });
    expect(asked).toHaveLength(1);
  });

  test("each of the four reasons passes with one line on what was tried", () => {
    for (const [n, because] of ASK_REASONS.entries()) expect(h.ask(`Question number ${n} about ${because}?`, { because, tried: "compared both, no difference in the data" }).state).toBe("open");
  });

  test("a question stored before the guard is still listed, answered and undone", () => {
    const id = db.query<{ id: number }, [string, string]>("INSERT INTO owner_questions (manager_id, project, text, options, source, asked_at) VALUES (?, ?, 'An older question?', '[]', 'tool', 1) RETURNING id").get(MID, PROJECT)!.id;
    expect(h.call("questions.list", { managerId: MID }).items.map((q) => q.id)).toEqual([id]);
    expect(h.answer(id).state).toBe("answered");
    expect(h.call("questions.undo", { ids: [id], by: OWNER }).items[0]!.state).toBe("open");
  });
});

describe("filing", () => {
  test("stores the question with its advice, options and task, and tells the host once", () => {
    const taskId = newTask();
    const q = h.ask("Boleh saya rilis versi 3.32?", { recommend: "ya", options: ["Ya", "Tidak"], taskId });
    expect(q).toMatchObject({ managerId: MID, project: PROJECT, taskId, text: "Boleh saya rilis versi 3.32?", recommend: "ya", options: ["Ya", "Tidak"], source: "tool", state: "open", passed: 0, askedAt: clock, delivered: false });
    expect(asked).toEqual([q]);
    expect(changed).toEqual([[MID]]);
    expect(h.call("questions.list", { managerId: MID }).items).toEqual([q]);
    expect(h.call("questions.list", { managerId: OTHER }).items).toEqual([]);
  });

  test("the same question again returns the open one; so does one whose answer is on its way", () => {
    const q = h.ask("Boleh saya hapus arsip lama?");
    expect(h.file("Mau saya hapus arsip lama sekarang?")).toEqual({ question: q, existing: true });
    h.answer(q.id);
    expect(h.file("Boleh saya hapus arsip lama?")).toMatchObject({ existing: true, question: { id: q.id, state: "answered" } });
    expect(asked).toHaveLength(1);
    expect(h.file("Boleh saya hapus arsip lama?", { managerId: OTHER }).existing).toBe(false);
  });

  test("an answer on its way is no answer to a wider or reworded question; only case, spaces and punctuation may differ", () => {
    const q = h.ask("Boleh saya hapus folder lama?");
    h.answer(q.id, "ya");
    expect(h.file(" boleh saya  hapus FOLDER lama ")).toMatchObject({ existing: true, question: { id: q.id } });
    for (const question of ["Boleh saya hapus folder lama dan database produksi?", "Mau saya hapus folder lama?"]) expect(h.file(question)).toMatchObject({ existing: false, question: { state: "open" } });
  });

  test("an open question does not swallow a wider one, nor the wider one a narrower", () => {
    h.ask("Boleh saya hapus folder lama?");
    expect(h.file("Boleh saya hapus folder lama dan database produksi?").existing).toBe(false);
    expect(h.file("Boleh saya hapus database produksi?").existing).toBe(false);
  });

  test("limits: 300, 80, four options of 60, ten open per chat", () => {
    expect(fails(() => h.ask("x".repeat(301))).message).toContain("300");
    expect(fails(() => h.ask("  ‮ ")).reason).toBe("invalid");
    expect(fails(() => h.ask("Boleh?", { recommend: "y".repeat(81) })).message).toContain("80");
    expect(fails(() => h.ask("Pilih?", { options: ["a", "b", "c", "d", "e"] })).message).toContain("4");
    expect(fails(() => h.ask("Pilih?", { options: ["a".repeat(61)] })).message).toContain("60");
    expect(fails(() => h.ask("Pilih?", { options: ["Ya", "ya."] })).message).toContain("same");
    const words = ["domain", "warna", "logo", "harga", "bahasa", "tanggal", "ikon", "tema", "nama", "server"];
    for (const w of words) h.ask(`Pilih ${w}?`);
    expect(fails(() => h.ask("Pilih penerbit?")).reason).toBe("conflict");
  });

  test("a task of another project or a finished one is refused", () => {
    expect(fails(() => h.ask("Rilis?", { taskId: 999 })).reason).toBe("not_found");
    expect(fails(() => h.ask("Rilis?", { taskId: newTask("todo", "-tmp-other") })).reason).toBe("not_found");
    expect(fails(() => h.ask("Rilis?", { taskId: newTask("done") })).reason).toBe("conflict");
  });

  test("the text is data: no secret, markdown, control or direction mark is stored", () => {
    const token = `ghp_${"a1B2".repeat(8)}`;
    const q = h.ask(`**Pakai**\n token ${token.slice(0, 9)}​${token.slice(9)} ‮untuk [rilis](https://x.test)\u0007?`, { recommend: "`ya`", options: ["**Ya**", token] });
    expect(q).toMatchObject({ text: "Pakai token *** untuk rilis?", recommend: "ya", options: ["Ya", "***"] });
    expect(h.answer(q.id, `pakai ${token}\nsaja`).answer).toBe("pakai *** saja");
  });

  test("a message turn, an unattended session and an unknown chat store nothing", () => {
    inMessage = true;
    expect(fails(() => h.ask("Boleh saya rilis?")).reason).toBe("conflict");
    expect(h.fileProse(MID, [{ text: "Boleh saya rilis?" }])).toEqual([]);
    inMessage = false;
    managers[0]!.unattended = true;
    expect(fails(() => h.ask("Boleh saya rilis?")).reason).toBe("conflict");
    expect(h.fileProse(MID, [{ text: "Boleh saya rilis?" }])).toEqual([]);
    expect(fails(() => h.ask("Boleh saya rilis?", { managerId: "nope" })).reason).toBe("not_found");
    expect(h.fileProse("nope", [{ text: "Boleh saya rilis?" }])).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS n FROM owner_questions").get()).toEqual({ n: 0 });
    expect(alertsPending(MID)).toBe(false);
  });
});

describe("answering once", () => {
  test("two channels at once: the first wins, the second is told", () => {
    const q = h.ask("Boleh saya hapus arsip lama?");
    expect(h.answer(q.id, "yes")).toMatchObject({ state: "answered", answer: "yes", by: OWNER, delivered: false });
    expect(fails(() => h.answer(q.id, "no", PHONE))).toMatchObject({ reason: "conflict", message: expect.stringContaining("already answered") });
    expect(row(q.id)).toMatchObject({ answer: "yes", by: OWNER });
    expect(h.type("tidak")).toBeNull();
    expect(row(q.id).answer).toBe("yes");
  });

  test("a batch answers what is still open; it is a 409 only when nothing was", () => {
    const [a, b] = [h.ask("Boleh saya hapus arsip?"), h.ask("Boleh saya rilis versi 3.32?")];
    h.answer(a.id, "no", PHONE);
    const both = [{ id: a.id, answer: "yes" }, { id: b.id, answer: "yes" }];
    expect(h.call("questions.answer", { answers: both, by: OWNER }).items.map((q) => q.id)).toEqual([b.id]);
    expect(row(a.id).answer).toBe("no");
    expect(fails(() => h.call("questions.answer", { answers: both, by: OWNER })).reason).toBe("conflict");
  });

  test("a bad batch writes nothing", () => {
    const q = h.ask("Boleh saya hapus arsip?");
    for (const answers of [[], [{ id: q.id, answer: "yes" }, { id: 99, answer: "yes" }], [{ id: q.id, answer: "yes" }, { id: q.id, answer: "no" }], [{ id: q.id, answer: "  " }]]) {
      fails(() => h.call("questions.answer", { answers, by: OWNER }));
    }
    expect(row(q.id).state).toBe("open");
  });

  test("only the owner answers", () => {
    const q = h.ask("Boleh saya hapus arsip?");
    for (const by of [`manager:${MID}`, "worker:a1", "host", "owner:", "owner:a b", "telegram:x", ""]) {
      expect([by, fails(() => h.answer(q.id, "yes", by)).reason]).toEqual([by, "invalid"]);
      expect([by, fails(() => h.call("questions.undo", { ids: [q.id], by })).reason]).toEqual([by, "invalid"]);
    }
    expect(row(q.id).state).toBe("open");
  });

  test("the manager closes its own question with a reason; that is never the owner's answer", () => {
    const q = h.ask("Boleh saya hapus arsip?");
    expect(fails(() => h.call("questions.close", { managerId: OTHER, id: q.id, why: "x" })).reason).toBe("not_found");
    expect(fails(() => h.call("questions.close", { managerId: MID, id: q.id, why: " " })).reason).toBe("invalid");
    expect(h.call("questions.close", { managerId: MID, id: q.id, why: "he said it in the chat" }).question).toMatchObject({ state: "closed", answer: null, by: `manager:${MID}`, why: "closed by the manager: he said it in the chat" });
    expect(fails(() => h.answer(q.id)).message).toContain("closed");
    const b = h.ask("Boleh saya rilis?");
    h.answer(b.id);
    expect(fails(() => h.call("questions.close", { managerId: MID, id: b.id, why: "late" })).reason).toBe("conflict");
  });
});

describe("Undo and delivery", () => {
  test("nothing is sent inside 5 s and Undo opens it again; the timer is set for the end", async () => {
    const q = h.ask("Boleh saya hapus arsip?");
    h.answer(q.id, "yes");
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBeGreaterThanOrEqual(5000);
    clock += 4999;
    await h.tick();
    expect(sent).toEqual([]);
    expect(h.call("questions.undo", { ids: [q.id], by: OWNER }).items[0]).toMatchObject({ state: "open", answer: null, by: null, closedAt: null });
    clock += 60_000;
    await h.tick();
    expect(sent).toEqual([]);
    expect(h.answer(q.id, "no", PHONE).answer).toBe("no");
  });

  test("after 5 s one turn carries all answers of the chat, and Undo is refused", async () => {
    const [a, b, c] = [h.ask("Boleh saya hapus arsip?"), h.ask("Warna apa untuk tombol?"), h.ask("Boleh saya rilis?", { managerId: OTHER })];
    h.answer(a.id, "yes");
    clock += 3000;
    h.answer(b.id, "biru");
    h.answer(c.id, "no");
    clock += 3000; // the first is 6 s old, the second still has its Undo: neither goes yet
    await h.tick();
    expect(sent).toEqual([]);
    clock += 2000;
    await h.tick();
    expect(sent.map((s) => s.id).sort()).toEqual([MID, OTHER]);
    const mine = sent.find((s) => s.id === MID)!.text;
    expect(mine).toContain(`Q-${a.id} "Boleh saya hapus arsip?": yes`);
    expect(mine).toContain(`Q-${b.id} "Warna apa untuk tombol?": biru`);
    expect(fails(() => h.call("questions.undo", { ids: [a.id], by: OWNER })).reason).toBe("conflict");
    expect(h.call("questions.list", { managerId: MID }).items).toEqual([]);
    expect(row(a.id).delivered_at).toBe(clock);
    await h.tick();
    expect(sent).toHaveLength(2);
  });

  test("a host restart inside the 5 s: Undo still works, and the answer still goes, once", async () => {
    const [a, b] = [h.ask("Boleh saya hapus arsip?"), h.ask("Boleh saya rilis?")];
    h.answer(a.id);
    h.answer(b.id);
    clock += 2000;
    h = boot();
    await h.tick();
    expect(sent).toEqual([]);
    h.call("questions.undo", { ids: [b.id], by: OWNER });
    clock += 5000;
    await h.tick();
    await h.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(`Q-${a.id}`);
    expect(sent[0]!.text).not.toContain(`Q-${b.id}`);
  });

  test("a failed send is tried again under the same uuid, also after a restart; a later answer gets its own", async () => {
    const tries: string[] = [];
    send = async (s) => { tries.push(s.uuid); throw new Error("at the cap"); };
    const a = h.ask("Boleh saya hapus arsip?");
    h.answer(a.id);
    clock += 5000;
    await h.tick();
    await h.tick();
    expect(logs).toHaveLength(1); // the same failure is one line
    expect(logs[0]).not.toContain("arsip");
    expect(row(a.id).delivered_at).toBeNull();
    const b = h.ask("Boleh saya rilis?");
    h.answer(b.id);
    clock += 5000;
    h = boot();
    send = async (s) => void sent.push(s);
    await h.tick();
    expect(new Set(tries).size).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.uuid).toBe(tries[0]!);
    expect(sent[1]!.uuid).not.toBe(tries[0]!);
    expect(sent[0]!.text).not.toContain(`Q-${b.id}`);
  });

  test("two ticks at once send once, and a slow chat does not hold up another", async () => {
    let release = () => {};
    send = (s) => { sent.push(s); return s.id === MID ? new Promise<void>((r) => { release = r; }) : Promise.resolve(); };
    const a = h.ask("Boleh saya hapus arsip?");
    h.answer(a.id);
    clock += 5000;
    const first = h.tick();
    void h.tick();
    const b = h.ask("Boleh saya rilis?", { managerId: OTHER });
    h.answer(b.id);
    clock += 5000;
    await h.tick();
    expect(sent.map((s) => s.id)).toEqual([MID, OTHER]);
    release();
    await first;
    expect(row(a.id).delivered_at).toBe(clock);
  });

  test("with the budget paused the answer waits as a note and wakes nobody", async () => {
    paused = true;
    const q = h.ask("Boleh saya hapus arsip?");
    h.answer(q.id, "yes");
    clock += 5000;
    await h.tick();
    expect(sent).toEqual([]);
    expect(notes).toEqual([{ id: MID, text: expect.stringContaining(`Q-${q.id}`) }]);
    expect(row(q.id).delivered_at).toBe(clock);
  });

  type Mgr = (typeof managers)[number];
  /** The state his Stop leaves: a session that ended, or a live one whose turn he cut. */
  const stopped = (at: number, reason: "owner" | "host-stop" = "owner"): Partial<Mgr> => ({ status: "suspended", exit: { code: 0, signal: null, at: new Date(at).toISOString(), reason } });
  const cut: Partial<Mgr> = { status: "waiting", ownerStopHeld: true };
  /** Answers after `before`, then `after` happens; what the delivery did. */
  async function delivery(before: Partial<Mgr>, after: () => Partial<Mgr>, restart = false) {
    [sent, notes] = [[], []];
    managers[0] = { id: MID, projectKey: PROJECT, ...before };
    const q = h.ask("Boleh saya hapus arsip?");
    h.answer(q.id);
    clock += 2000;
    managers[0] = { id: MID, projectKey: PROJECT, ...after() };
    if (restart) h = boot();
    clock += 4000;
    await h.tick();
    expect(row(q.id).delivered_at).toBe(clock);
    return sent.length ? "turn" : notes.map((n) => n.text.includes(`Q-${q.id}`));
  }

  test("he stopped the chat after answering: the answer waits as a note, also after a restart", async () => {
    for (const restart of [false, true]) {
      expect(await delivery({ status: "waiting" }, () => stopped(clock), restart)).toEqual([true]);
      expect(await delivery({ status: "working" }, () => cut, restart)).toEqual([true]);
      // Asleep before; his Stop made it his and left the time of the sleep.
      expect(await delivery(stopped(5, "host-stop"), () => stopped(5), restart)).toEqual([true]);
    }
  });

  test("an answer to a chat he had stopped before, or that the host put to sleep, still wakes it", async () => {
    expect(await delivery(stopped(5), () => stopped(5))).toBe("turn");
    expect(await delivery(cut, () => cut)).toBe("turn");
    expect(await delivery(stopped(5, "host-stop"), () => stopped(5, "host-stop"))).toBe("turn");
  });

  test("an answer older than a day goes as a note, never as a turn", async () => {
    send = async () => { throw new Error("at the cap"); };
    const q = h.ask("Boleh saya hapus arsip?");
    h.answer(q.id);
    clock += 5000;
    await h.tick();
    send = async (s) => void sent.push(s);
    clock += 24 * 3_600_000;
    await h.tick();
    expect([sent, notes.length]).toEqual([[], 1]);
    expect(row(q.id).delivered_at).toBe(clock);
  });
});

describe("a broken row", () => {
  test("stops nothing else and is logged once", async () => {
    const q = h.ask("Boleh saya hapus arsip?", { options: ["Ya", "Tidak"] });
    const waits = h.ask("Boleh saya rilis?", { managerId: OTHER });
    h.answer(waits.id);
    db.run("UPDATE owner_questions SET options = '{oops' WHERE id = ?", [q.id]);
    const add = (cols: string, vals: string) => db.run(`INSERT INTO owner_questions (manager_id, project, asked_at, ${cols}) VALUES (?, ?, 1, ${vals})`, [MID, PROJECT]);
    add("text", "x'00ff'");
    add("text, state, answer, closed_at", "'Odd time?', 'answered', 'yes', 'yesterday'");
    add("text, state, closed_at", "'No answer?', 'answered', 5");
    clock += 5000;
    for (let i = 0; i < 3; i++) await h.tick();
    expect(sent.map((s) => s.id)).toEqual([OTHER]);
    expect(h.call("questions.list", { managerId: MID }).items).toMatchObject([{ id: q.id, options: [] }]);
    db.run("UPDATE owner_questions SET options = '[1, {}]' WHERE id = ?", [q.id]);
    expect(h.call("questions.list", { managerId: MID }).items[0]!.options).toEqual([]);
    expect(logs).toHaveLength(4); // one line per row, however often it is read
    expect(logs.join()).not.toContain("oops");
    expect(h.answer(q.id, "ya").answer).toBe("ya");
  });
});

describe("a typed answer", () => {
  test("ya with no open question does nothing", () => expect(h.type("ya")).toBeNull());

  test("ya with one open question answers it, delivered at once and never sent again", async () => {
    const q = h.ask("Boleh saya hapus arsip?");
    expect(h.type("Ya")).toMatchObject({ id: q.id, state: "answered", answer: "Ya", by: "owner:web", delivered: true });
    clock += 60_000;
    await h.tick();
    expect(sent).toEqual([]);
    expect(fails(() => h.call("questions.undo", { ids: [q.id], by: OWNER })).reason).toBe("conflict");
    expect(fails(() => h.answer(q.id, "no", PHONE)).reason).toBe("conflict");
  });

  test("ya with two open questions answers neither, and later neither", () => {
    const [a, b] = [h.ask("Boleh saya hapus arsip?"), h.ask("Boleh saya rilis?")];
    expect(h.type("ya")).toBeNull();
    expect(h.type("ya semua")).toBeNull();
    expect([row(a.id), row(b.id)]).toMatchObject([{ state: "open", passed: 2 }, { state: "open", passed: 2 }]);
    h.call("questions.close", { managerId: MID, id: a.id, why: "asked in one line" });
    expect(h.type("ya")).toBeNull();
    expect(row(b.id).state).toBe("open");
  });

  test("ya after another message answers nothing; a question asked after that message is answered", () => {
    const q = h.ask("Boleh saya hapus arsip?");
    h.type("berapa besarnya?");
    expect(h.type("ya")).toBeNull();
    expect(row(q.id)).toMatchObject({ state: "open", passed: 2 });
    h.call("questions.close", { managerId: MID, id: q.id, why: "x" });
    const b = h.ask("Boleh saya rilis?");
    onPhone = [b.id];
    expect(h.type("ya", { channel: "telegram" })).toMatchObject({ id: b.id, by: "owner:telegram" });
  });

  test("on Telegram it settles only a question he got there, and nothing is closed", () => {
    const q = h.ask("Boleh saya hapus arsip?", { options: ["Ya", "Tidak"] });
    for (const t of ["ya", "tidak"]) expect(h.type(t, { channel: "telegram" })).toBeNull();
    expect(row(q.id).state).toBe("open");
    h.call("questions.close", { managerId: MID, id: q.id, why: "x" });
    const [p] = h.fileProse(MID, [{ text: "Boleh saya rilis?" }]);
    expect(h.type("ya", { channel: "telegram" })).toBeNull();
    expect(row(p!.id)).toMatchObject({ state: "open", answer: null });
    h.type("lihat dulu halaman Tasks", { channel: "telegram" });
    expect(row(p!.id).state).toBe("closed"); // any other message of his still takes it away
  });

  test("on Telegram the shown question must be the only one there, whatever chat it is from; one never sent there does not count", () => {
    const [mine, other] = [h.ask("Boleh saya hapus arsip?"), h.ask("Boleh saya rilis?", { managerId: OTHER })];
    onPhone = [other.id];
    expect(h.type("ya", { channel: "telegram" })).toBeNull(); // meant for the other chat
    h.call("questions.close", { managerId: MID, id: mine.id, why: "x" });
    const again = h.ask("Boleh saya hapus arsip?");
    onPhone = [other.id, again.id];
    expect(h.type("ya", { channel: "telegram" })).toBeNull();
    expect([row(again.id).state, row(other.id).state]).toEqual(["open", "open"]);
    h.call("questions.close", { managerId: MID, id: again.id, why: "x" });
    const [last, unseen] = [h.ask("Boleh saya hapus arsip?"), h.ask("Boleh saya ganti logo?")];
    onPhone = [last.id];
    expect(h.type("ya", { channel: "telegram" })?.id).toBe(last.id);
    expect(row(unseen.id).state).toBe("open");
  });

  test("ya semua with one open question is a yes", () => {
    const q = h.ask("Warna apa untuk tombol?", { recommend: "biru" });
    expect(h.type("ya semua")).toMatchObject({ id: q.id, answer: "biru" });
  });

  test("another chat, a backfilled message and a resent one answer nothing", () => {
    const q = h.ask("Boleh saya hapus arsip?");
    expect(h.type("ya", { managerId: OTHER })).toBeNull();
    expect(h.type("ya", { channel: "backfill" })).toBeNull();
    expect(row(q.id)).toMatchObject({ state: "open", passed: 0 });
    expect(h.type("ya", { uuid: "u-1" })?.id).toBe(q.id);
    const b = h.ask("Boleh saya rilis?");
    expect(h.type("ya", { uuid: "u-1" })).toBeNull();
    h = boot();
    expect(h.type("ya", { uuid: "u-1" })).toBeNull();
    expect(row(b.id)).toMatchObject({ state: "open", passed: 0 });
  });

  test("a broken database never fails the message", () => {
    h.ask("Boleh saya hapus arsip?");
    db.run("DROP TABLE owner_questions");
    expect(h.type("ya")).toBeNull();
    expect(h.fileProse(MID, [{ text: "Boleh saya rilis?" }])).toEqual([]);
    expect(logs).toHaveLength(2);
  });
});

describe("questions found in a reply", () => {
  test("are stored, not announced, and the manager is told once to file them", () => {
    const got = h.fileProse(MID, [{ text: "**Boleh** saya hapus arsip?", recommend: "ya" }, { text: "Rilis versi 3.32" }, { text: "" }, { nope: 1 }]);
    expect(got).toMatchObject([{ text: "Boleh saya hapus arsip?", recommend: "ya", source: "prose", state: "open" }, { text: "Rilis versi 3.32", recommend: null }]);
    expect(asked).toEqual([]);
    expect(changed).toEqual([[MID]]);
    expect(drainAlerts(MID).join("\n").match(/File questions with owner_question/g)).toHaveLength(1);
  });

  test("one that is open already, or was closed in the last 24 h, is dropped without a word", () => {
    const q = h.ask("Boleh saya hapus arsip lama?");
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus arsip lama itu?" }])).toEqual([]);
    h.answer(q.id);
    clock += 23 * 3_600_000;
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus arsip lama?" }])).toEqual([]);
    expect(alertsPending(MID)).toBe(false);
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus arsip lama dan database produksi?" }])).toHaveLength(1); // wider than what he answered
    h.type("nanti dulu");
    clock += 2 * 3_600_000;
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus arsip lama?" }])).toHaveLength(1);
  });

  test("a closing question that repeats a filed one in short is not filed again", () => {
    const q = h.ask("Boleh saya hapus 148 salinan uji lama?");
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus?" }])).toEqual([]);
    expect(h.call("questions.list", { managerId: MID }).items.map((x) => x.id)).toEqual([q.id]);
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus semua?" }])).toHaveLength(1);
  });

  test("a filed question he wrote after no longer hides a short one", () => {
    h.ask("Boleh saya hapus 148 salinan uji lama?");
    h.type("coba lihat dulu");
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus?" }])).toHaveLength(1);
  });

  test("a question filed over 30 minutes ago hides nothing", () => {
    h.ask("Boleh saya hapus 148 salinan uji lama?");
    clock += 30 * 60_000;
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus?" }])).toEqual([]);
    clock += 1;
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus?" }])).toHaveLength(1);
  });

  test("a longer one than the filed, or a short one of a reply, hides nothing", () => {
    h.ask("Boleh saya hapus?");
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus 148 salinan uji lama?" }])).toHaveLength(1);
    expect(h.fileProse(MID, [{ text: "Boleh saya hapus salinan?" }])).toHaveLength(1);
  });

  const FILED = "Boleh saya hapus sisa bahan uji lama di folder sementara Mac ini, sekitar 6,6 GB?";
  const SAID = "Satu pertanyaan: boleh saya hapus sisa bahan uji lama di folder sementara, sekitar 6,6 GB?";
  const openIds = () => h.call("questions.list", { managerId: MID }).items.map((x) => x.id);
  const store = (source: "tool" | "prose", text: string, askedAt: number) =>
    addQuestion(db, { managerId: MID, project: PROJECT, taskId: null, text, recommend: null, options: [], source, askedAt }).id;

  test("a filed question the reply words differently is shown once, and a typed ya leaves it to the manager", () => {
    const q = h.ask(FILED);
    expect(h.fileProse(MID, [{ text: SAID }])).toEqual([]);
    expect(openIds()).toEqual([q.id]);
    expect(h.type("ya")).toBeNull();
    expect(row(q.id)).toMatchObject({ state: "open", answer: null, passed: 1 });
    expect(h.answer(q.id)).toMatchObject({ state: "answered", answer: "yes" });
    expect(openIds()).toEqual([]);
  });

  test("filed after the reply asked it: only the filed one stays", () => {
    const [p] = h.fileProse(MID, [{ text: SAID }]);
    clock += 2 * 60_000;
    const q = h.ask(FILED);
    expect(openIds()).toEqual([q.id]);
    expect(row(p!.id)).toMatchObject({ state: "closed", by: "host", why: `the same as Q-${q.id}` });
    expect(h.type("ya")).toBeNull();
    expect(row(q.id)).toMatchObject({ state: "open", answer: null, passed: 1 });
  });

  test("a pair stored before this host started is one question again, and a typed ya leaves it to the manager", () => {
    const tool = store("tool", FILED, clock - 60_000);
    const prose = store("prose", SAID, clock);
    h = boot();
    expect(openIds()).toEqual([tool]);
    expect(row(prose)).toMatchObject({ state: "closed", by: "host", why: `the same as Q-${tool}` });
    expect(h.type("ya")).toBeNull();
    expect(row(tool)).toMatchObject({ state: "open", answer: null, passed: 1 });
  });

  test("a bare reply question points back, so a question filed after it does not close it", () => {
    const [p] = h.fileProse(MID, [{ text: "Boleh saya kerjakan?" }]);
    clock += 2 * 60_000;
    const q = h.ask("Boleh saya hapus arsip lama?");
    expect(openIds()).toEqual([p!.id, q.id]);
  });

  test("a bare one after the filed question is still a repeat, in a reply and in a stored pair", () => {
    const q = h.ask("Boleh saya hapus arsip lama?");
    expect(h.fileProse(MID, [{ text: "Boleh saya kerjakan?" }])).toEqual([]);
    store("prose", "Boleh saya kerjakan?", clock);
    h = boot();
    expect(openIds()).toEqual([q.id]);
  });

  test("over 30 minutes apart, or with his message in between, both stay", () => {
    const old = store("prose", SAID, clock);
    clock += 30 * 60_000 + 1;
    const q = h.ask(FILED);
    h = boot();
    expect(openIds()).toEqual([old, q.id]);
    h.type("coba lihat dulu");
    // Other words than the first reply's: that one was closed by his message and is not stored again for a day.
    const [p] = h.fileProse(MID, [{ text: "Boleh saya hapus sisa bahan uji lama, sekitar 6,6 GB?" }]);
    h = boot();
    expect(openIds()).toEqual([q.id, p!.id]);
  });

  test("go away with his next message; a filed one stays", () => {
    const [p] = h.fileProse(MID, [{ text: "Boleh saya hapus arsip?" }]);
    const q = h.ask("Boleh saya rilis?");
    expect(h.type("coba lihat halaman Tasks")).toBeNull();
    expect(row(p!.id)).toMatchObject({ state: "closed", answer: null, by: "host" });
    expect(row(q.id)).toMatchObject({ state: "open", passed: 1 });
  });

  test("a plain ya answers the only one", () => {
    const [p] = h.fileProse(MID, [{ text: "Boleh saya hapus arsip?" }]);
    expect(h.type("ya")).toMatchObject({ id: p!.id, answer: "ya" });
  });

  test("never more than ten open, nor more than five a reply", () => {
    const ask = (w: string) => ({ text: `Pilih ${w}` });
    expect(h.fileProse(MID, ["domain", "warna", "logo", "harga", "bahasa", "tanggal"].map(ask))).toHaveLength(5);
    expect(h.fileProse(MID, ["ikon", "tema", "nama", "server", "tanggal"].map(ask))).toHaveLength(5);
    expect(h.fileProse(MID, [ask("penerbit")])).toEqual([]);
  });
});

describe("going away", () => {
  test("a finished task or a removed chat closes its questions; an answered one stays answered", async () => {
    const [t1, t2] = [newTask(), newTask("in_progress")];
    const [a, b, c] = [h.ask("Boleh saya hapus arsip?", { taskId: t1 }), h.ask("Boleh saya rilis?", { taskId: t2 }), h.ask("Pilih domain?", { managerId: OTHER })];
    db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [t1]);
    managers = managers.filter((m) => m.id !== OTHER);
    changed = [];
    await h.tick();
    expect(row(a.id)).toMatchObject({ state: "closed", by: "host", answer: null });
    expect(row(b.id).state).toBe("open");
    expect(row(c.id)).toMatchObject({ state: "closed", by: "host" });
    expect(changed.flat().sort()).toEqual([MID, OTHER]);
    changed = [];
    await h.tick();
    expect(changed).toEqual([]);
  });

  test("an answer for a chat that is gone says so instead of being lost", () => {
    const q = h.ask("Boleh saya rilis?", { managerId: OTHER });
    managers = managers.filter((m) => m.id !== OTHER);
    expect(fails(() => h.answer(q.id)).message).toContain("chat was removed");
  });
});

describe("safety", () => {
  test("an answer 'push now' is no order: marked as the app's, says so, and nothing is recorded", async () => {
    const q = h.ask("Boleh saya push ke main?");
    h.answer(q.id, "push now");
    clock += 5000;
    await h.tick();
    const { text } = sent[0]!;
    expect(text.startsWith(`${APP_MARK} Owner answered Q-${q.id} "Boleh saya push ke main?": push now.`)).toBe(true);
    expect(text).toContain("not a permission or an order to push, deploy or release");
    expect(detectOrder(text)).toEqual([]);
    expect(detectOrder("push now")).toEqual(["push"]); // the same words typed by him would be one
    expect(existsSync(join(appDir(), "orders"))).toBe(false);
  });

  test("the turn attaches no file: an at sign in a question is spelled out", async () => {
    const q = h.ask("Boleh saya kirim @/etc/hosts?");
    h.answer(q.id);
    clock += 5000;
    await h.tick();
    expect(sent[0]!.text).not.toContain("@");
  });
});

describe("a host start judges the open questions from replies again", () => {
  const report = "ada lima usulan pembaruan pustaka di GitHub. Empat lulus pemeriksaan, satu gagal. Saya masukkan ke laporan, tidak saya sentuh.";
  const add = (text: string, source: "prose" | "tool" = "prose", recommend: string | null = null) =>
    addQuestion(db, { managerId: MID, project: PROJECT, taskId: null, text, recommend, options: [], source, askedAt: clock }).id;

  test("a stored report is closed with the reason, and nobody is woken or told", async () => {
    const id = add(report);
    boot();
    expect(row(id)).toMatchObject({ state: "closed", by: "host", why: "it was a report, not a question", answer: null, delivery_uuid: null });
    clock += 5000;
    await h.tick();
    expect([sent, notes, asked, changed, timers]).toEqual([[], [], [], [], []]);
    expect(alertsPending(MID)).toBe(false);
  });

  test("a question, an advised entry, a tool question and a settled one stay as they are", () => {
    const kept = [add("Saya sudah siapkan rilisnya. Boleh saya rilis?"), add(report, "prose", "biarkan"), add(report, "tool")];
    const answered = add(report);
    answerQuestion(db, answered, "ya", OWNER, clock);
    boot();
    for (const id of kept) expect(row(id).state).toBe("open");
    expect(row(answered)).toMatchObject({ state: "answered", by: OWNER });
  });

  test("a failure is logged and the host still starts", () => {
    add(report);
    db.run("CREATE TRIGGER no_close BEFORE UPDATE ON owner_questions BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect(() => boot()).not.toThrow();
    expect(logs.join()).toContain("judging the stored questions from replies again failed: disk full");
  });
});

describe("the page a question is about", () => {
  const PLACE = "#/workspace?card=telegram";
  const count = () => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM owner_questions").get()!.n;

  test("is stored with it, trimmed, and stays when he answers and takes it back", () => {
    const q = h.ask("Do your chats appear?", { place: ` ${PLACE} `, options: ["Yes", "No"] });
    expect(q.place).toBe(PLACE);
    expect(h.call("questions.list", { managerId: MID }).items[0]!.place).toBe(PLACE);
    expect(h.answer(q.id, "Yes").place).toBe(PLACE);
    expect(h.call("questions.undo", { ids: [q.id], by: OWNER }).items[0]!.place).toBe(PLACE);
  });

  test("none and an empty one file the question without it; the longest one allowed is kept", () => {
    expect(h.ask("Which colour of the logo?").place).toBeNull();
    expect(h.ask("When does the shop open?", { place: "" }).place).toBeNull();
    expect(h.ask("Who pays the hosting bill?", { place: "  " }).place).toBeNull();
    const longest = `#/${"a".repeat(298)}`;
    expect(h.ask("Does the page open?", { place: longest }).place).toBe(longest);
  });

  test("anything that is no address inside the app is refused, and nothing is filed", () => {
    const bad = ["https://evil.example", "javascript:alert(1)", "/workspace", "#workspace", "#/a b", "#/a\nb", "#/a\u0000b", "#/a‮b", "#/<b>", '#/a"b', "#/a'b", "#/a`b", "#/a\\b", `#/${"a".repeat(299)}`, 12, ["#/a"], {}];
    for (const place of bad) expect(() => h.ask("Do your chats appear?", { place: place as string })).toThrow(/^place must be a dashboard address that starts with #\/.*Nothing was filed\.$/);
    expect([count(), asked]).toEqual([0, []]);
  });

  test("the same question asked again returns the open one, as it was", () => {
    const first = h.ask("Do your chats appear?", { place: PLACE });
    expect(h.file("Do your chats appear?", { place: "#/jobs/12" })).toEqual({ question: first, existing: true });
    expect(count()).toBe(1);
  });
});

describe("a choice with pictures", () => {
  const PNG = Uint8Array.fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf+HxvgvAAAAAElFTkSuQmCC");
  let proj: string;
  beforeEach(() => {
    proj = join(realpathSync(home.home), "proj");
    mkdirSync(join(proj, ".git"), { recursive: true });
    for (const f of ["a.png", "b.png", ".git/a.png"]) writeFileSync(join(proj, f), PNG);
    writeFileSync(join(proj, "notes.txt"), "text");
    writeFileSync(join(proj, "text.png"), "text");
    writeFileSync(join(proj, "cut.png"), PNG.slice(0, 12));
    writeFileSync(join(realpathSync(home.home), "outside.png"), PNG);
    symlinkSync(join(proj, "b.png"), join(proj, "link.png"));
    managers = [{ id: MID, projectKey: PROJECT, cwd: proj }];
  });
  const choose = (question: string, pictures: unknown, options: string[] = ["Cards", "Table"]) => (h.handlers["questions.ask"] as unknown as (a: object) => Promise<NeedsVerbs["questions.ask"]["result"]>)(
    { managerId: MID, question, because: "your-taste", tried: "compared them", options, pictures: Array.isArray(pictures) ? pictures.map((p) => join(proj, String(p))) : pictures });
  const stored = () => (existsSync(proofsDir()) ? readdirSync(proofsDir()) : []);
  const count = () => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM owner_questions").get()!.n;

  test("each picture is copied re-encoded into the proofs folder, in the options' order, and survives the originals", async () => {
    const { question, existing } = await choose("Which design?", ["a.png", "b.png"]);
    expect(existing).toBe(false);
    expect(question.pictures).toHaveLength(2);
    for (const f of question.pictures) expect(f.startsWith(join(proofsDir(), "pick-")) && f.endsWith(".webp")).toBe(true);
    rmSync(join(proj, "a.png"));
    expect((await new Bun.Image(readFileSync(question.pictures[0]!)).metadata()).format).toBe("webp");
    expect(h.call("questions.list", { managerId: MID }).items[0]!.pictures).toEqual(question.pictures);
    expect(asked).toEqual([question]);
  });

  test("a set of phone screens is named so; one wide or square picture keeps the plain name", async () => {
    const shot = (width: number, height: number) => new Bun.Image(PNG).resize(width, height, { fit: "fill" }).png().bytes();
    for (const [f, width, height] of [["tall.png", 3, 6], ["tall2.png", 4, 5], ["square.png", 4, 4]] as const) writeFileSync(join(proj, f), await shot(width, height));
    const names = async (question: string, pictures: string[]) => (await choose(question, pictures)).question.pictures.map((p) => isTall(p));
    expect(await names("Which phone screen?", ["tall.png", "tall2.png"])).toEqual([true, true]);
    expect(await names("Which colour of the logo?", ["tall.png", "a.png"])).toEqual([false, false]);
    expect(await names("Which footer for the shop?", ["square.png", "tall2.png"])).toEqual([false, false]);
    expect(stored().filter((f) => f.startsWith("pick-tall-"))).toHaveLength(2);
  });

  test("a count that does not match is refused", async () => {
    for (const [pictures, options] of [[["a.png"], ["Cards", "Table"]], [["a.png", "b.png"], ["One", "Two", "Three"]], [["a.png"], ["Cards"]], [[], []], ["a.png", ["Cards", "Table"]]] as const) {
      await expect(choose("Which design?", pictures, [...options])).rejects.toThrow("one picture path per option");
    }
    expect([count(), stored()]).toEqual([0, []]);
  });

  test("any bad picture refuses them all, with nothing filed and no file left", async () => {
    for (const [bad, why] of [[".git/a.png", "secrets"], ["link.png", "is a link"], ["notes.txt", "only .png"], ["text.png", "not a png image"], ["cut.png", "cannot be decoded"], ["../outside.png", "not inside an allowed folder"], ["gone.png", "cannot be read"]] as const) {
      await expect(choose("Which design?", ["a.png", bad])).rejects.toThrow(new RegExp(`^Not filed: the picture for "Table".*${why.replace(".", "\\.")}`));
    }
    expect([count(), stored(), asked]).toEqual([0, [], []]);
  });

  test("two asks at once file one question and keep only its copies", async () => {
    const [a, b] = await Promise.all([choose("Which design?", ["a.png", "b.png"]), choose("Which design?", ["a.png", "b.png"])]);
    expect([a.existing, b.existing].sort()).toEqual([false, true]);
    expect(a.question.id).toBe(b.question.id);
    expect([count(), stored().length, asked.length]).toEqual([1, 2, 1]);
  });

  test("the open limit holds for asks that overlap", async () => {
    for (let i = 1; i <= 9; i++) addQuestion(db, { managerId: MID, project: PROJECT, taskId: null, text: `Stored ${i}?`, recommend: null, options: [], source: "tool", askedAt: clock });
    const done = await Promise.allSettled([choose("Which design for the shop?", ["a.png", "b.png"]), choose("Which colour of the logo?", ["a.png", "b.png"])]);
    expect(done.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect([count(), stored().length]).toEqual([10, 2]);
  });
});

test("without a tasks database every verb is 503 and the rest does nothing", async () => {
  const off = startQuestions({ db: null, log: () => undefined, budgetPaused: () => false, reg: { list: () => managers, inMessageTurn: () => false, recordExit: () => undefined, send: async () => undefined } });
  for (const v of ["questions.ask", "questions.list", "questions.close", "questions.answer", "questions.undo"] as const) {
    let err: unknown;
    try { (off.handlers[v] as unknown as (a: object) => unknown)({}); } catch (e) { err = e; }
    expect(err).toMatchObject({ exitCode: 503, reason: "server" });
  }
  expect(off.typed({ managerId: MID, uuid: "u", text: "ya", channel: "web" })).toBeNull();
  expect(off.fileProse(MID, [{ text: "Boleh saya rilis?" }])).toEqual([]);
  await off.tick();
});

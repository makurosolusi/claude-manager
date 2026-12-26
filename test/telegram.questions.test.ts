import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostArgs, HostResult, HostVerb, ManagerRecord } from "../src/host/host.types.ts";
import type { OwnerQuestion } from "../src/needs/needs.types.ts";
import { startQuestions, type Questions } from "../src/tasks/questions.host.ts";
import { questionNotice } from "../src/telegram/telegram.questions.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { createCallbacks } from "../src/telegram/telegram.callbacks.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { TelegramPairing } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { formatParts } from "../src/telegram/telegram.format.ts";
import { createInbound, FORWARDED_LABEL, TELEGRAM_LABEL } from "../src/telegram/telegram.inbound.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import { MD_MARK } from "../src/telegram/telegram.text.ts";
import type { OutItem, TelegramSettings, TgApi, TgMessage } from "../src/telegram/telegram.types.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

// A manager's filed question on Telegram, end to end over the real question store and the real button nonces: only the Bot API, the
// outbox and the registry are fakes. The host wiring is played by `onAsked` and `call` below.
useTempHome();
const OWNER = 42; // test-only ids
const STRANGER = 7;
const CHAT = "11111111-2222-3333-4444-555555555555";
const OTHER = "22222222-3333-4444-5555-666666666666";
const NAMES: Record<string, string> = { [CHAT]: "Shop", [OTHER]: "Blog" };
const VAULT = "vault-value-1"; // test-only
const BIDI = String.fromCharCode(0x202e); // turns the reading direction around

interface Shown extends OutItem { id: number }
let dir: string;
let dbs: Database[];
let clock: number;
let shown: Shown[];
let api: { method: string; params: Record<string, unknown> }[];
let delivered: { id: string; text: string }[];
let orders: string[];
let logs: string[];
let questions: Questions;
let notifier: ReturnType<typeof createNotifier>;
let inbound: ReturnType<typeof createInbound>;
let state: { settings: Partial<TelegramSettings>; watching: boolean; afk: boolean; quiet: boolean; asleep: boolean; target: string; editFails: boolean; down: boolean };

const call = async <V extends HostVerb>(verb: V, args: HostArgs<V>): Promise<HostResult<V>> => {
  if (verb === "tasks.capture") return questions.typed(args as never) as never;
  if (state.down && verb === "questions.answer") throw new Error("disk full");
  return (await (questions.handlers[verb] as unknown as (a: unknown) => unknown)(args)) as HostResult<V>;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tg-questions-"));
  const tasksDb = openTasksDb(join(dir, "tasks.db"));
  const tgDb = openTelegramDb(join(dir, "telegram.db"));
  dbs = [tasksDb, tgDb];
  clock = 1_800_000_000_000;
  [shown, api, delivered, orders, logs] = [[], [], [], [], []];
  state = { settings: {}, watching: false, afk: false, quiet: false, asleep: false, target: CHAT, editFails: false, down: false };
  const now = () => clock;
  const nameOf = (id: string) => NAMES[id] ?? id;
  const redact = (t: string) => t.split(VAULT).join("***");
  const callbacks = createCallbacks({ db: tgDb, now });
  /** The outbox: the message gets an id and its buttons are tied to it, as telegram.host.ts does. */
  const push = (i: OutItem) => {
    const id = 100 + shown.length;
    shown.push({ ...i, text: redact(i.text), id });
    callbacks.bind((i.buttons ?? []).flat().map((b) => b.callback_data), OWNER, id);
    return true;
  };
  questions = startQuestions({
    db: tasksDb, log: (l) => logs.push(l), budgetPaused: () => false, now, later: () => undefined,
    onAsked: (question) => notifier.onEvent({ type: "question", managerId: question.managerId, question }),
    shownOnTelegram: (id) => shown.some((i) => i.dedupe === `question:${id}`),
    reg: { list: () => [{ id: CHAT, projectKey: "-tmp-shop" }, { id: OTHER, projectKey: "-tmp-blog" }], inMessageTurn: () => false, recordExit: () => undefined, send: async () => undefined },
  });
  notifier = createNotifier({
    push, issue: callbacks.issue, settings: () => ({ ...TELEGRAM_DEFAULTS, ...state.settings }), afk: () => state.afk, watching: () => state.watching, nameOf,
    inQuiet: () => state.quiet, sleeping: () => state.asleep, now, target: () => state.target, redact, log: (l) => void logs.push(l),
    openQuestions: async (managerId) => {
      if (state.down) throw new Error("disk full");
      return (await call("questions.list", { managerId })).items;
    },
  });
  const bot: TgApi = {
    call: async <T,>(method: string, params: Record<string, unknown> | FormData) => {
      api.push({ method, params: params as Record<string, unknown> });
      if (state.editFails && method === "editMessageText") throw new Error("message to edit not found");
      return true as T;
    },
  };
  const isOwner: TelegramPairing["isOwner"] = (f, c) => f?.id === OWNER && c.type === "private";
  inbound = createInbound({
    pairing: { isOwner, claim: () => null, owner: () => ({ userId: OWNER, chatId: OWNER, name: "Owner", username: null, pairedAt: 1 }) } as unknown as TelegramPairing,
    callbacks, api: () => bot, push, target: () => state.target, managers: () => [] as ManagerRecord[], nameOf, sessionOf: (id) => id,
    deliver: async (id, text) => void delivered.push({ id, text }), call, recordOrder: (_s, text) => void orders.push(text),
    track: () => undefined, setAfk: () => undefined, onCandidate: () => undefined, now, log: (l) => void logs.push(l), redact,
  });
});
afterEach(() => {
  for (const db of dbs) db.close();
  removeTempDir(dir);
});

const verb = <V extends HostVerb>(v: V, a: HostArgs<V>) => Bun.peek((questions.handlers[v] as unknown as (x: unknown) => HostResult<V>)(a)) as HostResult<V>;
const ask = (question: string, o: { recommend?: string; options?: string[]; managerId?: string } = {}): OwnerQuestion => verb("questions.ask", { managerId: CHAT, question, because: "only-you-know", tried: "looked in the notes", ...o }).question;
const rowOf = (id: number) => dbs[0]!.query<{ state: string; answer: string | null; by: string | null }, [number]>("SELECT state, answer, by FROM owner_questions WHERE id = ?").get(id)!;
const last = () => shown.at(-1)!;
const labels = (i: OutItem) => (i.buttons ?? []).map((r) => r.map((b) => b.text));
const say = (text: string, p: Partial<TgMessage> = {}) =>
  inbound.onUpdate({ update_id: 1, message: { message_id: 1, from: { id: OWNER, is_bot: false, first_name: "O" }, chat: { id: OWNER, type: "private" }, date: clock / 1000, text, ...p } });
/** Presses the button that starts with `label` on message `m`. */
const press = (m: Shown, label: string, from = OWNER) => {
  const b = (m.buttons ?? []).flat().find((x) => x.text.startsWith(label));
  if (!b) throw new Error(`no button ${label} on: ${m.text}`);
  return inbound.onUpdate({ update_id: 2, callback_query: { id: "cq", from: { id: from, is_bot: false, first_name: "x" }, data: b.callback_data, message: { message_id: m.id, chat: { id: from, type: "private" }, text: m.text } } });
};
const edits = () => api.filter((c) => c.method === "editMessageText").map((c) => c.params);

describe("a filed question arrives on Telegram", () => {
  test("options become buttons, one per row, the recommended one marked; the text names the chat and the advice", () => {
    ask("Which database do we use?", { options: ["Postgres", "SQLite"], recommend: "sqlite" });
    expect(shown).toHaveLength(1);
    expect(last()).toMatchObject({ kind: "questions", text: "Shop asks: Which database do we use?\nRecommended: sqlite", dedupe: "question:1" });
    expect(labels(last())).toEqual([["Postgres"], ["SQLite (recommended)"]]);
  });

  test("a yes/no question gets Yes and No, and marks the one the advice names", () => {
    ask("May I delete the old logs?", { recommend: "Yes" });
    expect(labels(last())).toEqual([["Yes (recommended)", "No"]]);
    ask("May I rename the header file?", { recommend: "after the merge" });
    expect(labels(last())).toEqual([["Yes", "No"]]);
    expect(last().text).toEndWith("\nRecommended: after the merge");
  });

  test("where a quoted reply cannot reach the asker it names the chat to answer in", () => {
    const q = { id: 1, managerId: "a", text: "Which name?", options: [], recommend: null } as unknown as OwnerQuestion;
    const text = (unroutable: boolean) => questionNotice(q, { nameOf: (id) => `chat-${id}`, issue: () => "n", redact: (t) => t, target: () => "b", unroutable: () => unroutable }).text;
    expect(text(true)).toContain("Answer it in the chat chat-a; messages here go to chat-b.");
    expect(text(false)).toContain("Reply to this message in your own words; it goes to chat-a.");
  });

  test("a free-text question has no buttons and says he can just reply; asked from another chat it says where", () => {
    ask("What name should the shop have?");
    expect(last().buttons).toBeUndefined();
    expect(last().text).toBe("Shop asks: What name should the shop have?\nJust reply here in your own words.");
    ask("What name should the blog have?", { managerId: OTHER });
    expect(last().text).toBe("Blog asks: What name should the blog have?\nReply to this message in your own words; it goes to Blog.");
  });

  test("a choice with pictures keeps text and buttons and says where the pictures are", () => {
    const q = { id: 1, managerId: "a", text: "Which design?", options: ["Cards", "Table"], pictures: ["/a.webp", "/b.webp"], recommend: null } as unknown as OwnerQuestion;
    const n = questionNotice(q, { nameOf: () => "Shop", issue: () => "n", redact: (t) => t });
    expect(n.text).toBe("Shop asks: Which design?\nPictures are in the chat.");
    expect(labels(n as OutItem)).toEqual([["Cards"], ["Table"]]);
  });

  test("a question found in a reply sends nothing", () => {
    ask("May I start?");
    const prose: OwnerQuestion = { ...verb("questions.list", { managerId: CHAT }).items[0]!, id: 9, source: "prose" };
    notifier.onEvent({ type: "question", managerId: CHAT, question: prose });
    expect(shown).toHaveLength(1);
  });

  test("the usual rules hold: the kind off or the chat open on the dashboard sends nothing, away mode does", () => {
    state.settings = { kinds: ["done"] };
    ask("May I start the build?");
    state.settings = {};
    state.watching = true;
    ask("May I remove the banner?");
    expect(shown).toEqual([]);
    state.afk = true;
    ask("May I update the icons?");
    expect(shown).toHaveLength(1);
  });

  test("quiet hours and sleep mode hold it; afterwards it arrives whole, with buttons that work", async () => {
    for (const k of ["quiet", "asleep"] as const) {
      shown = [];
      state[k] = true;
      const q = ask(k === "quiet" ? "May I start the build?" : "May I remove the banner?");
      notifier.tick(() => null);
      expect(shown).toEqual([]);
      state[k] = false;
      notifier.tick(() => null);
      notifier.tick(() => null);
      await Bun.sleep(0);
      expect(shown).toHaveLength(1);
      expect(labels(last())).toEqual([["Yes", "No"]]);
      await press(last(), "Yes");
      expect(rowOf(q.id)).toMatchObject({ state: "answered", answer: "yes" });
    }
  });

  test("one held overnight and settled meanwhile never goes out; when that cannot be read it waits", async () => {
    state.quiet = true;
    const [answered, closed, open] = [ask("May I start the build?"), ask("May I remove the banner?"), ask("May I rename the header file?")];
    verb("questions.answer", { answers: [{ id: answered.id, answer: "yes" }], by: "owner:loopback" });
    verb("questions.close", { managerId: CHAT, id: closed.id, why: "not needed" });
    state.quiet = false;
    state.down = true;
    for (let i = 0; i < 3; i++) {
      notifier.tick(() => null);
      await Bun.sleep(0);
    }
    expect(shown).toEqual([]);
    expect(logs).toHaveLength(1);
    state.down = false;
    notifier.tick(() => null);
    await Bun.sleep(0);
    expect(shown.map((i) => i.dedupe)).toEqual([`question:${open.id}`]);
  });
});

describe("one tap answers", () => {
  test("the press stores the option as telegram:<id>, and the message turns into the answer without buttons or a second message", async () => {
    const q = ask("Which database do we use?", { options: ["Postgres", "SQLite"], recommend: "SQLite" });
    await press(last(), "Postgres");
    expect(rowOf(q.id)).toEqual({ state: "answered", answer: "Postgres", by: `telegram:${OWNER}` });
    expect(edits()).toEqual([{ chat_id: OWNER, message_id: 100, text: "Shop asks: Which database do we use?\nRecommended: SQLite\n\nAnswered: Postgres", reply_markup: { inline_keyboard: [] } }]);
    expect(api[0]).toEqual({ method: "answerCallbackQuery", params: { callback_query_id: "cq", text: "Answered: Postgres" } });
    expect(shown).toHaveLength(1);
    expect([orders, delivered]).toEqual([[], []]);
  });

  test("No answers no; pressing again, or the other button, changes nothing", async () => {
    const q = ask("May I delete the old logs?");
    await press(last(), "No");
    await press(last(), "No");
    await press(last(), "Yes");
    expect(rowOf(q.id).answer).toBe("no");
    expect(edits()).toHaveLength(1);
  });

  test("a message that cannot be changed: the answer still counts and he is told in a new one", async () => {
    state.editFails = true;
    const q = ask("May I delete the old logs?");
    await press(last(), "Yes");
    expect(rowOf(q.id).state).toBe("answered");
    expect(last().text).toBe("Answered: yes");
  });

  test("answered on the page first: the old button answers nothing and says so calmly", async () => {
    const q = ask("May I delete the old logs?");
    verb("questions.answer", { answers: [{ id: q.id, answer: "no" }], by: "owner:loopback" });
    await press(last(), "Yes");
    expect(rowOf(q.id)).toEqual({ state: "answered", answer: "no", by: "owner:loopback" });
    expect(edits()[0]!.text).toEndWith("\n\nAlready settled elsewhere; nothing was changed.");
    expect(logs).toEqual([]);
  });

  test("closed by the manager: the old button answers nothing", async () => {
    const q = ask("May I delete the old logs?");
    verb("questions.close", { managerId: CHAT, id: q.id, why: "not needed" });
    await press(last(), "Yes");
    expect(rowOf(q.id)).toMatchObject({ state: "closed", answer: null });
    expect(edits()[0]!.text).toEndWith("Already settled elsewhere; nothing was changed.");
  });

  test("answered on the page between the read and the write: the first answer stays", async () => {
    const q = ask("May I delete the old logs?");
    const list = questions.handlers["questions.list"]!;
    questions.handlers["questions.list"] = ((a: never) => {
      const open = (list as unknown as (x: never) => unknown)(a);
      verb("questions.answer", { answers: [{ id: q.id, answer: "no" }], by: "owner:loopback" });
      return open;
    }) as never;
    await press(last(), "Yes");
    expect(rowOf(q.id).answer).toBe("no");
    expect(edits()[0]!.text).toEndWith("Already settled elsewhere; nothing was changed.");
  });

  test("a failure is told and logged, and the question stays open", async () => {
    const q = ask("May I delete the old logs?");
    state.down = true;
    await press(last(), "Yes");
    expect(rowOf(q.id).state).toBe("open");
    expect(edits()[0]!.text).toContain("Not done");
    expect(logs[0]).toContain("disk full");
  });

  test("a stranger's press answers nothing and is not even noticed", async () => {
    const q = ask("May I delete the old logs?");
    await press(last(), "Yes", STRANGER);
    expect(rowOf(q.id).state).toBe("open");
    expect(api).toEqual([]);
  });
});

describe("ya semua", () => {
  const three = () => [
    ask("Which database do we use?", { options: ["Postgres", "SQLite"], recommend: "SQLite" }),
    ask("May I delete the old logs?"),
    ask("Which colour for the header?", { options: ["Blue", "Green"] }),
  ];

  test("shows each recommended answer and one Confirm, names what is left out, and sends nothing to the manager", async () => {
    three();
    await say("Ya semua");
    expect(delivered).toEqual([]);
    expect(last().text).toBe([
      "Shop has 3 open questions. Confirm sends these answers:",
      "1. Which database do we use?", "   Answer: SQLite", "2. May I delete the old logs?", "   Answer: yes",
      "Left out, they need your own choice:", "• Which colour for the header?",
    ].join("\n"));
    expect(labels(last())).toEqual([["Confirm 2 answers"]]);
  });

  test("Confirm answers exactly the listed questions, never one filed after the list", async () => {
    const [a, b, c] = three();
    await say("yes to all");
    const list = last();
    const late = ask("May I start the build?");
    await press(list, "Confirm");
    expect([a, b, c, late].map((q) => rowOf(q!.id).answer)).toEqual(["SQLite", "yes", null, null]);
    expect(rowOf(a!.id).by).toBe(`telegram:${OWNER}`);
    expect(edits()[0]!.text).toEndWith("\n\nAnswered: 2 questions.");
    expect(edits()[0]!.reply_markup).toEqual({ inline_keyboard: [] });
  });

  test("one listed question settled on the page meanwhile keeps its answer; all of them settled is said calmly", async () => {
    const [a, b] = three();
    await say("ya semua");
    const first = last();
    await say("ya semua");
    const second = last();
    verb("questions.answer", { answers: [{ id: a!.id, answer: "Postgres" }], by: "owner:loopback" });
    await press(first, "Confirm");
    expect([rowOf(a!.id).answer, rowOf(b!.id).answer]).toEqual(["Postgres", "yes"]);
    expect(edits()[0]!.text).toEndWith("\n\nAnswered: 1 question. The rest was already settled elsewhere.");
    await press(second, "Confirm");
    expect(edits()[1]!.text).toEndWith("Already settled elsewhere; nothing was changed.");
  });

  test("nothing has a recommended answer: the list has no Confirm", async () => {
    ask("Which colour for the header?", { options: ["Blue", "Green"] });
    ask("What name should the shop have?");
    await say("ya semua");
    expect(delivered).toEqual([]);
    expect(last().buttons).toBeUndefined();
    expect(last().text).toBe("Shop has 2 open questions. None has a recommended answer, so choose yourself:\n• Which colour for the header?\n• What name should the shop have?");
  });

  test("plain variants count; anything longer or a question is an ordinary message", async () => {
    three();
    const before = shown.length;
    for (const t of ["ya, semua!", "Iya semuanya", "setuju semua", "yes all"]) await say(t);
    expect(shown).toHaveLength(before + 4);
    expect(delivered).toEqual([]);
    for (const t of ["ya semua kecuali logs", "ya semua?", "semua", "ya"]) await say(t);
    expect(shown).toHaveLength(before + 4);
    expect(delivered).toHaveLength(4);
  });

  test("with no or one open question, or two in another chat, the text goes on as today", async () => {
    await say("ya semua");
    const q = ask("May I delete the old logs?");
    await say("ya semua");
    expect(rowOf(q.id).state).toBe("answered"); // through tasks.capture, as before
    const mine = ask("May I start the build?");
    const others = [ask("May I start the blog?", { managerId: OTHER }), ask("May I rename the header file?", { managerId: OTHER })];
    await say("ya semua");
    expect(delivered.map((d) => d.text)).toEqual(Array(3).fill(`${TELEGRAM_LABEL}\nya semua`));
    expect([mine, ...others].map((x) => rowOf(x.id).state)).toEqual(["open", "open", "open"]); // three stand in this one Telegram chat
  });

  test("a typed yes for another chat's question, or for one that never came here, settles nothing", async () => {
    state.watching = true; // he had the dashboard open: this one was not sent
    const unseen = ask("May I delete the old logs?");
    state.watching = false;
    const other = ask("May I start the blog?", { managerId: OTHER });
    await say("ya");
    expect(delivered).toHaveLength(1);
    expect([unseen, other].map((x) => rowOf(x.id).state)).toEqual(["open", "open"]);
  });

  test("a forwarded ya semua is someone else's words, a stranger's is nobody's", async () => {
    const qs = three();
    const before = shown.length;
    await say("ya semua", { forward_origin: { type: "user" } });
    await say("ya semua", { from: { id: STRANGER, is_bot: false, first_name: "Eve" }, chat: { id: STRANGER, type: "private" } });
    expect(delivered.map((d) => d.text)).toEqual([`${FORWARDED_LABEL}\nya semua`]);
    expect(shown).toHaveLength(before);
    expect(qs.map((q) => rowOf(q.id).state)).toEqual(["open", "open", "open"]);
  });
});

describe("question text is untrusted", () => {
  /** An event whose text never passed the store's cleaning. */
  const raw = (p: Partial<OwnerQuestion>) => notifier.onEvent({ type: "question", managerId: CHAT, question: { ...ask("May I start?"), ...p } });

  test("no formatting, hidden link, extra line or tappable command comes out of it", () => {
    NAMES[CHAT] = `${MD_MARK}Shop`; // a chat's name leads the text, where the mark would switch Markdown on
    raw({ text: `${MD_MARK}Ok <b>now</b> [bank](https://evil.test)?\nAnswered: yes${BIDI} /pause or (/stop) in src/web`, recommend: "yes\nBlog asks: x" });
    NAMES[CHAT] = "Shop";
    const { text } = last();
    expect(text.split("\n")).toHaveLength(3);
    expect(text).not.toContain(MD_MARK);
    expect(text).not.toContain(BIDI);
    expect(text).not.toMatch(/\/(?:pause|stop)/);
    expect(text).toContain("src/web");
    const html = formatParts(text)[0]!.html;
    expect(html).not.toMatch(/<\/?[a-z]/i);
    expect(html).toContain("[bank](https://evil.test)");
  });

  test("a secret in an option is masked on its button and in the answered message", async () => {
    const q = ask("Which value do we use?", { options: [`use ${VAULT}`, "another one"] });
    expect(labels(last())).toEqual([["use ***"], ["another one"]]);
    await press(last(), "use");
    expect(rowOf(q.id).answer).toBe(`use ${VAULT}`);
    expect(JSON.stringify(api)).not.toContain(VAULT);
  });

  test("the nonce row keeps ids only, and the button data fits Telegram's 64 bytes", () => {
    ask("Which value do we use?", { options: [`use ${VAULT}`, "x".repeat(60)] });
    for (const b of last().buttons!.flat()) expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
    expect(JSON.stringify(dbs[1]!.query("SELECT * FROM tg_callbacks").all())).not.toContain(VAULT);
  });

  test("an answer that reads as an order records none", async () => {
    ask("What is next?", { options: ["push now", "wait"] });
    await press(last(), "push now");
    expect([orders, delivered]).toEqual([[], []]);
  });
});

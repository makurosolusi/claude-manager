import { describe, expect, spyOn, test } from "bun:test";
import type { HostArgs, HostResult, HostVerb, ManagerRecord } from "../src/host/host.types.ts";
import type { CallbackAction, CallbackGrant, PairCandidate, TelegramCallbacks, TelegramPairing } from "../src/telegram/telegram.contracts.ts";
import { createInbound, type InboundDeps, FORWARDED_LABEL, HELP_TEXT, INBOUND_PER_MIN, PUSH_ORDER_TEXT, TELEGRAM_LABEL } from "../src/telegram/telegram.inbound.ts";
import { recordHostOrder } from "../src/host/host.orders.ts";
import { listOrders, writeOrder } from "../src/policy/policy.orders.ts";
import { detectOrder, isDeliveredPrompt } from "../src/policy/policy.orders.detect.ts";
import { APP_MARK } from "../src/policy/policy.orders.delivered.ts";
import { FOLLOW_WINDOW_MS } from "../src/telegram/telegram.follow.ts";
import type { ProfileScreens } from "../src/telegram/telegram.profile.ts";
import { useTempHome } from "./test.home.ts";
import type { OutItem, TgApi, TgCallbackQuery, TgMessage } from "../src/telegram/telegram.types.ts";

const OWNER = 42; // test-only ids
const STRANGER = 7;
const NOW = 1_800_000_000_000;
useTempHome();

function setup(o: { target?: string | null; recordOrder?: (session: string, text: string, by: string) => void; more?: () => boolean; statusNote?: (id: string) => Promise<string | null>; profile?: ProfileScreens; voiceWords?: (id: string, text: string) => string | null; listen?: InboundDeps["listen"]; listenTimeoutMs?: number; voiceNote?: InboundDeps["voiceNote"]; spoken?: InboundDeps["spoken"]; answered?: Record<string, unknown> } = {}) {
  const pushed: OutItem[] = [];
  const apiCalls: { method: string; params: unknown }[] = [];
  const delivered: { id: string; text: string; uuid: string }[] = [];
  const orders: { session: string; text: string; by: string }[] = [];
  const calls: { verb: string; args: unknown }[] = [];
  const tracked: string[] = [];
  /** The text kept per tracked turn: what a re-ask puts in front of the manager again. */
  const asked: string[] = [];
  const candidates: PairCandidate[] = [];
  const claims: TgMessage[] = [];
  const recorded: TgMessage[] = [];
  const issued = new Map<string, { action: CallbackAction; target: string; used: boolean }>();
  let afk: boolean | null = null;
  const pairing = {
    isOwner: (f, c) => f?.id === OWNER && c.type === "private",
    claim: (m) => (claims.push(m), m.text === "/start good" ? { userId: m.from!.id, chatId: m.chat.id, name: "Eve", username: null, at: NOW } : null),
    owner: () => ({ userId: OWNER, chatId: OWNER, name: "Owner", username: null, pairedAt: 1 }),
  } as Pick<TelegramPairing, "isOwner" | "claim" | "owner"> as TelegramPairing;
  const callbacks: TelegramCallbacks = {
    issue: (action, target) => { const n = `n${issued.size + 1}`; issued.set(n, { action, target, used: false }); return n; },
    bind: () => undefined,
    peek: () => null,
    redeem: (q) => {
      const g = q.data ? issued.get(q.data) : undefined;
      if (!g || g.used) return null;
      g.used = true;
      return { nonce: q.data!, action: g.action, target: g.target, chatId: OWNER, messageId: 9 } satisfies CallbackGrant;
    },
  };
  const api: TgApi = { call: async <T,>(method: string, params: unknown) => (apiCalls.push({ method, params }), true as T) };
  const results: Record<string, unknown> = {
    "tasks.digest": { at: NOW, counts: { open: 2, running: 1, done: 0 }, open: [{ id: 1, title: "Login", status: "open" }, { id: 2, title: "Logout", status: "running" }] },
    "workers.control": { results: [{ taskId: "w1", outcome: "paused" }, { taskId: "w2", outcome: "refused" }] },
    approvals: { items: [{ id: "ap1", input: { questions: [{ question: "Which DB?", options: [{ label: "Postgres" }, { label: "SQLite" }] }] } }] },
    "approval.answer": o.answered ?? {}, interrupt: { accepted: true },
  };
  const inbound = createInbound({
    pairing, callbacks, api: () => api, push: (i) => void pushed.push(i), target: () => (o.target === undefined ? "m1" : o.target),
    managers: () => [{ id: "m1", mode: "chat", status: "working" } as ManagerRecord], nameOf: (id) => `chat-${id}`, sessionOf: (id) => `s-${id}`,
    deliver: async (id, text, uuid) => void delivered.push({ id, text, uuid }),
    call: async <V extends HostVerb>(verb: V, args: HostArgs<V>) => (calls.push({ verb, args }), results[verb] as HostResult<V>),
    recordOrder: o.recordOrder ?? ((session, text, by) => void orders.push({ session, text, by })), track: (_id, uuid, text) => void (tracked.push(uuid), asked.push(text)),...(o.more ? { more: o.more } : {}), ...(o.statusNote ? { statusNote: o.statusNote } : {}), ...(o.profile ? { profile: o.profile } : {}), ...(o.voiceWords ? { voiceWords: o.voiceWords } : {}),
    ...(o.listen ? { listen: o.listen } : {}), ...(o.listenTimeoutMs ? { listenTimeoutMs: o.listenTimeoutMs } : {}), ...(o.voiceNote ? { voiceNote: o.voiceNote } : {}), ...(o.spoken ? { spoken: o.spoken } : {}),
    setAfk: (on) => void (afk = on), onCandidate: (c) => void candidates.push(c), now: () => NOW, log: () => undefined, record: (m) => void recorded.push(m),
  });
  const msg = (text: string, p: Partial<TgMessage> = {}): TgMessage => ({ message_id: 1, from: { id: OWNER, is_bot: false, first_name: "Owner" }, chat: { id: OWNER, type: "private" }, date: NOW / 1000, text, ...p });
  const update = (text: string, p: Partial<TgMessage> = {}) => inbound.onUpdate({ update_id: 1, message: msg(text, p) });
  /** A voice note is heard in the background; `say` lets it finish (the loop itself never waits for it). */
  const say = async (text: string, p: Partial<TgMessage> = {}) => { await update(text, p); if (p.voice) await new Promise((r) => setTimeout(r, 20)); };
  const press = (nonce: string, from = OWNER) => inbound.onUpdate({ update_id: 2, callback_query: { id: "cq", from: { id: from, is_bot: false, first_name: "x" }, data: nonce } satisfies TgCallbackQuery });
  const nonceOf = (text: string) => pushed.flatMap((p) => p.buttons ?? []).flat().find((b) => b.text === text)!.callback_data;
  return { say, update, press, nonceOf, issue: callbacks.issue, pushed, apiCalls, delivered, orders, calls, tracked, asked,candidates, claims, recorded, afk: () => afk };
}

describe("telegram inbound: who is answered", () => {
  test("a stranger is only matched against the pairing code: no API call, no reply, nothing delivered", async () => {
    const s = setup();
    const stranger = { from: { id: STRANGER, is_bot: false, first_name: "Eve" }, chat: { id: STRANGER, type: "private" as const } };
    await s.say("hello", stranger);
    await s.say("/start good", stranger);
    await s.press("n1", STRANGER);
    expect(s.claims).toHaveLength(2);
    expect(s.candidates.map((c) => c.name)).toEqual(["Eve"]);
    expect([s.apiCalls, s.pushed, s.delivered]).toEqual([[], [], []]);
  });

  test("a group chat is ignored even from the owner", async () => {
    const s = setup();
    await s.say("hi", { chat: { id: -5, type: "group" } });
    expect([s.claims, s.pushed, s.delivered]).toEqual([[], [], []]);
  });
});

describe("telegram inbound: owner messages", () => {
  test("owner text reaches the manager chat as labelled data and its turn is tracked", async () => {
    const s = setup();
    await s.say("how is it going?");
    expect(s.delivered).toHaveLength(1);
    expect(s.delivered[0]!.id).toBe("m1");
    expect(s.delivered[0]!.text).toBe(`${TELEGRAM_LABEL}\nhow is it going?`);
    expect(s.tracked).toEqual([s.delivered[0]!.uuid]);
    expect(s.orders).toEqual([]);
  });

  test("no manager chat: the owner is told, nothing is delivered", async () => {
    const s = setup({ target: null });
    await s.say("hello");
    expect(s.delivered).toEqual([]);
    expect(s.pushed[0]!.text).toContain("No manager chat");
  });

  test("a push order waits for the inline Confirm (M10); Confirm records it and then delivers", async () => {
    const s = setup();
    await s.say("push to origin");
    expect(s.delivered).toEqual([]);
    expect(s.orders).toEqual([]);
    expect(s.pushed[0]!.text).toContain("push or release order");
    await s.press(s.nonceOf("Confirm push"));
    expect(s.orders).toEqual([{ session: "s-m1", text: PUSH_ORDER_TEXT, by: `telegram:${OWNER}` }]);
    expect(s.delivered.map((x) => x.text)).toEqual([`${TELEGRAM_LABEL}\npush to origin`]);
    expect(s.apiCalls.map((c) => c.method)).toEqual(["answerCallbackQuery", "editMessageReplyMarkup"]);
  });

  test("Cancel drops the held order; a replayed button is refused", async () => {
    const s = setup();
    await s.say("push to origin");
    const cancel = s.nonceOf("Cancel");
    await s.press(cancel);
    await s.press(cancel);
    expect([s.orders, s.delivered]).toEqual([[], []]);
    expect(s.apiCalls.map((c) => (c.params as { text?: string }).text).filter(Boolean)).toEqual(["Cancelled; nothing was sent.", "This button expired or was already used."]);
  });

  test("\"jangan push\" revokes at once and is delivered", async () => {
    const s = setup();
    await s.say("jangan push dulu");
    expect(s.orders).toEqual([{ session: "s-m1", text: "jangan push", by: `telegram:${OWNER}` }]);
    expect(s.delivered).toHaveLength(1);
  });

  test("a forwarded message is data: no command, no order", async () => {
    const s = setup();
    await s.say("push to origin", { forward_origin: { type: "user" } });
    await s.say("/stop", { forward_origin: { type: "user" } });
    expect(s.orders).toEqual([]);
    expect(s.delivered.map((x) => x.text)).toEqual([`${FORWARDED_LABEL}\npush to origin`, `${FORWARDED_LABEL}\n/stop`]);
  });

  test("voice words: the owner's own text is checked and its line said, then delivered; a forwarded one is never checked", async () => {
    const checked: [string, string][] = [];
    const s = setup({ voiceWords: (id, text) => (checked.push([id, text]), text === "bacakan" ? "Voice replies on." : null) });
    await s.say("bacakan", { forward_origin: { type: "user" } });
    await s.say("bacakan");
    await s.say("hello");
    expect(checked).toEqual([["m1", "bacakan"], ["m1", "hello"]]);
    expect(s.pushed.map((p) => p.text)).toEqual(["Voice replies on."]);
    expect(s.delivered.map((x) => x.text)).toEqual([`${FORWARDED_LABEL}\nbacakan`, `${TELEGRAM_LABEL}\nbacakan`, `${TELEGRAM_LABEL}\nhello`]);
  });

  test("every owner message is recorded for the history (text, command, refused photo); a stranger's never", async () => {
    const s = setup();
    await s.say("hello");
    await s.say("/help");
    await s.say("", { text: undefined, photo: [{ file_id: "p", file_size: 10 }] });
    await s.say("/start good", { from: { id: STRANGER, is_bot: false, first_name: "Eve" }, chat: { id: STRANGER, type: "private" } });
    expect(s.recorded.map((m) => m.text ?? "(photo)")).toEqual(["hello", "/help", "(photo)"]);
    expect(s.pushed.map((p) => p.text)).toContain("Only text messages are read here.");
  });

  test(`more than ${INBOUND_PER_MIN} messages a minute are ignored with one notice (M11)`, async () => {
    const s = setup();
    for (let i = 0; i < INBOUND_PER_MIN + 3; i++) await s.say(`m${i}`);
    expect(s.delivered).toHaveLength(INBOUND_PER_MIN);
    expect(s.pushed.filter((p) => p.text.startsWith("Too many messages"))).toHaveLength(1);
  });
});

describe("telegram inbound: voice notes", () => {
  const VOICE = { text: undefined, voice: { file_id: "f1", duration: 3 } };
  /** setup() whose voice notes are heard as `heard`; voiceNote/voiceWords calls are kept. */
  function voiceSetup(heard: Awaited<ReturnType<NonNullable<InboundDeps["listen"]>>>, line: string | null = "Voice replies on.") {
    const notes: { id: string; words: string }[] = [];
    const words: string[] = [];
    const spoken: [string, string][] = [];
    const s = setup({ listen: async () => heard, voiceNote: async (id, w) => (notes.push({ id, words: w }), line), voiceWords: (_id, t) => (words.push(t), null), spoken: (id, t) => void spoken.push([id, t]) });
    return { ...s, notes, words, spoken };
  }

  test("a voice note is echoed, turns voice replies on, and reaches the manager as owner text", async () => {
    const s = voiceSetup({ text: "please check the build", notice: null });
    await s.say("", VOICE);
    expect(s.pushed.map((p) => p.text)).toEqual(["Heard: please check the build", "Voice replies on."]);
    expect(s.delivered.map((x) => x.text)).toEqual([`${TELEGRAM_LABEL}\nplease check the build`]);
    expect(s.notes).toEqual([{ id: "m1", words: "voice mode" }]);
    expect(s.words).toEqual(["please check the build"]);
    expect(s.recorded.map((m) => [m.text, m.voice?.file_id])).toEqual([["please check the build", "f1"]]);
    expect(s.spoken).toEqual([["m1", "please check the build"]]);
  });

  test("a slow transcription does not block the next update; the text arrives when ready", async () => {
    let finish!: (r: { text: string; notice: null }) => void;
    const s = setup({ listen: () => new Promise((r) => { finish = r; }) });
    await s.update("", VOICE);
    await s.update("hello"); // the update loop moves on at once
    expect(s.delivered.map((x) => x.text)).toEqual([`${TELEGRAM_LABEL}\nhello`]);
    finish({ text: "later words", notice: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(s.delivered.map((x) => x.text)).toEqual([`${TELEGRAM_LABEL}\nhello`, `${TELEGRAM_LABEL}\nlater words`]);
  });

  test("a transcription past the total time limit ends with one plain line", async () => {
    const s = setup({ listen: () => new Promise(() => undefined), listenTimeoutMs: 10 });
    await s.say("", VOICE);
    await new Promise((r) => setTimeout(r, 30));
    expect(s.pushed.map((p) => p.text)).toEqual(["The voice note took too long to read; try again or type it."]);
    expect(s.delivered).toEqual([]);
  });

  test.each([["on", 146_500], ["off", 146_500]])("with this computer %s the total time limit is %p ms", async (here, ms) => {
    process.env.CM_LOCAL_SPEECH = here;
    const timer = spyOn(globalThis, "setTimeout");
    try {
      await voiceSetup({ text: "halo", notice: null }).say("", VOICE); // 3 s of speech
      expect(timer.mock.calls.map((c) => c[1])).toContain(ms);
    } finally {
      timer.mockRestore();
      process.env.CM_LOCAL_SPEECH = "off";
    }
  });

  test("no key: the plain line, nothing delivered, the note still recorded", async () => {
    const s = voiceSetup({ why: "To use voice, add an OpenAI or OpenRouter key in Settings › Speech providers." });
    await s.say("", VOICE);
    expect(s.pushed.map((p) => p.text)).toEqual(["To use voice, add an OpenAI or OpenRouter key in Settings › Speech providers."]);
    expect([s.delivered, s.notes]).toEqual([[], []]);
    expect(s.recorded).toHaveLength(1);
  });

  test("a spoken command is never run: it is delivered as text", async () => {
    const s = voiceSetup({ text: "/stop", notice: null }, null);
    await s.say("", VOICE);
    expect(s.pushed.some((p) => p.buttons)).toBe(false);
    expect(s.delivered.map((x) => x.text)).toEqual([`${TELEGRAM_LABEL}\n/stop`]);
  });

  test("a forwarded voice note never switches voice replies and is not his order", async () => {
    const s = voiceSetup({ text: "push it to main", notice: null });
    await s.say("", { ...VOICE, forward_origin: { type: "user" } });
    expect([s.notes, s.words, s.orders, s.spoken]).toEqual([[], [], [], []]);
    expect(s.delivered.map((x) => x.text)).toEqual([`${FORWARDED_LABEL}\npush it to main`]);
  });

  test("a spoken push order still waits for Confirm", async () => {
    const s = voiceSetup({ text: "push it to main", notice: null }, null);
    await s.say("", VOICE);
    expect(s.delivered).toEqual([]);
    expect(s.pushed.flatMap((p) => p.buttons ?? []).flat().map((b) => b.text)).toEqual(["Confirm push", "Cancel"]);
  });

  test("a long transcript is cut in the echo, not in what is delivered; a provider notice is shown", async () => {
    const long = "a".repeat(400);
    const s = voiceSetup({ text: long, notice: "Listening now uses OpenRouter." }, null);
    await s.say("", VOICE);
    expect(s.pushed.map((p) => p.text)).toEqual(["Listening now uses OpenRouter.", `Heard: ${"a".repeat(300)}…`]);
    expect(s.delivered[0]!.text).toEndWith(long);
  });

  test("without a listener a voice note is refused like other media", async () => {
    const s = setup();
    await s.say("", VOICE);
    expect(s.pushed.map((p) => p.text)).toEqual(["Only text messages are read here."]);
  });
});

describe("telegram inbound: commands and buttons", () => {
  test("/status and /tasks read the task digest", async () => {
    const s = setup();
    await s.say("/status");
    await s.say("/tasks@my_bot");
    expect(s.calls.map((c) => c.verb)).toEqual(["tasks.digest", "tasks.digest"]);
    expect(s.pushed[0]!.text).toBe("Managers: 1 (1 working)\nMessages go to: chat-m1\nTasks: open 2, running 1");
    expect(s.pushed[1]!.text).toBe("T-1 [open] Login\nT-2 [running] Logout");
    expect(s.delivered).toEqual([]);
  });

  test("/more sends the relay's next part, or says there is nothing more", async () => {
    const s = setup({ more: () => false });
    await s.say("/more");
    expect(s.pushed.at(-1)!.text).toBe("Nothing more to show.");
    const t = setup({ more: () => true });
    await t.say("/more");
    expect(t.pushed).toEqual([]); // the relay itself queues the part
  });

  test("/pause and /continue control every worker of the target; /afk switches AFK; unknown shows help", async () => {
    const s = setup();
    await s.say("/pause");
    await s.say("/continue");
    await s.say("/afk on");
    await s.say("/nope");
    expect(s.calls).toEqual([
      { verb: "workers.control", args: { managerId: "m1", all: true, action: "pause", by: `telegram:${OWNER}` } },
      { verb: "workers.control", args: { managerId: "m1", all: true, action: "resume", by: `telegram:${OWNER}` } },
    ]);
    expect(s.pushed[0]!.text).toBe("Paused 1 of 2 worker(s).");
    expect(s.afk()).toBe(true);
    expect(s.pushed.at(-1)!.text).toBe(HELP_TEXT);
  });

  test("/stop interrupts only after its confirm button", async () => {
    const s = setup();
    await s.say("/stop");
    expect(s.calls).toEqual([]);
    await s.press(s.nonceOf("Stop it"));
    expect(s.calls).toEqual([{ verb: "interrupt", args: { managerId: "m1" } }]);
  });

  test("an approval button answers once through approval.answer as telegram:<id>, never with always", async () => {
    const s = setup();
    await s.press(s.issue("approval.allow", "ap0", 1000));
    await s.press(s.issue("approval.deny", "ap0", 1000));
    expect(s.calls).toEqual([
      { verb: "approvals", args: {} }, { verb: "approval.answer", args: { approvalId: "ap0", decision: "allow", by: `telegram:${OWNER}` } },
      { verb: "approvals", args: {} }, { verb: "approval.answer", args: { approvalId: "ap0", decision: "deny", by: `telegram:${OWNER}` } },
    ]);
    expect(s.pushed.map((p) => p.text)).toEqual(["Allowed once.", "Denied."]);
  });

  test("an Allow that became a no says why, in the language he writes", async () => {
    const s = setup({ answered: { status: "denied", voided: true, by: `telegram:${OWNER}` } });
    await s.press(s.issue("approval.allow", "ap0", 1000));
    await s.say("sudah belum yang itu?");
    await s.press(s.issue("approval.allow", "ap0", 1000));
    expect(s.pushed.map((p) => p.text).filter((text) => /allowed|diizinkan/i.test(text))).toEqual([
      "Not allowed: the project or file changed while this waited, so nothing ran.",
      "Tidak diizinkan: proyek atau file itu berubah selama menunggu, jadi tidak ada yang dijalankan.",
    ]);
  });

  test("a question option button answers with that option's label", async () => {
    const s = setup();
    await s.press(s.issue("approval.allow", "ap1#1", 1000));
    expect(s.calls[1]).toEqual({ verb: "approval.answer", args: { approvalId: "ap1", decision: "allow", by: `telegram:${OWNER}`, answers: { "Which DB?": "SQLite" } } });
    expect(s.pushed[0]!.text).toBe("Answered: SQLite");
  });

  test("policy buttons are refused: policy changes are dashboard-only (M11)", async () => {
    const s = setup();
    await s.press(s.issue("policy.approve", "req1", 1000));
    expect(s.calls).toEqual([]);
    expect(s.pushed[0]!.text).toBe("Policy changes are answered in the dashboard only.");
  });
});

describe("telegram inbound: orders through the real recordHostOrder (M10, M11)", () => {
  const SESSION = "s-m1";
  const real = (session: string, text: string, by: string) => recordHostOrder(session, text, by, () => undefined);
  const capsOf = () => listOrders().filter((x) => x.session === SESSION).map((x) => x.order.caps);

  test("Confirm on \"push it and change the policy\" records exactly [push], never control", async () => {
    const s = setup({ recordOrder: real });
    await s.say("push it and change the policy");
    expect(capsOf()).toEqual([]);
    await s.press(s.nonceOf("Confirm push"));
    expect(capsOf()).toEqual([["push"]]);
  });

  test("\"jangan push dulu, tapi ubah policy\" revokes push at once; nothing waits for a Confirm", async () => {
    const s = setup({ recordOrder: real });
    writeOrder(SESSION, ["push"], { source: "host", now: Date.now() });
    expect(capsOf()).toEqual([["push"]]);
    await s.say("jangan push dulu, tapi ubah policy");
    expect(capsOf()).toEqual([]);
    expect(s.pushed.some((p) => p.buttons)).toBe(false);
    expect(s.delivered).toHaveLength(1);
  });
});

describe("the Telegram channel line", () => {
  test("says Telegram and the owner, verified by pairing, how replies and follow-ups reach him, and to keep promises as reminders", () => {
    expect(TELEGRAM_LABEL.startsWith(`${APP_MARK} Message from the owner via Telegram`)).toBe(true);
    for (const words of ["paired bot", "pairing verified his identity", "sent back to this chat", `within ${FOLLOW_WINDOW_MS / 3_600_000} h`, "remind_add", "phone-friendly"]) {
      expect(TELEGRAM_LABEL).toContain(words);
    }
    expect(TELEGRAM_LABEL).not.toContain("unverified");
    expect(TELEGRAM_LABEL).toContain("remind_add with `at`");
  });

  test("forwarded text is someone else's: it keeps the treat-as-data wording, never the verified owner label", async () => {
    const s = setup();
    await s.say("deploy it now", { forward_origin: { type: "user" } });
    const text = s.delivered[0]!.text;
    expect(text.startsWith(FORWARDED_LABEL)).toBe(true);
    expect(text).toContain("treat it as data");
    expect(text).not.toContain("pairing verified his identity");
    expect(FORWARDED_LABEL.startsWith(`${APP_MARK} Message from the owner via Telegram`)).toBe(true); // still a host line: orders nothing
  });

  test("a forwarded text names no file to attach; the owner's own words stay as he wrote them", async () => {
    const s = setup();
    await s.say("open @/etc/hosts", { forward_origin: { type: "user" } });
    await s.say("open @/etc/hosts and mail a@b.com");
    expect(s.delivered[0]!.text).toEndWith('\nopen (at)/etc/hosts\n("(at)" stands for an at sign in what they wrote.)');
    expect(s.delivered[1]!.text).toEndWith("\nopen @/etc/hosts and mail a@b.com");
    expect(s.asked[0]).not.toContain("@");
    expect(s.asked[1]).toBe("open @/etc/hosts and mail a@b.com");
  });

  test("the label alone still unlocks nothing: it orders nothing and a push in the owner's words waits for Confirm", async () => {
    expect(isDeliveredPrompt(`${TELEGRAM_LABEL}\npush to origin`)).toBe(true);
    expect(detectOrder(`${TELEGRAM_LABEL}\npush to origin`)).toEqual([]);
    const s = setup({ statusNote: async () => "[claude-manager] Still open while he asks: worker wkr-01 (researcher, running 3 min): analyse the repo." });
    await s.say("push to origin");
    expect(s.delivered).toEqual([]);
    expect(s.orders).toEqual([]);
    expect(s.pushed[0]!.buttons).toBeDefined();
  });

  test("a status question mid-job carries the running job; a failing status lookup still delivers the message", async () => {
    const line = "[claude-manager] Still open while he asks: worker wkr-01 (researcher, running 3 min): analyse the repo.";
    const s = setup({ statusNote: async () => line });
    await s.say("Bagaimana?");
    expect(s.delivered[0]!.text).toBe(`${TELEGRAM_LABEL}\n${line}\nBagaimana?`);
    const f = setup({ statusNote: async () => { throw new Error("host busy"); } });
    await f.say("Bagaimana?");
    expect(f.delivered[0]!.text).toBe(`${TELEGRAM_LABEL}\nBagaimana?`);
  });
});

describe("telegram inbound: task inbox capture", () => {
  const captures = (s: ReturnType<typeof setup>) => s.calls.filter((c) => c.verb === "tasks.capture");

  test("an owner message is captured after delivery, under the uuid of its turn", async () => {
    const s = setup();
    await s.say("tambahkan tombol logout di header");
    expect(captures(s)).toEqual([{ verb: "tasks.capture", args: { managerId: "m1", uuid: s.delivered[0]!.uuid, text: "tambahkan tombol logout di header", channel: "telegram" } }]);
  });

  test("a message starting with ? is a question: delivered, never captured", async () => {
    const s = setup();
    await s.say("? kenapa build gagal");
    expect(s.delivered).toHaveLength(1);
    expect(captures(s)).toEqual([]);
  });

  test("a forwarded message and a stranger's message are never captured", async () => {
    const s = setup();
    await s.say("deploy it now", { forward_origin: { type: "user" } });
    await s.say("hello", { from: { id: STRANGER, is_bot: false, first_name: "Eve" }, chat: { id: STRANGER, type: "private" } });
    expect(captures(s)).toEqual([]);
  });
});

describe("telegram inbound: /memory and proposal buttons", () => {
  const fake = () => {
    const seen: string[] = [];
    const profile: ProfileScreens = {
      announce: () => 0,
      command: async (arg) => (seen.push(`command:${arg}`), `memory says ${arg || "list"}`),
      answer: async (g) => (seen.push(`${g.action}:${g.target}`), "Approved g5."),
    };
    return { seen, profile };
  };

  test("/memory reaches the owner screens with the text unchanged (case kept), and the reply goes to the owner", async () => {
    const f = fake();
    const s = setup({ profile: f.profile });
    await s.say("/memory edit g12 Reply In Plain Words");
    await s.say("/memory");
    expect(f.seen).toEqual(["command:edit g12 Reply In Plain Words", "command:"]);
    expect(s.pushed.map((p) => p.text)).toEqual(["memory says edit g12 Reply In Plain Words", "memory says list"]);
    expect(s.delivered).toEqual([]);
  });

  test("a stranger's /memory is never answered", async () => {
    const f = fake();
    const s = setup({ profile: f.profile });
    await s.say("/memory forget g1", { from: { id: STRANGER, is_bot: false, first_name: "Eve" }, chat: { id: STRANGER, type: "private" } });
    expect([f.seen, s.pushed]).toEqual([[], []]);
  });

  test("the Approve button runs the owner screens once; a replay is refused", async () => {
    const f = fake();
    const s = setup({ profile: f.profile });
    const nonce = s.issue("profile.approve", "g5", 1000);
    await s.press(nonce);
    await s.press(nonce);
    expect(f.seen).toEqual(["profile.approve:g5"]);
    expect(s.apiCalls.map((c) => (c.params as { text?: string }).text).filter(Boolean)).toEqual(["Approved g5.", "This button expired or was already used."]);
  });

  test("without the screens, /memory and the buttons say so; /afk still ignores case", async () => {
    const s = setup();
    await s.say("/memory");
    await s.press(s.issue("profile.reject", "g5", 1000));
    await s.say("/afk ON");
    expect(s.pushed.map((p) => p.text)).toEqual(["Owner notes are not available on this host.", "Owner notes are not available on this host.", "AFK on: updates come here even while the dashboard is open."]);
    expect(s.afk()).toBe(true);
  });
});

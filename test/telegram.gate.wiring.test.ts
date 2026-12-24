import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTelegram } from "../src/commands/telegram.command.ts";
import type { Caller } from "../src/control/control.caller.ts";
import type { Approval } from "../src/host/approvals.ts";
import { listNews } from "../src/host/central.news.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { machineName } from "../src/host/manager.label.ts";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import { setCentral } from "../src/nodes/nodes.news.ts";
import { readSince } from "../src/nodes/nodes.outbox.ts";
import { joinRole, leaveRole } from "../src/nodes/nodes.role.ts";
import { openTasksDb, tasksDir } from "../src/tasks/tasks.db.ts";
import { BUNDLE_GAP_MS, BUNDLE_LINES, BUNDLE_WAIT_MS } from "../src/telegram/telegram.bundle.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PhotoDeps, QueuedItem } from "../src/telegram/telegram.contracts.ts";
import { createFollow } from "../src/telegram/telegram.follow.ts";
import { wireNews, type NewsWiringDeps } from "../src/telegram/telegram.gate.wiring.ts";
import { ownerAlert } from "../src/telegram/telegram.milestone.ts";
import { createNotifier, type NotifyDeps } from "../src/telegram/telegram.notify.ts";
import { createPhotos } from "../src/telegram/telegram.photo.ts";
import { TO_CENTRAL } from "../src/telegram/telegram.send.answer.ts";
import { createTextSend } from "../src/telegram/telegram.send.ts";
import { APP_SENDER, type OutItem, type TelegramSettings } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

// #508 The roads to the owner through the gate and the bundle as the host wires them: tasks.db in a temp home, the
// outbox a list.

useTempHome();
const T0 = 1_800_000_000_000; // test-only clock
const PM = { id: "pm", projectKey: "k-app", cwd: "/w/my-app" } as ManagerRecord;
const CENTRAL = { id: "c", projectKey: "k-central", cwd: "/w/central", central: true } as ManagerRecord;

let now: number, managers: ManagerRecord[], quiet: boolean, sent: OutItem[], logs: string[], dir: string;
let follow: ReturnType<typeof createFollow>;

beforeEach(() => {
  now = T0;
  managers = [CENTRAL, PM];
  quiet = false;
  sent = [];
  logs = [];
  dir = realpathSync(mkdtempSync(join(tmpdir(), "cm-wiring-")));
  follow = createFollow({ now: () => now, redact: (s) => s, chatRef: () => "ref", log: (l) => logs.push(l), path: join(dir, "follow.json") });
});
let open: { close(): void }[] = [];
afterEach(() => {
  open.forEach((w) => w.close());
  open = [];
  rmSync(dir, { recursive: true, force: true });
});

function wire(over: Partial<NewsWiringDeps> = {}) {
  const news = wireNews({
    push: (i) => (sent.push(i), true), sent: () => false, managers: () => managers, follow, redact: (s) => s, linked: () => true,
    quiet: () => quiet, nameOf: (id) => `chat-${id}`, lang: () => "en", now: () => now, log: (l) => void logs.push(l), ...over,
  });
  open.push(news);
  return news;
}

function rows() {
  const db = openTasksDb();
  try {
    return listNews(db, now, "all").map((r) => ({ state: r.state, reason: r.reason, text: r.text, kind: r.kind }));
  } finally {
    db.close();
  }
}

/** `telegram send` through the CLI, with the host verb in front of the wired gate. */
function cli(news: ReturnType<typeof wire>) {
  let saved: string | null = null;
  const verb = createTextSend({
    sendable: () => true, push: news.text, keeps: (managerId) => news.keeps({ kind: "done", text: "", urgent: true, managerId }), redact: (s) => s, now: () => now, log: (l) => void logs.push(l), managers: () => managers,
    state: { load: () => saved, save: (v) => void (saved = v) }, audit: () => undefined,
  }).handlers["telegram.send"] as (a: unknown, c: unknown) => Promise<unknown>;
  return async (text: string) => {
    const out: string[] = [];
    const code = await runTelegram(["send", "--text", text], { caller: { id: "pm" } as Caller, cwd: PM.cwd, out: (l) => void out.push(l), call: (req) => verb(req.args, {}) });
    return { code, out: out.join("\n") };
  };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]); // test-only
/** Photos with a fake API that records every upload. */
function photos(news: ReturnType<typeof wire>, mode: TelegramSettings["screenshots"], fails = false) {
  const shots = join(dir, "shots");
  mkdirSync(shots, { recursive: true });
  mkdirSync(join(dir, "app"), { recursive: true });
  writeFileSync(join(shots, "a.png"), PNG);
  const uploads: string[] = [];
  const take = async (m: string) => {
    if (fails) throw new Error("no network");
    uploads.push(m);
    return { message_id: 1 };
  };
  const api = { call: take, upload: take };
  const made = createPhotos({
    settings: () => ({ ...TELEGRAM_DEFAULTS, screenshots: mode, screenshotDirs: [shots] }), owner: () => ({ userId: 7, chatId: 42, name: "Owner", username: null, pairedAt: 0 }),
    api: () => api as unknown as ReturnType<PhotoDeps["api"]>, redact: (s) => s, push: news.push, route: news.route, issue: () => "n", managers: () => managers,
    nameOf: () => "Main", quiet: () => false, now: () => now, log: () => undefined, appDir: join(dir, "app"), home: dir,
  });
  const handler = made.handlers["telegram.photo"] as (a: unknown, c: unknown) => Promise<{ status: string }>;
  return { uploads, send: () => handler({ managerId: "pm", path: join(shots, "a.png"), caption: "login page" }, {}) };
}

const alertDeps = (news: ReturnType<typeof wire>) => ({ sendable: () => true, push: news.queue, now: () => now, isNode: () => false });

function notifier(news: ReturnType<typeof wire>, over: Partial<NotifyDeps> = {}) {
  const issued: string[] = [];
  const n = createNotifier({
    push: news.push, keeps: news.keeps, issue: (a) => (issued.push(a), "n"), settings: () => TELEGRAM_DEFAULTS, afk: () => false, watching: () => false,
    nameOf: (id) => `chat-${id}`, inQuiet: () => false, now: () => now, ...over,
  });
  return { n, issued };
}
const approval = (kind = "tool") => ({ type: "approval", managerId: "pm", approval: { id: `a-${kind}`, managerId: "pm", tool: "Bash", kind, input: { command: "ls" }, expiresAt: null } as unknown as Approval }) as HostEvent;
const question = { type: "question", managerId: "pm", question: { id: 1, managerId: "pm", source: "tool", text: "Which?", options: [], recommend: null } } as unknown as HostEvent;
const failed = { type: "status", managerId: "pm", status: "exited", manager: { id: "pm", exit: { reason: "startup-failed", at: "t" } } } as unknown as HostEvent;

describe("no Central on the host", () => {
  test("done text, job alert and photo go out as before; nothing is stored", async () => {
    managers = [PM];
    const news = wire();
    expect((await cli(news)("The build is green.")).out).toStartWith("Queued for the owner's Telegram");
    ownerAlert(alertDeps(news), "Update installed", "v2", true);
    const p = photos(news, "send");
    expect(await p.send()).toMatchObject({ status: "sent" });
    expect(p.uploads).toHaveLength(1);
    expect(sent.map((s) => s.kind)).toEqual(["done", "done"]);
    expect(sent[0]!.text).toContain("The build is green.");
    expect(sent[1]!.text).toContain("Update installed");
    expect(rows()).toEqual([]);
  });
});

/** This host as a node of "laptop", which said its Central speaks here (or not). */
function node(central = true) {
  joinRole("office", { id: "p1", name: "laptop" });
  const db = openNodesDb();
  setCentral(db, "p1", central);
  db.close();
  managers = [PM];
}
function outbox() {
  const db = openNodesDb();
  try {
    return readSince(db, { since: 0, limit: 100, reader: "p1" }).items;
  } finally {
    db.close();
  }
}

describe("a node under a principal's Central (#518)", () => {
  test("news is handed over once, without the node's sender line; nothing goes from here", () => {
    node();
    const news = wire();
    expect(news.relays()).toBe(true);
    expect(news.queue("**office · my-app**\n`office · v1`\nWave 3 merged.", "d1", "pm")).toBe("queued");
    expect(news.queue("Wave 3 merged.", "d1", "pm")).toBe("queued");
    expect(news.text("Update ready.", "d2", APP_SENDER)).toBe("central");
    expect(sent).toEqual([]);
    expect(outbox()).toMatchObject([
      { kind: "progress", tg: "central", title: "Wave 3 merged.", body: "", project: "/w/my-app", managerId: "pm" },
      { tg: "central", title: "Update ready.", project: "claude-manager" },
    ]);
    expect(outbox()[1]!.managerId).toBeUndefined();
    expect(rows()).toEqual([]);
  });

  test("what needs him goes straight from here and is not handed over", () => {
    node();
    const news = wire();
    for (const why of ["ask", "emergency", "answer", "order"] as const) expect(news.queue(why, why, "pm", why)).toBe("queued");
    follow.start("pm", "how is it?");
    expect(news.queue("Green.", "a1", "pm")).toBe("queued");
    expect(sent).toHaveLength(5);
    for (const s of sent) expect(s.text).toStartWith("office · my-app\n");
    expect(outbox()).toEqual([]);
    expect(rows()).toEqual([]);
  });

  test("a switched off kind is dropped and his own action is sent as before", () => {
    node();
    const news = wire();
    expect(news.keeps({ kind: "done", text: "x", urgent: false, held: "off" })).toBe(false);
    const own: OutItem = { kind: "summary", text: "You turned sleep mode on.", urgent: false, held: "own" };
    expect(news.push(own)).toBe(true);
    expect(sent).toEqual([own]);
    expect(outbox()).toEqual([]);
  });

  test("no Central above, no linked Telegram here, or a Central of its own: as before", () => {
    node(false);
    const off = wire();
    expect(off.relays()).toBe(false);
    off.queue("one", "d1", "pm");
    node();
    const unlinked = wire({ linked: () => false });
    expect(unlinked.relays()).toBe(false);
    unlinked.queue("two", "d2", "pm");
    expect(sent.map((s) => s.text)).toEqual(["one", "two"]);
    managers = [CENTRAL, PM];
    expect(wire().text("three", "d3", "pm")).toBe("central");
    expect(rows()).toMatchObject([{ state: "waiting", text: "three" }]);
    expect(outbox()).toEqual([]);
  });

  test("a hand-over that fails sends directly and is logged", () => {
    node();
    const news = wire();
    const db = openNodesDb();
    db.run("CREATE TRIGGER no_news BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'full'); END");
    db.close();
    expect(news.queue("The build is green.", "d1", "pm")).toBe("queued");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("The build is green.");
    expect(logs.join("\n")).toContain("not stored, sent directly: full");
  });

  test("news the principal did not take for 2 hours goes from here once, after quiet hours, and only when the outbox took it", () => {
    node();
    let takes = false;
    const news = wire({ push: (i) => takes && (sent.push(i), true) });
    for (let i = 0; i < BUNDLE_LINES + 1; i++) news.queue(`step ${i}`, `d${i}`, "pm");
    now += BUNDLE_GAP_MS - 1;
    takes = true;
    news.tick();
    now += 1;
    quiet = true;
    news.tick();
    expect(sent).toEqual([]);
    quiet = false;
    takes = false;
    news.tick();
    expect(outbox().filter((r) => r.tgSentAt !== undefined)).toEqual([]);
    takes = true;
    news.tick();
    news.tick();
    expect(sent).toHaveLength(2);
    expect(sent[0]!.text).toStartWith("office · claude-manager\nNews from your projects:\n\nmy-app (chat-pm)\n• step 0");
    expect(sent[1]!.text).toContain(`• step ${BUNDLE_LINES}`);
    expect(outbox().map((r) => r.tgSentAt)).toEqual(Array(BUNDLE_LINES + 1).fill(now));
    // Keyed by the row's id: rowids restart when nodes.db is recreated, and the old key would swallow the new batch.
    expect(sent[1]!.dedupe).toBe(`nodenews:${outbox().at(-1)!.id}`);
  });

  test("news still waiting goes from here after the last principal was removed", () => {
    node();
    const news = wire();
    news.queue("Wave 3 merged.", "d1", "pm");
    expect(leaveRole("p1")).toBe(true);
    now += BUNDLE_GAP_MS;
    news.tick();
    news.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("Wave 3 merged.");
  });

  test("a machine that never was a node opens no nodes.db on a tick", () => {
    wire().tick();
    expect(existsSync(join(nodesDir(), "nodes.db"))).toBe(false);
  });

  test("a bundle the chat already has counts as taken", () => {
    node();
    wire().queue("step", "d1", "pm");
    now += BUNDLE_GAP_MS;
    wire({ push: () => false, sent: () => true }).tick();
    expect(outbox()[0]!.tgSentAt).toBe(now);
  });
});

describe("with a Central", () => {
  test("telegram send is kept, says so and exits 0; the same text again is a duplicate", async () => {
    const send = cli(wire());
    expect(await send("The build is green.")).toEqual({ code: 0, out: TO_CENTRAL });
    expect((await send("The build is green.")).out).toStartWith("Duplicate:");
    expect(sent).toEqual([]);
    expect(rows()).toMatchObject([{ state: "waiting", text: "The build is green." }]);
  });

  test("it goes directly when he asked for it, or waits on that manager", async () => {
    const news = wire();
    const send = cli(news);
    const db = openTasksDb();
    db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at) VALUES ('pm','k-app','/w/my-app','web','u1','send me the result on Telegram', ?)", [now - 1000]);
    expect((await send("Here it is.")).out).toStartWith("Queued");
    db.run("DELETE FROM task_inbox");
    db.close();
    follow.start("pm", "how is the build?");
    expect((await send("Green.")).out).toStartWith("Queued");
    expect(sent).toHaveLength(2);
    expect(rows().map((r) => r.reason).sort()).toEqual(["answer", "order"]);
  });

  test("a text kept for Central goes out when sent again after he asked, and leaves one direct row", async () => {
    const send = cli(wire());
    expect((await send("The build is green.")).out).toBe(TO_CENTRAL);
    follow.start("pm", "send it to my telegram");
    expect((await send("The build is green.")).out).toStartWith("Queued");
    expect(sent).toHaveLength(1);
    expect(rows()).toMatchObject([{ state: "direct", text: "The build is green." }]);
    expect((await send("The build is green.")).out).toStartWith("Duplicate:");
  });

  test("in quiet hours a follow-up the gate keeps goes to it at once; a direct one waits", () => {
    const news = wire();
    const { n } = notifier(news, { inQuiet: () => true });
    n.followUp({ managerId: "pm", text: "Done, as promised.", keys: ["task:1"] });
    expect(rows()).toMatchObject([{ state: "waiting", text: "Done, as promised." }]);
    follow.start("pm", "how is it?");
    n.followUp({ managerId: "pm", text: "The second result is in.", keys: ["task:2"] });
    n.tick(() => null);
    expect(sent).toEqual([]);
    expect(rows()).toHaveLength(1);
  });

  test("approval, question, reply, watchdog and owner text go straight out, naming the sender", () => {
    const news = wire();
    const { n } = notifier(news);
    n.onEvent(approval());
    n.onEvent(question);
    news.push({ kind: "other", text: "Here is the answer.", urgent: true, managerId: "pm", why: "answer" });
    news.push({ kind: "other", text: "Your message still waits.", urgent: true, why: "answer" });
    expect(news.queue("Stand up now.", "d1", APP_SENDER, "order")).toBe("queued");
    const app = `${machineName()} · `;
    expect(sent).toHaveLength(5);
    for (const s of sent) expect(s.text).toContain(app);
    expect(sent.map((s) => /· (my-app|claude-manager)/.exec(s.text)?.[1])).toEqual(["my-app", "my-app", "my-app", "claude-manager", "claude-manager"]);
  });

  test("a job or update notice is kept as news; a memory or disk alert goes out", () => {
    const news = wire();
    ownerAlert(alertDeps(news), "Update installed", "v2", true);
    ownerAlert(alertDeps(news), "Memory is full", "close an app");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("Memory is full");
    expect(rows()).toMatchObject([{ state: "waiting", text: "Update installed\nv2" }, { state: "direct", reason: "emergency" }]);
  });

  test("a kept photo is never uploaded and asks nothing", async () => {
    for (const mode of ["send", "ask"] as const) {
      const p = photos(wire(), mode);
      expect(await p.send()).toEqual({ status: "to-central" });
      expect(p.uploads).toEqual([]);
    }
    expect(sent).toEqual([]);
    expect(rows().map((r) => r.text)).toEqual(["a.png: login page", "a.png: login page"]);
  });

  test("a photo he is asked about leaves only the question's row", async () => {
    follow.start("pm", "show me the page");
    const p = photos(wire(), "ask");
    expect(await p.send()).toMatchObject({ status: "asked" });
    expect(sent).toHaveLength(1);
    expect(rows()).toMatchObject([{ state: "direct", reason: "ask", kind: "approvals" }]);
  });

  test("a photo sent at once leaves one direct row", async () => {
    follow.start("pm", "show me the page");
    const p = photos(wire(), "send");
    expect(await p.send()).toMatchObject({ status: "sent" });
    expect(rows()).toMatchObject([{ state: "direct", reason: "answer", text: "a.png: login page" }]);
  });

  test("a photo whose upload fails is not recorded as sent", async () => {
    follow.start("pm", "show me the page");
    await expect(photos(wire(), "send", true).send()).rejects.toThrow();
    expect(rows()).toEqual([]);
  });

  test("a switched off kind is held for the page, with no button issued", () => {
    const { n, issued } = notifier(wire(), { settings: () => ({ ...TELEGRAM_DEFAULTS, kinds: [] }) });
    n.onEvent(approval());
    n.onEvent(question);
    n.onEvent(failed);
    n.followUp({ managerId: "pm", text: "Done, as promised.", keys: ["task:1"] });
    expect(sent).toEqual([]);
    expect(issued).toEqual([]);
    expect(rows().map((r) => [r.kind, r.state, r.reason]).sort()).toEqual(["approvals", "done", "failed", "questions"].map((k) => [k, "held", "off"]));
  });

  test("an off kind he is watching records nothing; without a Central it is dropped", () => {
    const off = { settings: () => ({ ...TELEGRAM_DEFAULTS, kinds: [] }) };
    notifier(wire(), { ...off, watching: () => true }).n.onEvent(approval());
    managers = [PM];
    notifier(wire(), off).n.onEvent(approval());
    expect(sent).toEqual([]);
    expect(rows()).toEqual([]);
  });

  test("the bundle leaves 15 minutes on as Central's message and marks its rows", async () => {
    const news = wire();
    await cli(news)("The build is green.");
    now += BUNDLE_WAIT_MS - 1;
    news.tick();
    expect(sent).toEqual([]);
    now += 1;
    news.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "summary", managerId: "c" });
    expect(sent[0]!.text).toStartWith(`${machineName()} · central\n`);
    expect(sent[0]!.text).toContain("• The build is green.");
    expect(rows()).toMatchObject([{ state: "bundled" }]);
  });

  test("in quiet hours or sleep mode the bundle waits for the first tick after", async () => {
    const news = wire();
    await cli(news)("The build is green.");
    quiet = true;
    now += BUNDLE_WAIT_MS * 8;
    news.tick();
    expect(sent).toEqual([]);
    quiet = false;
    news.tick();
    expect(sent).toHaveLength(1);
  });

  test("a message the outbox gives up no longer says it was sent", () => {
    const news = wire();
    news.push({ kind: "other", text: "Here is the answer.", urgent: true, managerId: "pm", why: "answer" });
    news.giveUp((sent[0] as QueuedItem).newsKey, "failed");
    expect(rows()).toMatchObject([{ state: "held", reason: "failed" }]);
  });

  test("a news store that cannot be opened sends the news directly and logs it", () => {
    mkdirSync(join(tasksDir(), "tasks.db"), { recursive: true }); // a folder where the database should be
    const news = wire();
    expect(news.queue("The build is green.", "d1", "pm")).toBe("queued");
    expect(sent).toHaveLength(1);
    expect(logs.join("\n")).toContain("sent directly");
    rmSync(join(tasksDir(), "tasks.db"), { recursive: true, force: true });
  });
});

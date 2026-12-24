import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Approval } from "../src/host/approvals.ts";
import type { QueuedItem } from "../src/telegram/telegram.contracts.ts";
import { listNews } from "../src/host/central.news.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { createFollow, FOLLOW_WINDOW_MS } from "../src/telegram/telegram.follow.ts";
import { createGate, newsStore, type GateDeps, type GateManager } from "../src/telegram/telegram.gate.ts";
import { ownerAlert } from "../src/telegram/telegram.milestone.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import { asMarkdown, MD_MARK } from "../src/telegram/telegram.text.ts";
import { APP_SENDER, ROUTER_SENDER, type OutItem } from "../src/telegram/telegram.types.ts";

const root = mkdtempSync(join(tmpdir(), "cm-gate-"));
const NOW = 1_800_000_000_000;
let n = 0;
let db: Database;
let now = NOW;
beforeEach(() => {
  db = openTasksDb(join(root, `t${n++}`, "tasks.db"));
  now = NOW;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PM: GateManager = { id: "pm", projectKey: "k-app", cwd: "/w/my-app" };
const CENTRAL: GateManager = { id: "c", projectKey: "k-central", cwd: "/w/central", central: true };

function setup(over: Partial<GateDeps> = {}) {
  const sent: OutItem[] = [];
  const logs: string[] = [];
  const follow = createFollow({ now: () => now, redact: (s) => s, chatRef: () => "ref", log: (l) => logs.push(l), path: join(root, `f${n++}`, "follow.json") });
  const gate = createGate({
    push: (i) => (sent.push(i), true), now: () => now, managers: () => [CENTRAL, PM], follow, store: newsStore(db),
    machine: () => "mac", log: (l) => logs.push(l), ...over,
  });
  return { gate, sent, logs, follow };
}
const news = (p: Partial<OutItem> = {}): OutItem => ({ kind: "done", text: "The build is green.", urgent: false, managerId: "pm", ...p });
const rows = () => listNews(db, now, "all").map((r) => ({ state: r.state, reason: r.reason, text: r.text }));

/** The notifier in front of the gate, as part C wires them. */
function notified(o: { quiet?: boolean; sleeping?: boolean } = {}) {
  const g = setup();
  const notifier = createNotifier({
    push: g.gate.push, keeps: g.gate.keeps, issue: () => "n", settings: () => ({ ...TELEGRAM_DEFAULTS, morning: true, summaryEveryMin: 1 }), afk: () => true, watching: () => false,
    nameOf: (id) => `chat-${id}`, inQuiet: () => o.quiet ?? false, sleeping: () => o.sleeping ?? false, now: () => now,
  });
  return { ...g, notifier };
}
const exited = (reason: string, extra: Partial<ManagerRecord> = {}, managerId = "pm") =>
  ({ type: "status", managerId, status: "exited", manager: { id: managerId, exit: { reason, at: `t-${reason}` }, ...extra } }) as unknown as HostEvent;

describe("the gate's order", () => {
  test("no Central: every item passes untouched and nothing is stored", () => {
    const g = setup({ managers: () => [PM] });
    const item = news();
    expect(g.gate.offer(item)).toBe("queued");
    expect(g.sent).toEqual([item]);
    expect(g.gate.offer(news({ held: "own" }))).toBe("queued");
    expect(rows()).toEqual([]);
  });

  test("news of a project manager, the app or an unknown sender is kept, not sent", () => {
    const g = setup();
    expect(g.gate.offer(news())).toBe("central");
    expect(g.gate.push(news({ managerId: APP_SENDER, text: "Update ready." }))).toBe(true);
    expect(g.gate.offer(news({ managerId: undefined, text: "No sender." }))).toBe("central");
    expect(g.gate.offer(news({ managerId: "gone", text: "Unknown." }))).toBe("central");
    expect(g.sent).toEqual([]);
    expect(rows().map((r) => [r.state, r.reason])).toEqual(Array(4).fill(["waiting", "waiting"]));
    expect(listNews(db, now, { projectKey: "k-app" })).toMatchObject([{ project: "my-app", managerId: "pm", kind: "done", text: "The build is green." }]);
  });

  test("a Central above: news is handed to it and nothing is stored here; what is direct gets no news key", () => {
    const handed: unknown[] = [];
    const g = setup({ managers: () => [PM], relay: { on: () => true, add: (n) => void handed.push(n) } });
    expect(g.gate.offer(news({ dedupe: "d1" }))).toBe("central");
    expect(g.gate.offer(news({ why: "ask", text: "may I" }))).toBe("queued");
    expect(handed).toEqual([{ text: "The build is green.", project: "/w/my-app", managerId: "pm", dedupe: "d1" }]);
    expect(g.sent).toEqual([news({ why: "ask", text: "mac · my-app\nmay I" })]);
    expect(rows()).toEqual([]);
  });

  test("a failed lookup of the Central above sends the item as it is and is logged", () => {
    const g = setup({ managers: () => [PM], relay: { on: () => { throw new Error("locked"); }, add: () => undefined } });
    expect(g.gate.offer(news())).toBe("queued");
    expect(g.sent).toEqual([news()]);
    expect(g.logs.join("\n")).toContain("sent directly: locked");
  });

  test("a why sends directly, names its sender and leaves Central a copy", () => {
    const g = setup();
    for (const why of ["ask", "emergency", "answer", "order"] as const) expect(g.gate.offer(news({ why, text: why }))).toBe("queued");
    expect(g.sent.map((s) => s.text)).toEqual(["mac · my-app\nask", "mac · my-app\nemergency", "mac · my-app\nanswer", "mac · my-app\norder"]);
    expect(rows().map((r) => r.reason).sort()).toEqual(["answer", "ask", "emergency", "order"]);
  });

  test("the prefix keeps the Markdown mark first, is not doubled, and the router is exempt", () => {
    const g = setup();
    g.gate.offer(news({ why: "answer", text: asMarkdown("done") }));
    g.gate.offer(news({ why: "answer", text: asMarkdown("**mac · my-app**\nx") }));
    g.gate.offer(news({ managerId: APP_SENDER, why: "emergency", text: "Disk full." }));
    g.gate.offer(news({ managerId: ROUTER_SENDER, text: "Heard: hi" }));
    expect(g.sent.map((s) => s.text)).toEqual([`${MD_MARK}mac · my-app\ndone`, `${MD_MARK}**mac · my-app**\nx`, "mac · claude-manager\nDisk full.", "Heard: hi"]);
  });

  test("a direct item without a manager is recorded under the app or its project", () => {
    const g = setup();
    g.gate.offer(news({ managerId: undefined, why: "emergency", text: "Disk full." }));
    g.gate.offer(news({ managerId: undefined, why: "ask", text: "may I?", project: "vps · shop" }));
    expect(listNews(db, now, "all").map((r) => [r.managerId, r.project, r.state]).sort()).toEqual([[APP_SENDER, "claude-manager", "direct"], [APP_SENDER, "vps · shop", "direct"]]);
  });

  test("the same text going direct takes over its waiting row", () => {
    const g = setup();
    g.gate.offer(news({ dedupe: "a" }));
    g.gate.offer(news({ why: "order", dedupe: "b" }));
    expect(rows()).toEqual([{ state: "direct", reason: "order", text: "The build is green." }]);
  });

  test("Central's own message goes out without a row", () => {
    const g = setup();
    expect(g.gate.offer(news({ managerId: "c" }))).toBe("queued");
    expect(rows()).toEqual([]);
  });

  test("a stored header is dropped: the row names the sender", () => {
    const g = setup();
    g.gate.offer(news({ text: asMarkdown("**mac · my-app**\n`pm · id 1`\nWave 3 merged.") }));
    expect(rows()[0]!.text).toBe("Wave 3 merged.");
  });

  test("only an identity line goes with the header; a title in backticks stays", () => {
    const g = setup();
    for (const title of ["`bun test` is green", "`build`"]) g.gate.offer(news({ text: asMarkdown(`**mac · my-app**\n${title}\nmore`) }));
    g.gate.offer(news({ text: asMarkdown("**mac · my-app**\n`node box · id 1234abcd`\nnode words") }));
    expect(rows().map((r) => r.text).sort()).toEqual(["`build`\nmore", "`bun test` is green\nmore", "node words"]);
  });

  test("a filed handed-over title starting with a backtick keeps its words", () => {
    const g = setup();
    expect(g.gate.file(news({ managerId: undefined, project: "box · shop", text: "[box · shop, unverified] node box\n`bun test` is green\nmore" }))).toBe(true);
    expect(rows().map((r) => r.text)).toEqual(["[unverified] `bun test` is green\nmore"]);
    expect(g.sent).toEqual([]);
  });

  test("after his message the first turn goes direct, the next one is bundled", () => {
    const g = setup();
    g.follow.start("pm", "how is the build?");
    g.follow.sent("pm", ["answer"], "answer");
    expect(g.gate.offer(news({ text: "first later turn" }))).toBe("queued");
    g.follow.sent("pm", ["first later turn"], "first later turn"); // its sender records it too: one exchange
    expect(g.gate.offer(news({ text: "second later turn" }))).toBe("central");
    expect(g.sent).toHaveLength(1);
    expect(rows().find((r) => r.state === "direct")).toMatchObject({ reason: "answer" });
  });

  test("the window closes: news again", () => {
    const g = setup();
    g.follow.start("pm", "hi");
    now += FOLLOW_WINDOW_MS;
    expect(g.gate.offer(news())).toBe("central");
  });

  test("he asked for it on Telegram: direct as an order", () => {
    const g = setup();
    db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at) VALUES ('pm','k-app','/w/my-app','web','u1','send me the result on Telegram', ?)", [now - 1000]);
    expect(g.gate.offer(news())).toBe("queued");
    expect(rows()[0]).toMatchObject({ state: "direct", reason: "order" });
  });

  test("a held item is kept and never bundled; the same key makes one row", () => {
    const g = setup();
    expect(g.gate.offer(news({ held: "own", dedupe: "s1" }))).toBe("central");
    expect(g.gate.offer(news({ held: "own", dedupe: "s1" }))).toBe("central");
    expect(rows()).toEqual([{ state: "held", reason: "own", text: "The build is green." }]);
  });

  test("a store failure sends directly once and logs", () => {
    const g = setup({ store: { add: () => { throw new Error("disk I/O error"); }, asked: () => false, giveUp: () => undefined } });
    expect(g.gate.offer(news())).toBe("queued");
    expect(g.gate.offer(news({ why: "ask" }))).toBe("queued");
    expect(g.sent).toHaveLength(2);
    expect(g.logs.join("\n")).toContain("disk I/O error");
  });

  test("a failed lookup sends the item as it is", () => {
    const g = setup({ managers: () => { throw new Error("state unreadable"); } });
    const item = news();
    expect(g.gate.offer(item)).toBe("queued");
    expect(g.sent).toEqual([item]);
    expect(g.gate.keeps(item)).toBe(false);
  });

  test("a refused direct item is not recorded, so its retry is direct again", () => {
    let room = false;
    const g = setup({ push: () => room, sent: (k) => k === "old" });
    g.follow.start("pm", "status?");
    expect(g.gate.offer(news({ dedupe: "d1" }))).toBe("refused");
    expect(g.gate.offer(news({ why: "ask", dedupe: "old" }))).toBe("duplicate");
    expect(rows()).toEqual([]);
    room = true;
    expect(g.gate.offer(news({ dedupe: "d1" }))).toBe("queued");
  });

  test("a given up direct item is held with its reason, also one without a key; sent again it is direct", () => {
    const g = setup();
    g.gate.offer(news({ why: "ask", text: "keyed", dedupe: "question:1" }));
    g.gate.offer(news({ why: "answer", text: "bare" }));
    expect(g.sent[1]!.dedupe).toBeUndefined(); // the voice tap and the duplicate rule still see no key
    const bare = (g.sent[1] as QueuedItem).newsKey!;
    g.gate.giveUp("question:1", "settled");
    g.gate.giveUp(bare, "failed");
    expect(rows().map((r) => [r.text, r.state, r.reason]).sort()).toEqual([["bare", "held", "failed"], ["keyed", "held", "settled"]]);
    g.gate.offer(news({ why: "ask", text: "keyed", dedupe: "question:1" }));
    expect(rows().find((r) => r.text === "keyed")).toMatchObject({ state: "direct", reason: "ask" });
  });

  test("a direct item that took over a waiting row without a key is found by its own key", () => {
    const g = setup();
    g.gate.offer(news());
    g.gate.offer(news({ why: "order", dedupe: "b" }));
    g.gate.giveUp("b", "failed");
    expect(rows()).toMatchObject([{ state: "held", reason: "failed" }]);
  });

  test("a waiting row that was taken over keeps its key: the same news offered again is not stored twice", () => {
    const g = setup();
    g.gate.offer(news({ dedupe: "a" }));
    g.gate.offer(news({ why: "order", dedupe: "b" }));
    g.gate.offer(news({ dedupe: "a" }));
    expect(rows()).toMatchObject([{ state: "direct", reason: "order" }]);
  });

  test("a mark that fails is logged and never stops the send", () => {
    const g = setup({ store: { ...newsStore(db), giveUp: () => { throw new Error("locked"); } } });
    g.gate.giveUp("x", "failed");
    expect(g.logs.join("\n")).toContain("news of x was not marked failed: locked");
    expect(g.gate.offer(news({ why: "ask" }))).toBe("queued");
  });

  test("route (a photo, before the upload) records and says which way", () => {
    const g = setup();
    expect(g.gate.route(news())).toEqual({ via: "central" });
    const direct = g.gate.route(news({ why: "ask", text: "look" }));
    expect(direct).toMatchObject({ via: "direct", item: news({ why: "ask", text: "mac · my-app\nlook" }) });
    expect(g.sent).toEqual([]);
    expect(rows()).toHaveLength(1); // a direct one only once it went out
    if (direct.via === "direct") direct.sent?.();
    expect(rows()).toHaveLength(2);
  });
});

describe("the road table", () => {
  test("approvals, questions, policy inbox and browser go direct", () => {
    const g = notified({ quiet: true });
    g.notifier.onEvent({ type: "approval", managerId: "pm", approval: { id: "a1", managerId: "pm", tool: "Bash", kind: "tool", input: { command: "ls" }, expiresAt: null } as unknown as Approval });
    g.notifier.onEvent({ type: "question", managerId: "pm", question: { id: 1, managerId: "pm", source: "tool", question: "Which?", options: [] } } as unknown as HostEvent);
    g.notifier.onBrowserNeedsYou({ managerId: "pm", agent: "w", reason: "captcha", session: "s", at: "t" } as never);
    expect(g.sent.every((s) => s.why === "ask")).toBe(true);
    expect(g.sent.length).toBeGreaterThanOrEqual(2);
    const open = notified();
    open.notifier.onEvent({ type: "inbox", count: 1 } as HostEvent);
    expect(open.sent[0]).toMatchObject({ why: "ask", text: expect.stringContaining("mac · claude-manager\n1 policy") });
  });

  test("a friend's request goes direct, an answer is bundled, also while he sleeps", () => {
    const g = notified();
    g.notifier.onMessageWaiting({ id: "m1", from: "f", to: "me", text: "may I?", kind: "request" });
    g.notifier.onMessageWaiting({ id: "m2", from: "f", to: "me", text: "yes", kind: "answer" });
    expect(g.sent).toHaveLength(1);
    expect(rows().filter((r) => r.state === "waiting")).toHaveLength(1);
    const asleep = notified({ sleeping: true });
    asleep.notifier.onMessageWaiting({ id: "m3", from: "f", to: "me", text: "done", kind: "answer" });
    expect(rows().filter((r) => r.state === "waiting")).toHaveLength(2);
    expect(asleep.sent).toEqual([]);
  });

  test("a manager that stays stopped is an emergency; a crash that restarts is bundled", () => {
    const g = notified();
    for (const reason of ["crash-loop", "startup-failed", "crash-unsafe", "crash"]) g.notifier.onEvent(exited(reason));
    expect(g.sent.map((s) => s.why)).toEqual(Array(4).fill("emergency"));
    g.notifier.onEvent(exited("crash", { resumeAt: "soon", exit: { reason: "crash", at: "again" } } as Partial<ManagerRecord>));
    expect(g.sent).toHaveLength(4);
    expect(rows().filter((r) => r.state === "waiting")).toHaveLength(1);
  });

  test("Central's own crash is direct", () => {
    const g = notified();
    g.notifier.onEvent(exited("crash", {}, "c"));
    expect(g.sent).toHaveLength(1);
  });

  test("sleep mode: a manager's change is direct, his own change and expiry are held", () => {
    const g = notified({ quiet: true });
    g.notifier.onEvent({ type: "sleep", event: { id: "1", action: "on", by: "manager:pm" } } as unknown as HostEvent);
    g.notifier.onEvent({ type: "sleep", event: { id: "2", action: "off", by: "owner" } } as unknown as HostEvent);
    g.notifier.onEvent({ type: "sleep", event: { id: "3", action: "expire", by: "timer" } } as unknown as HostEvent);
    expect(g.sent).toHaveLength(1);
    expect(rows().filter((r) => r.state === "held").map((r) => r.reason)).toEqual(["own", "own"]);
  });

  test("node reports: approval and ask direct, the rest bundled under the node", () => {
    const g = notified({ quiet: true });
    g.notifier.onNodeReports("vps", [
      { id: "1", kind: "ask", title: "may I", body: "", project: "shop" },
      { id: "2", kind: "done", title: "shipped", body: "", project: "shop" },
    ] as never);
    expect(g.sent).toHaveLength(1);
    expect(g.sent[0]!.text).toStartWith("[vps · shop, unverified]");
    expect(listNews(db, now, { projectKey: "vps · shop" })).toMatchObject([
      { state: "waiting", project: "vps · shop", text: "[unverified] done: shipped" },
      { state: "direct", text: "[unverified] ask: may I" },
    ]);
  });

  test("the morning and periodic summaries are his order", () => {
    const g = notified();
    g.notifier.morning.send("Good morning", "2027-01-01");
    now += 120_000;
    g.notifier.tick(() => "Progress");
    expect(g.sent.map((s) => s.why)).toEqual(["order", "order"]);
  });

  test("a later turn of a followed manager passes once, a promised task done is news", () => {
    const g = notified();
    g.notifier.followUp({ managerId: "pm", text: "Done, as the manager promised: T-1", keys: ["task:1"] });
    expect(g.sent).toEqual([]);
    expect(rows()).toHaveLength(1);
  });

  test("a host alert is an emergency; a job or update notice is news", () => {
    const g = setup();
    const push = (text: string, dedupe: string, managerId?: string, why?: OutItem["why"]) => {
      const r = g.gate.offer({ kind: "done", text, urgent: true, dedupe, ...(managerId ? { managerId } : {}), ...(why ? { why } : {}) });
      return r === "central" ? "queued" as const : r;
    };
    const d = { sendable: () => true, push, now: () => now, isNode: () => false, nodeName: () => "mac" };
    ownerAlert(d, "Disk almost full", "2% free");
    ownerAlert(d, "Update installed", "v2", true);
    expect(g.sent).toHaveLength(1);
    expect(g.sent[0]!.text).toContain("Disk almost full");
    expect(g.sent[0]!.text.match(/mac · /g)).toHaveLength(1);
    expect(rows().filter((r) => r.state === "waiting").map((r) => r.text)).toEqual(["Update installed\nv2"]);
  });
});

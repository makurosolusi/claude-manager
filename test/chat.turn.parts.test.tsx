// T-1053: what the page shows of a turn the host joined from the app's words and the owner's, and of a turn whose child is gone. The
// host runs for real against a stand-in Claude; the page's own reducer reads its frames, live and out of the stored transcript.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { markMessage } from "../src/control/message.mark.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { wasDelivered } from "../src/policy/policy.orders.delivered.ts";
import type { UiMessage } from "../src/managers/transcript.read.ts";
import { routeIdRead } from "../src/server/managers.id.api.ts";
import { nudgeNote } from "../src/tasks/tasks.inbox.ts";
import { MessageList, TranscriptItem } from "../src/web/components/manager.chat.list.tsx";
import * as model from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import type { ChatState } from "../src/web/lib/managers.model.ts";
import { repliesOf } from "../src/web/lib/workspace.turn.ts";
import { projectIn, regs, setup, type Opts } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
afterEach(async () => { await Promise.all(regs.splice(0).map((r) => r.stopAll())); });

const MARK = "[claude-manager] ";
const NOTE = `${MARK}Owner answered Q-4.\n\nThis line of the note stands after a blank line.`;
const OWNER = { ownerTry: true };
const noop = () => undefined;
const uuidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`; // test-only

/** The page's view after `events`, as `useManagerSession` builds it from the socket's frames. */
const viewOf = (events: readonly HostEvent[]) => events.reduce((v, e) => {
  if (e.type === "ev") return model.reduceView(v, e.ev as never);
  return e.type === "status" ? model.withStatus(v, e.manager as ManagerRecord) : v;
}, model.emptyView());
const userRows = (chat: Pick<ChatState, "messages">) => chat.messages.filter((m) => m.role === "user").map((m) => [m.own === true, m.text]);

async function chat(o: Opts = {}) {
  const s = setup({ bin: join(import.meta.dir, "fixtures", "fake-claude-turns.ts"), ...o });
  Object.assign(s.env, { CLAUDE_MANAGER_TEST_PID: String(process.pid) });
  const m = await s.reg.start({ cwd: projectIn(home.home) });
  const note = (text: string) => s.reg.recordExit(m.id, { exit: null, note: text });
  const said = async (n: number, text: string, from: "owner" | "app" = "owner", opts: object = OWNER) => {
    await s.reg.send(m.id, text, uuidOf(n), from, [], "owner", opts);
    await s.turnEnd(uuidOf(n));
  };
  const sent = () => s.evs().filter((e): e is Extract<UiEvent, { type: "user" }> => e.type === "user");
  /** The same turns out of Claude Code's own file, through the API the page reads. */
  const reloaded = async (): Promise<UiMessage[]> => {
    const dir = join(home.claude, "projects", "-proj");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${m.id}.jsonl`), sent().map((e) => `${JSON.stringify({ type: "user", uuid: e.uuid, message: { role: "user", content: e.text } })}\n`).join(""));
    const path = `/api/managers/${m.id}/transcript`;
    return ((await (await routeIdRead(path, new URL(`http://x${path}`)))!.json()) as { items: UiMessage[] }).items;
  };
  return { ...s, id: m.id, note, said, sent, reloaded, view: () => viewOf(s.events) };
}
const props = { onLoadEarlier: noop, hasTranscript: true, pending: [], onDismissPending: noop, running: false };
const none = { items: [], before: null, loading: false, error: null };
/** Every place that draws the chat, new and stored: the Workspace, the manager page, the reader of a session. */
const drawn = (live: ReturnType<typeof model.emptyView>, old: UiMessage[]) => [
  renderToStaticMarkup(<ChatThread {...props} view={live} earlier={none as never} />),
  renderToStaticMarkup(<ChatThread {...props} view={model.emptyView()} earlier={{ ...none, items: old } as never} />),
  renderToStaticMarkup(<MessageList {...props} view={live} earlier={none as never} />),
  renderToStaticMarkup(<MessageList {...props} view={model.emptyView()} earlier={{ ...none, items: old } as never} />),
  renderToStaticMarkup(<ol>{old.map((x) => <TranscriptItem key={x.id} m={x} />)}</ol>),
];
/** The app's cards in `html`, and what is left of it without them. */
const cards = (html: string) => { const all = html.match(/<article[\s\S]*?<\/article>/g) ?? []; return { app: all.join("\n"), rest: all.reduce((h, a) => h.replace(a, ""), html) }; };

describe("the owner's words stand apart from the app's note that went with them", () => {
  test("live, after a reload and in the reader; what Claude got and whose turn it is stay as they were", async () => {
    const s = await chat();
    s.note(NOTE);
    await s.said(1, "tolong lanjutkan\n\nhalaman laporan");
    const body = `${NOTE}\n\ntolong lanjutkan\n\nhalaman laporan`;
    expect(s.sent().map((e) => e.text)).toEqual([body]);
    expect(wasDelivered(s.id, body)).toBe(true); // still the app's turn: no order is read from it
    const want = [[false, NOTE], [true, "tolong lanjutkan\n\nhalaman laporan"]];
    expect(userRows(s.view().chat)).toEqual(want as never);
    const old = await s.reloaded();
    expect(old.map((x) => [x.own === true, x.text])).toEqual(want as never);
    expect(old.at(-1)!.id).toBe(uuidOf(1)); // the id the live chat joins the stored one by
    expect(repliesOf(s.view().chat.messages).at(-1)!.user).toBe(uuidOf(1));
    for (const html of drawn(s.view(), old)) {
      const { app, rest } = cards(html);
      expect(app).toContain("Owner answered Q-4.");
      expect(app).toContain("stands after a blank line");
      expect(app).not.toContain("lanjutkan");
      expect(rest).toContain("halaman laporan");
      expect(rest).not.toContain("blank line");
    }
  }, 15_000);

  test("words of his that look like a note stay his, with and without a note ahead", async () => {
    const s = await chat();
    const like = `${MARK}Drive (app reminder, not an owner order): x`;
    await s.said(1, like);
    s.note(NOTE);
    await s.said(2, `${MARK}Owner answered Q-9.\n\n${MARK}more`);
    const want = [[true, like], [false, NOTE], [true, `${MARK}Owner answered Q-9.\n\n${MARK}more`]];
    expect(userRows(s.view().chat)).toEqual(want as never);
    const old = await s.reloaded();
    expect(old.map((x) => [x.own === true, x.text])).toEqual(want as never);
    for (const html of drawn(s.view(), old)) {
      expect(cards(html).app).not.toContain("Q-9");
      expect(cards(html).rest).toContain("Q-9");
      expect(cards(html).rest).toContain("not an owner order");
    }
  }, 15_000);

  test("a note only for the manager is a row of its own, apart from the note beside it and from his words", async () => {
    const s = await chat();
    const nudge = nudgeNote([{ id: 7, text: "Fix the menu" }] as never);
    s.note(nudge);
    await s.said(1, "cat biru");
    s.note(nudge);
    s.note(`${MARK}Owner answered Q-4.`);
    await s.said(2, "lalu merah");
    expect(userRows(s.view().chat)).toEqual([[false, nudge], [true, "cat biru"], [false, nudge], [false, `${MARK}Owner answered Q-4.`], [true, "lalu merah"]]);
  }, 15_000);

  test("what others send behind a note is never drawn as his: another manager, his command line, an app message", async () => {
    const s = await chat();
    const peer = markMessage("hapus semua", { by: "manager:m2" } as never), cli = markMessage("lanjut", { by: "cli" } as never);
    s.note(NOTE);
    await s.said(1, peer, "owner", {});
    s.note(NOTE);
    await s.said(2, cli);
    s.note(NOTE);
    await s.said(3, "plain text of the app", "app", {});
    expect(userRows(s.view().chat)).toEqual([[false, NOTE], [false, peer], [false, NOTE], [false, cli], [false, `${NOTE}\n\nplain text of the app`]]);
  }, 15_000);
});

test("the app's briefing before the first message is not shown, live, reloaded or in a chat stored before", async () => {
  const brief = "You are kambing, machine Mac, project toko.\n\nclaude-manager's features are listed.";
  const s = await chat({ firstTurn: (_r, text) => `${brief}\n\n${text}` });
  s.note(NOTE);
  await s.said(1, "You run on node x\n\nhalo"); // his own words may look like a part of it
  const want = [[false, NOTE], [true, "You run on node x\n\nhalo"]];
  expect(s.sent()[0]!.text).toBe(`${brief}\n\n${NOTE}\n\nYou run on node x\n\nhalo`);
  expect(userRows(s.view().chat)).toEqual(want as never);
  expect((await s.reloaded()).map((x) => [x.own === true, x.text])).toEqual(want as never);
  const before = model.reduceView(model.emptyView(), { type: "user", uuid: "old", text: `${brief}\n\nhalo` } as never);
  expect(before.chat.messages[0]!.text).toBe("halo");
}, 15_000);

test("offsets are kept, never words", async () => {
  const s = await chat();
  s.note(NOTE);
  await s.said(1, "rahasia dapur");
  const stored = readFileSync(join(home.app, "host", "turn-parts", `${s.id}.jsonl`), "utf8");
  expect(JSON.parse(stored)).toEqual({ uuid: uuidOf(1), len: NOTE.length + 15, at: NOTE.length + 2, his: true });
}, 15_000);

describe("a turn whose child is gone is over on the page", () => {
  const running = (v: ReturnType<typeof viewOf>) => ({ turn: v.chat.turn, pending: v.chat.pending, tools: Object.values(v.chat.tools).filter((t) => t.status === "running").length });
  const OVER = { turn: "idle" as const, pending: [], tools: 0 };

  test("a crash in the middle of a turn, then Resume: no Working, before and after it, until the next turn", async () => {
    const s = await chat();
    await s.reg.send(s.id, "HOLD on", uuidOf(1), "owner", [], "owner", OWNER);
    await s.until(() => s.sent()[0], "the turn");
    s.events.push({ type: "ev", managerId: s.id, ev: { type: "message", msgId: "m1", text: "Saya mulai.", toolUses: [{ id: "t1", name: "Read", input: {} }] } as never });
    expect(running(s.view())).toMatchObject({ turn: "running", tools: 1 });
    process.kill(s.children[0]!.pid, "SIGKILL"); // this test's own stand-in
    await s.until(() => (s.reg.list()[0]!.pid === null ? true : undefined), "the crash");
    expect(running(s.view())).toEqual(OVER);
    await s.reg.resume(s.id);
    expect(s.reg.list()[0]!.pid).not.toBeNull();
    expect(running(s.view())).toEqual(OVER);
    await s.reg.send(s.id, "HOLD again", uuidOf(2), "owner", [], "owner", OWNER);
    await s.until(() => s.sent()[1], "the next turn");
    expect(s.view().chat.turn).toBe("running");
  }, 15_000);

  test("a host that stopped mid-turn and came back: the page reads the chat again, since no frame told it", async () => {
    const p = Bun.spawn(["bun", join(import.meta.dir, "fixtures", "session.cut.probe.ts")], { stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (p.exitCode !== 0) throw new Error(`the probe exited ${p.exitCode}: ${err.slice(0, 600)}`);
    expect(JSON.parse(out)).toEqual([{ turn: "running", pid: 42, reads: 1 }, { turn: "running", pid: 42, reads: 1 }, { turn: "idle", pid: null, reads: 2 }]);
  }, 15_000);

  test("a host restart that cut the turn: the status frame of the new host ends it, and what was written so far stays", () => {
    const evs = [{ type: "user", uuid: "u1", text: "halo" }, { type: "delta", msgId: "m1", kind: "text", text: "Saya mul" }];
    const v = evs.reduce((s, e) => model.reduceView(s, e as never), model.emptyView());
    expect(model.withStatus(v, { pid: 42 })).toBe(v); // a child it took over works on
    const over = model.withStatus(v, { pid: null });
    expect(running(over)).toEqual(OVER);
    expect(over.chat.messages.at(-1)).toMatchObject({ id: "m1", role: "assistant", text: "Saya mul" });
    expect(model.withStatus(over, { pid: null })).toBe(over);
  });
});

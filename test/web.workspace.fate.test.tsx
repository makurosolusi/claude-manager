// #372: the fate of each message, honest stops with one button, what things cost, and where "New" stands.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey, MessageFate } from "../src/board/journey.types.ts";
import type { BudgetLevel, BudgetState, ManagerRecord } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { BudgetStrip } from "../src/web/components/workspace.budget.strip.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { SessionBody, SessionLine } from "../src/web/components/workspace.dock.session.tsx";
import { HostDownBar } from "../src/web/components/workspace.host.bar.tsx";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { SilentLine } from "../src/web/components/workspace.silent.tsx";
import { HostDownCard } from "../src/web/components/workspace.states.tsx";
import { todayCost, todayLine, TODAY_OLD_MS, type BudgetCtl } from "../src/web/lib/budget.model.ts";
import { firstUnread, answerFor } from "../src/web/lib/chat.read.ts";
import { fateWord, NOT_PICKED_UP_MS, requestCostText } from "../src/web/lib/message.fate.ts";
import { addReading, readingOf, runsOutAt, runsOutText, type UsageReading } from "../src/web/lib/usage.speed.ts";
import { silentWorkers } from "../src/web/lib/workspace.silent.ts";

const NOW = Date.now();
const MIN = 60_000;
const noop = () => {};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();
const draw = (el: ReactElement) => renderToStaticMarkup(el);
/** Presses the button called `label` in a tree drawn from hook-free components. */
function press(node: ReactNode, label: string): void {
  let hit = false;
  const walk = (n: ReactNode): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement<{ children?: ReactNode; action?: ReactNode; onClick?: () => void }>(n)) return;
    if (n.props.onClick && text(draw(<>{n.props.children}</>)) === label) { hit = true; n.props.onClick(); }
    walk(n.props.children);
    walk(n.props.action);
  };
  walk(node);
  expect(hit).toBe(true);
}

describe("C13: what became of a message", () => {
  const fate = (over: Partial<MessageFate> = {}): MessageFate => ({ uuid: "u1", at: NOW, state: "unfiled", ...over });
  test("the words, and ten minutes without anyone taking it up", () => {
    const word = (over: Partial<MessageFate>, answering = false) => fateWord(fate(over), NOW, answering);
    expect([word({}), word({ state: "next" }), word({ state: "working" }), word({ state: "done" })]).toEqual(["Noted", "Noted", "Working", "Done"]);
    expect(word({ at: NOW - NOT_PICKED_UP_MS })).toBe("Not picked up yet");
    expect(word({ at: NOW - NOT_PICKED_UP_MS + 1 })).toBe("Noted");
    expect(word({ at: NOW - NOT_PICKED_UP_MS }, true)).toBe("Working"); // the turn that runs now is this message's
    expect(word({ state: "done" }, true)).toBe("Done");
    expect(word({ state: "stuck" })).toBe("Stuck"); // the card's own word: never "Working" while it stands still
  });
  const chat = [{ type: "user", uuid: "u1", text: "add a login page" }, { type: "message", msgId: "m1", text: "On it.", toolUses: [] }, { type: "user", uuid: "u2", text: "yes" }].reduce((v, ev) => reduceView(v, ev as never), emptyView());
  const thread = (fates: MessageFate[], extra: object = {}) => draw(<ChatThread view={chat} earlier={{ items: [{ id: "u0", role: "user", text: "an older request", tools: [] }], before: null, loading: false, error: null } as never} onLoadEarlier={noop}
    hasTranscript={false} pending={[]} onDismissPending={noop} running={false} fates={fates} {...extra} />);
  test("under its own message, live or from the transcript; nothing under a question, a yes or one without a record", () => {
    const out = thread([fate({ uuid: "u0", state: "done", cost: { usd: 4.1, helpers: 2, about: false } }), fate()]);
    expect(out.match(/data-fate=/g)).toHaveLength(2);
    expect(text(out)).toMatch(/an older request Your request: Done · This request: \$4\.10, 2 helpers .*add a login page Your request: Noted .*yes$/);
    expect(thread([])).not.toContain("data-fate");
  });
  test("B22: the New line stands before the message it names", () => {
    expect(text(thread([], { newAt: "m1" }))).toMatch(/add a login page New .*On it\./);
    expect(thread([])).not.toContain("chat-new");
  });
});

describe("C8: what a request cost", () => {
  test("about when shared, helpers only when there were some", () => {
    expect(requestCostText({ usd: 4.1, helpers: 2, about: false })).toBe("This request: $4.10, 2 helpers");
    expect(requestCostText({ usd: 4.1, helpers: 1, about: true })).toBe("This request: about $4.10, 1 helper");
    expect(requestCostText({ usd: 0.5, helpers: 0, about: false })).toBe("This request: $0.50");
  });
  test("on the open card; nothing when it cannot be told", () => {
    const j: Journey = { requestId: 1, title: "Add login", asked: "", askedAt: NOW, state: "working", steps: [], done: 0, total: 0, eta: null, waiting: [], events: [], updatedAt: NOW };
    expect(draw(<JourneyCard journeys={[{ ...j, cost: { usd: 4.1, helpers: 2, about: false } }]} hidePaths={false} defaultOpen />)).toContain("This request: $4.10, 2 helpers");
    expect(draw(<JourneyCard journeys={[j]} hidePaths={false} defaultOpen />)).not.toContain("This request");
  });
});

const budget = (level: BudgetLevel, spent: number, limit: number, own?: { spent: number; limit?: number }): BudgetState => ({
  level, spentTodayUsd: spent, limitTodayUsd: limit, at: new Date(NOW).toISOString(), perManager: { m1: { level, spentTodayUsd: own?.spent ?? spent, ...(own?.limit ? { limitTodayUsd: own.limit } : {}) } },
});

describe("S6: today's cost in the Overview's line", () => {
  const asOf = (ms: number) => `as of ${new Date(ms).getMinutes()}`;
  test("the budget page's number, with the limit only while one is set", () => {
    expect(todayLine(todayCost(budget("ok", 13.76, 20), true), NOW, asOf)).toBe("today $13.76 of $20.00");
    expect(todayLine(todayCost(budget("ok", 13.76, 20), false), NOW, asOf)).toBe("today $13.76");
  });
  test("an old count says from when; yesterday's is not today's", () => {
    const at = new Date(2026, 11, 23, 14, 2).getTime();
    const t = { usd: 13.76, at };
    expect(todayLine(t, at + TODAY_OLD_MS + 1, () => "as of 14:02")).toBe("today $13.76 as of 14:02");
    expect(todayLine(t, new Date(2026, 11, 24, 0, 1).getTime(), asOf)).toBeNull();
  });
  test("in the line; the chat's own total is one click away", () => {
    const session = { model: "claude-opus-5-6", usedPct: 10, costUsd: 2.5, today: { usd: 13.76, at: NOW } };
    const out = draw(<SessionLine session={session} />);
    expect(text(out.slice(0, out.indexOf("</summary>")))).toContain("Opus 5.6 · 90% memory left · today $13.76");
    expect(out.slice(0, out.indexOf("</summary>"))).not.toContain("$2.50");
    expect(text(draw(<SessionBody session={session} />))).toContain("$2.50");
  });
});

describe("S11 and S10: stopped by the spending limit", () => {
  const rec = (exit: object = {}): ManagerRecord => ({ id: "m1", status: "suspended", exit: { code: 0, signal: null, at: "2026-12-23T03:00:00.000Z", reason: "budget", problem: "interrupted", ...exit } }) as ManagerRecord;
  const ctl = (state: BudgetState, over: Partial<BudgetCtl> = {}): BudgetCtl => ({ state, busy: false, error: null, onOverride: noop, ...over });
  const strip = (p: object = {}) => <BudgetStrip manager={rec()} smart={{ budget: ctl(budget("paused", 20.1, 20)) }} readOnly={false} busy={false} onGoOn={noop} {...p} />;
  test("one message: why, until when, and the button that does what the budget page's does", () => {
    const out = text(draw(strip()));
    expect(out).toContain("Stopped: today's limit of $20.00 is used up ($20.10 spent). $5 more is enough and holds until midnight.");
    expect(out).toEndWith("+$5 for today");
    let added = 0;
    press(BudgetStrip({ ...strip().props, smart: { budget: ctl(budget("paused", 20.1, 20), { onOverride: () => added++ }) } }), "+$5 for today");
    expect(added).toBe(1);
  });
  test("one step is not always enough, and it says so", () => {
    expect(text(draw(strip({ smart: { budget: ctl(budget("paused", 8.52, 1)) } })))).toContain("$10 more is needed (press 2 times) and holds until midnight.");
    expect(text(draw(strip({ smart: { budget: ctl(budget("paused", 25, 20)) } })))).toContain("$10 more is needed"); // exactly at the limit still pauses
  });
  test("the chat's own limit by name; a weekly one offers the budget page, for $5 today would not end it", () => {
    expect(text(draw(strip({ smart: { budget: ctl(budget("paused", 6, 20, { spent: 6, limit: 5 })) } })))).toContain("this chat's limit for today of $5.00");
    const weekly = draw(strip({ smart: { budget: ctl(budget("paused", 6, 20)) } }));
    expect(text(weekly)).toBe("Stopped: the limit for 7 days is used up. Open budget");
    expect(weekly).toContain('href="#/settings/budget"');
  });
  test("a read-only page shows no +$5; a failed one says why", () => {
    expect(draw(strip({ readOnly: true }))).not.toContain("+$5");
    expect(draw(strip({ smart: { budget: ctl(budget("paused", 20.1, 20), { error: "The file is locked" }) } }))).toContain("The file is locked");
  });
  test("the pause over: Go on for work that was cut, his press only; nothing for a chat that was at rest", () => {
    let went = 0;
    const free = { manager: rec({ lifted: true }), smart: { extraTodayUsd: 5 }, onGoOn: () => went++ };
    expect(text(draw(strip(free)))).toBe("$5.00 more for today, until midnight. Claude was stopped in the middle of its work. Go on");
    expect(went).toBe(0);
    press(BudgetStrip({ ...strip(free).props }), "Go on");
    expect(went).toBe(1);
    expect(draw(strip({ manager: rec({ lifted: true, problem: undefined }) }))).toBe("");
    expect(draw(strip({ manager: rec({ reason: "reaped" }) }))).toBe("");
  });
});

describe("S9: will it be enough", () => {
  const resetsAt = new Date(NOW + 3 * 60 * MIN).toISOString();
  const at = (min: number, pct: number, over: Partial<UsageReading> = {}): UsageReading => ({ window: "five_hour", resetsAt, pct, at: NOW + min * MIN, ...over });
  test("warns only when it runs out before the reset, at the measured speed", () => {
    const fast = [at(-60, 40), at(-30, 55), at(0, 70)];
    expect(runsOutAt(fast, fast[2]!, NOW)).toBe(NOW + 60 * MIN);
    const slow = [at(-60, 40), at(-30, 42), at(0, 44)];
    expect(runsOutAt(slow, slow[2]!, NOW)).toBeNull();
  });
  test("silent with too few readings, too short a time, an old one, or another window's", () => {
    const quiet = (list: UsageReading[], now = NOW) => expect(runsOutAt(list, list.at(-1)!, now)).toBeNull();
    quiet([at(-60, 40), at(0, 70)]);
    quiet([at(-10, 40), at(-5, 55), at(0, 70)]);
    quiet([at(-60, 40), at(-30, 55), at(0, 70)], NOW + 45 * MIN);
    quiet([at(-60, 10, { resetsAt: "2026-01-01T00:00:00.000Z" }), at(-30, 55), at(0, 70)]);
  });
  test("days are not foretold from hours: a weekly limit only when it is hours away", () => {
    const week = { window: "seven_day", resetsAt: new Date(NOW + 5 * 24 * 60 * MIN).toISOString() };
    const list = [at(-60, 40, week), at(-30, 41, week), at(0, 42, week)];
    expect(runsOutAt(list, list[2]!, NOW)).toBeNull();
  });
  test("a reading needs a share, a reset and its own time; the same one is kept once", () => {
    expect(readingOf({ type: "rate_limit", window: "five_hour", usedPct: 40, resetsAt, at: NOW })).toEqual(at(0, 40));
    expect(readingOf({ type: "rate_limit", window: "five_hour", usedPct: 40, resetsAt })).toBeNull();
    expect(readingOf({ type: "rate_limit", window: "five_hour", resetsAt, at: NOW })).toBeNull();
    expect(addReading([at(-300, 1), at(0, 40)], at(0, 40))).toEqual([at(0, 40)]);
    expect(runsOutText(at(0, 70), NOW)).toMatch(/^At this speed your 5-hour usage limit runs out around \d\d:\d\d\. It resets at \d\d:\d\d\.$/);
  });
});

describe("B24, B25: the service is off", () => {
  test("one bar with Start; nothing while it runs or is still being asked", () => {
    expect(text(draw(<HostDownBar host="down" canStart />))).toBe("Claude is not running. What you type stays here. Start");
    expect(text(draw(<HostDownBar host="stopped" canStart />))).toContain("because you stopped it");
    expect(draw(<HostDownBar host="down" canStart={false} />)).not.toContain("<button");
    for (const host of ["up", "checking", "error"] as const) expect(draw(<HostDownBar host={host} canStart />)).toBe("");
  });
});

describe("sending while the service is off", () => {
  const send = async (answer: string) => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "send.off.probe.ts"), answer], { stdout: "pipe", stderr: "inherit" });
    return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!) as { ok: boolean; back: unknown; errors: string[] };
  };
  test("the message is handed back with its picture, and no socket path is shown", async () => {
    expect(await send("off")).toEqual({ ok: false, back: { text: "rapikan halaman", images: [{ id: "p1", name: "a.png" }], uuid: expect.any(String) }, errors: [] });
  });
  test("any other refusal stays in the chat with its reason, as before", async () => {
    expect(await send("refused")).toEqual({ ok: false, back: null, errors: ["budget paused for today"] });
  });
  test("the full card keeps the server's own words under Details", () => {
    const h = draw(<HostDownCard cause="connect ENOENT /x/host.sock" canStart onStarted={noop} />);
    expect(text(h.slice(0, h.indexOf("<details")))).not.toContain("ENOENT");
    expect(h.slice(h.indexOf("<details"))).toContain("ENOENT");
  });
});

describe("B26: work that is silent for too long", () => {
  const w = (over: Partial<WorkerView>): WorkerView => ({ taskId: "t1", agentId: "a1", type: "coder", description: "Fix the bug", status: "running", by: null, startedAt: "x", lastTool: null, unsafe: false, transcriptPath: null, toolUseId: "tu", ...over });
  const line = (workers: WorkerView[], readOnly = false) => draw(<SilentLine managerId="m1" workers={workers} pool={[]} hidePaths={false} readOnly={readOnly} onAsk={noop} onWorkers={noop} />);
  test("the watchdog's word, not ours: only a running helper it calls stalled, the longest first", () => {
    expect(silentWorkers([w({}), w({ taskId: "p", stalled: true, status: "paused" }), w({ taskId: "a", stalled: true, idleMin: 6 }), w({ taskId: "b", stalled: true, idleMin: 12 })]).map((x) => x.taskId)).toEqual(["b", "a"]);
    expect(line([w({ idleMin: 40 })])).toBe("");
  });
  test("one line with the two buttons; none on a read-only page", () => {
    const out = text(line([w({ stalled: true, idleMin: 12 }), w({ taskId: "t2", stalled: true, idleMin: 6 })]));
    expect(out).toContain("Cody has been quiet for 12 min: Fix the bug · 1 other too");
    expect(out).toEndWith("Ask how it goes Stop");
    expect(line([w({ stalled: true })], true)).not.toContain("<button");
  });
});

describe("B22: where New stands", () => {
  const m = (id: string, role: string, t: string) => ({ id, role, text: t });
  const own = (x: { text: string }) => !x.text.startsWith("<note>");
  const mark = (t: string) => answerFor([m("x", "assistant", t)], [], false)!.mark;
  const chat = [m("q1", "user", "hi"), m("a1", "assistant", "First."), m("n1", "user", "<note>"), m("w", "assistant", "Looking."), m("a2", "assistant", "Second."), m("n2", "user", "<note>"), m("a3", "assistant", "Third.")];
  test("before the first answer he has not read, the last words of its turn", () => {
    expect(firstUnread(chat, mark("First."), own)).toBe("a2");
    expect(firstUnread(chat, mark("Second."), own)).toBe("a3");
    expect(firstUnread(chat, mark("Third."), own)).toBeNull();
  });
  test("never above his own last message; nothing when nothing is known of his reading", () => {
    expect(firstUnread([m("a0", "assistant", "Old."), ...chat], mark("Older still."), own)).toBe("a1");
    expect(firstUnread(chat, null, own)).toBeNull();
    expect(firstUnread([], mark("x"), own)).toBeNull();
  });
});

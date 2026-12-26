import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionKpis, SessionLine } from "../src/web/components/session.summary.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { LiveSession, SessionRow, TimelineItem } from "../src/server/dashboard.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { OtherRow } from "../src/web/components/managers.others.tsx";
import { liveLine, sessionSentence } from "../src/web/lib/session.sentence.ts";

afterEach(() => setCurrentLang("en"));

const NOW = Date.parse("2026-12-26T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const session = (used: number) => ({ id: "s1", context_used: used, context_window: 100, last_ts: ago(1) }) as unknown as LiveSession;
const board = (over: object = {}) => ({ line: "", step: null, done: 4, total: 7, stalled: false, debt: 0, card: null, ...over });
const chat = (over: object = {}) => ({ id: "s1", name: "Fix login", agent: "manager", cwd: "/a/b", status: "waiting", createdAt: ago(60), lastEventAt: ago(1), ...over }) as unknown as ManagerRow;
const OUTSIDE = { sessionId: "s1" } as unknown as OtherRow;

describe("liveLine", () => {
  test("a chat that waits for him comes before nearly full", () => {
    const m = chat({ status: "needs_you", waitingOn: { kind: "owner", what: "question", since: ago(5) } });
    const line = liveLine(session(95), m, undefined, NOW);
    expect(line).toMatchObject({ rule: 1, level: "warn", primary: false });
    expect(line!.text).toStartWith("Waits for your answer since ");
  });

  test("a nearly full dashboard chat says only that", () => {
    expect(liveLine(session(90), chat(), undefined, NOW)).toEqual({ rule: 2, text: "Memory nearly full. Claude may soon shorten the earlier chat.", level: "warn", primary: false });
  });

  test("a nearly full terminal session makes Continue the thing to press, in both languages", () => {
    expect(liveLine(session(92), undefined, OUTSIDE, NOW)).toEqual({ rule: 3, text: "Memory nearly full. Claude may soon shorten the earlier chat.", level: "warn", primary: true });
    setCurrentLang("id");
    expect(liveLine(session(92), undefined, OUTSIDE, NOW)!.text).toBe("Ingatan hampir penuh. Claude mungkin segera meringkas obrolan awal.");
    expect(liveLine(session(92), undefined, undefined, NOW)!.primary).toBe(false);
  });

  test("a working or idle-with-steps chat shows the manager sentence", () => {
    expect(liveLine(session(10), chat({ status: "working", board: board() }), undefined, NOW)).toMatchObject({ rule: 4, text: "Working, 4 of 7 done" });
    expect(liveLine(session(10), chat({ board: board({ step: "T-2 Write tests" }) }), undefined, NOW)).toMatchObject({ rule: 4, text: 'Idle; next is "Write tests", 4 of 7 done' });
  });

  test("nothing matches: no line", () => {
    expect(liveLine(session(89), undefined, OUTSIDE, NOW)).toBeNull();
    expect(liveLine(session(10), chat(), undefined, NOW)).toBeNull();
  });
});

test("the page's line: a skeleton while loading, nothing without facts, the chat link for a dashboard chat", () => {
  const draw = (text: string, loading: boolean, chatHref?: string) => renderToStaticMarkup(createElement(SessionLine, { text, loading, chatHref }));
  expect(draw("", true)).toContain('aria-busy="true"');
  expect(draw("", false, "#/managers/s1")).toBe("");
  expect(draw("Still working.", false, "#/managers/s1")).toContain('href="#/managers/s1"');
  expect(draw("Still working.", false)).not.toContain("<a ");
});

test("a chat where nothing ran says so in both languages", () => {
  const session = { input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0, requests: 0, agents: 0 } as unknown as SessionRow;
  const draw = () => renderToStaticMarkup(createElement(SessionKpis, { session, compactions: 0, context: null }));
  expect(draw()).toContain("Nothing has run in this chat yet.");
  setCurrentLang("id");
  expect(draw()).toContain("Belum ada yang berjalan di chat ini.");
});

const prompt = (source: string | null, text: string | null) => ({ source, text }) as unknown as TimelineItem;
const answer = (stop_reason: string | null, agent_id: string | null = null) => ({ ts: ago(3), stop_reason, agent_id });
const say = (over: Partial<Parameters<typeof sessionSentence>[0]>) => sessionSentence({ prompts: undefined, last: undefined, lastTs: ago(30), now: NOW, hidePaths: false, ...over });

describe("sessionSentence", () => {
  const mine = [prompt("human", "make the login remember me")];

  test("says what was asked, how it ended and what is left, in both languages", () => {
    const m = chat({ board: board({ state: { asks: 1 } }) });
    expect(say({ prompts: mine, last: answer("end_turn"), manager: m })).toBe('Asked: "make the login remember me". Claude finished its answer 3m ago. 4 of 7 done, 1 question open.');
    setCurrentLang("id");
    expect(say({ prompts: mine, last: answer("end_turn"), manager: m })).toBe('Diminta: "make the login remember me". Claude selesai menjawab 3 mnt lalu. 4 dari 7 selesai, 1 pertanyaan terbuka.');
  });

  test("a quote that ends its own sentence gets no second full stop, in both languages", () => {
    for (const end of [".", "!", "?", "…"]) {
      const prompts = [prompt("human", `add a test for it${end}`)];
      setCurrentLang("en");
      expect(say({ prompts, last: answer("end_turn") })).toBe(`Asked: "add a test for it${end}" Claude finished its answer 3m ago.`);
      setCurrentLang("id");
      expect(say({ prompts })).toBe(`Diminta: "add a test for it${end}"`);
    }
  });

  test("a cut step on an ended session, and a live one still working", () => {
    expect(say({ last: answer("tool_use") })).toBe("It stopped in the middle of a step.");
    expect(say({ last: answer("tool_use"), lastTs: ago(1) })).toBe("Still working.");
    expect(say({ last: answer("end_turn", "agent-1"), lastTs: ago(1) })).toBe("Still working.");
    expect(say({ last: answer("max_tokens"), lastTs: ago(1) })).toBe("");
    expect(say({ last: answer("end_turn", "agent-1") })).toBe("");
  });

  test("a prompt newer than the newest answer leaves that answer's outcome out", () => {
    const at = (min: number, text: string | null = "add a logout") => ({ source: "human", text, ts: ago(min) }) as unknown as TimelineItem;
    expect(say({ prompts: [at(1)], last: answer("end_turn") })).toBe('Asked: "add a logout".');
    expect(say({ prompts: [at(1, null)], last: answer("end_turn") })).toBe("");
    expect(say({ prompts: [at(5)], last: answer("end_turn") })).toBe('Asked: "add a logout". Claude finished its answer 3m ago.');
  });

  test("a prompt the app may have written is never shown as his", () => {
    for (const source of ["sdk", "system", "queued", null]) expect(say({ prompts: [prompt(source, "do this")] })).toBe("");
    // A newer prompt of unknown origin hides an older one of his: it would no longer be the last ask.
    expect(say({ prompts: [...mine, prompt("sdk", "go on")] })).toBe("");
    expect(say({ prompts: [prompt("human", "[claude-manager] Reminder R-1 is due: x")] })).toBe("");
    expect(say({ prompts: [prompt("human", "<bash-stdout>ok</bash-stdout>")] })).toBe("");
  });

  test("app notes, task notices and unstored text do not hide what he asked", () => {
    const rest = [prompt("task-notification", "<task>done</task>"), prompt("sdk", "[claude-manager] Job x"), prompt("human", null)];
    expect(say({ prompts: [...mine, ...rest] })).toBe('Asked: "make the login remember me".');
  });

  test("a long ask is cut and privacy mode hides paths, unknown counting as on", () => {
    expect(say({ prompts: [prompt("typed", "a".repeat(200))] })).toBe(`Asked: "${"a".repeat(120)}…"`);
    const path = [prompt("human", "read /Users/dev/code/shop/a.ts")];
    for (const hidePaths of [true, undefined]) expect(say({ prompts: path, hidePaths })).toBe('Asked: "read …/a.ts".');
  });

  test("a failed read drops only its part; all missing leaves nothing", () => {
    expect(say({ last: answer("end_turn") })).toBe("Claude finished its answer 3m ago.");
    expect(say({ prompts: mine })).toBe('Asked: "make the login remember me".');
    expect(say({ manager: chat({ board: board() }) })).toBe("4 of 7 done.");
    expect(say({})).toBe("");
  });
});

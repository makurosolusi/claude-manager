import { afterEach, describe, expect, test } from "bun:test";
import type { BoardSummary } from "../src/board/board.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { fmtTime } from "../src/web/lib/format.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { managerSentence, sentenceMore, unsaidReason } from "../src/web/lib/managers.sentence.ts";
import { unifiedRows, type UnifiedRow } from "../src/web/lib/managers.unified.ts";
import { clockAt } from "../src/web/lib/workspace.dock.read.ts";

afterEach(() => setCurrentLang("en"));

const NOW = Date.parse("2026-11-28T10:30:00Z");
const LAST = "2026-11-28T10:07:00.000Z";
const SINCE = "2026-11-28T09:10:00.000Z";

const board = (over: Partial<BoardSummary> = {}): BoardSummary => ({ line: "", step: null, done: 0, total: 0, stalled: false, debt: 0, card: null, ...over });
const row = (over: Partial<ManagerRow> = {}): UnifiedRow => {
  const m: ManagerRow = {
    id: "shop", cwd: "/Users/dev/code/shop", projectKey: "shop", brainKey: "shop", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
    createdAt: "2026-11-28T09:00:00.000Z", lastEventAt: LAST, pid: null, exit: null, restarts: [], ...over,
  };
  const r = unifiedRows({ managers: [m], others: [], now: NOW, home: "/Users/dev" });
  return (r.running[0] ?? r.saved[0])!;
};
const ended = (reason: NonNullable<ManagerRow["exit"]>["reason"]) => ({ code: null, signal: null, reason, at: LAST });
const HELPER = { name: "coder", role: "coder", task: "Fix checkout", startedAt: SINCE };
const both = (r: () => UnifiedRow) => (["en", "id"] as const).map((lang) => {
  setCurrentLang(lang);
  return managerSentence(r(), NOW);
});
const texts = (r: () => UnifiedRow) => both(r).map((s) => s.text);

const asking = { status: "needs_you", waitingOn: { kind: "owner", what: "question", tool: "AskUserQuestion", since: SINCE } } as const;
const open = board({ step: "T-4 Write tests", done: 3, total: 7 });

describe("one sentence per rule, in both languages", () => {
  test("1: a failure says the row's own reason", () => {
    const r = () => row({ status: "exited", exit: ended("missing-transcript") });
    expect(both(r).map((s) => [s.rule, s.level])).toEqual([["failed", "bad"], ["failed", "bad"]]);
    expect(texts(r)).toEqual(["Crashed · Transcript missing", "Berhenti karena error · Transkrip hilang"]);
  });

  test("2: waits for an answer or an approval, since when", () => {
    const at = clockAt(Date.parse(SINCE));
    expect(both(() => row(asking))[0]).toMatchObject({ rule: "waits", level: "warn" });
    expect(texts(() => row(asking))).toEqual([`Waits for your answer since ${at}`, `Menunggu jawaban Anda sejak ${at}`]);
    const approval = () => row({ status: "needs_you", waitingOn: { kind: "owner", what: "tool", tool: "Bash", since: SINCE } });
    expect(texts(approval)[0]).toBe(`Waits for your approval (Bash) since ${clockAt(Date.parse(SINCE))}`);
  });

  test("3: stuck, with the minutes only where they are known", () => {
    expect(texts(() => row({ status: "stuck" }))).toEqual(["Stuck, no progress for 23 min", "Macet, tidak ada kemajuan 23 mnt"]);
    expect(texts(() => row({ status: "working", board: board({ stalled: true, step: "T-4 Export CSV" }) }))).toEqual(["Stuck, no progress", "Macet, tidak ada kemajuan"]);
  });

  test("4: working, with progress and helpers but no step name", () => {
    const r = () => row({ status: "working", workers: 2, board: open });
    expect(both(r)[0]).toMatchObject({ rule: "working", level: "good" });
    expect(texts(r)).toEqual(["Working, 3 of 7 done, 2 helpers", "Bekerja, 3 dari 7 selesai, 2 helper"]);
  });

  test("5: paused or stopped keeps the waiting words", () => {
    const r = () => row({ status: "suspended", exit: ended("budget") });
    expect(both(r)[0]).toMatchObject({ rule: "resting", level: "warn" });
    const at = clockAt(Date.parse(LAST));
    expect(texts(r)).toEqual([`Paused · Daily budget reached · since ${at}`, `Dijeda · Anggaran harian tercapai · sejak ${at}`]);
  });

  test("6: idle with open steps names the next one without its id", () => {
    const r = () => row({ board: open });
    expect(both(r)[0]!.rule).toBe("next");
    expect(texts(r)).toEqual(['Idle; next is "Write tests", 3 of 7 done', 'Menganggur; berikutnya "Write tests", 3 dari 7 selesai']);
  });

  test("7: finished with debt", () => {
    const r = () => row({ board: board({ done: 2, total: 2, debt: 2, card: "done" }) });
    expect(both(r)[0]!.rule).toBe("debt");
    expect(texts(r)).toEqual(["Finished; 2 things left to settle", "Selesai; 2 hal belum dibereskan"]);
  });

  test("8: otherwise ready since", () => {
    const at = clockAt(Date.parse(LAST));
    expect(both(() => row())[0]!.rule).toBe("ready");
    expect(texts(() => row())).toEqual([`Ready since ${at}`, `Siap sejak ${at}`]);
  });
});

test("a time from an earlier day says the day too", () => {
  const later = NOW + 3 * 86_400_000;
  const say = (r: UnifiedRow) => managerSentence(r, later).text;
  expect(say(row())).toBe(`Ready since ${fmtTime(LAST, later)}`);
  expect(say(row(asking))).toBe(`Waits for your answer since ${fmtTime(SINCE, later)}`);
  expect(say(row())).toContain("Nov 28");
});

describe("missing parts are left out", () => {
  test("no count, no helpers, no step", () => {
    expect(texts(() => row({ status: "working" }))[0]).toBe("Working");
    expect(texts(() => row({ board: board({ total: 3 }) }))[0]).toBe("Idle, 0 of 3 done");
    expect(texts(() => row({ status: "needs_you" }))[0]).toBe("Waits for your answer");
  });

  test("an open card or no debt is not 'finished'", () => {
    expect(managerSentence(row({ board: board({ debt: 2, card: "open" }) }), NOW).rule).toBe("ready");
    expect(managerSentence(row({ board: board({ card: "done" }) }), NOW).rule).toBe("ready");
  });
});

describe("priority when two rules match", () => {
  test("the earlier rule wins", () => {
    expect(managerSentence(row({ status: "exited", exit: ended("crash"), board: open }), NOW).rule).toBe("failed");
    expect(managerSentence(row({ ...asking, board: board({ stalled: true }) }), NOW).rule).toBe("waits");
    expect(managerSentence(row({ status: "working", board: board({ stalled: true }) }), NOW).rule).toBe("stuck");
    expect(managerSentence(row({ workers: 1, board: open }), NOW).rule).toBe("working");
    expect(managerSentence(row({ status: "suspended", board: open }), NOW).rule).toBe("resting");
  });
});

describe("nothing the row showed gets lost", () => {
  test("helper names stay beside the working sentence, the generic ready line does not", () => {
    const waiting = row({ workers: 1, waitingOn: { kind: "workers", workers: [HELPER] } });
    expect(unsaidReason(waiting, managerSentence(waiting, NOW).rule)).toContain("coder");
    expect(unsaidReason(row(), "ready")).toBe("");
  });

  test("the hover carries debt and the closing card", () => {
    const r = row({ status: "working", board: board({ debt: 1, card: "open" }) });
    expect(sentenceMore(r, "working")).toBe("1 thing left to settle · Last card: still open");
  });
});

describe("privacy mode", () => {
  const r = () => row({ board: board({ step: "T-1 Fix /Users/dev/code/shop/cart.ts", total: 1 }) });
  test("paths are cut to their last part, also while the setting is unread", () => {
    for (const hide of [true, undefined]) expect(managerSentence(r(), NOW, hide).text).toContain('next is "Fix …/cart.ts"');
    expect(managerSentence(r(), NOW, false).text).toContain("/Users/dev/code/shop/cart.ts");
  });
});

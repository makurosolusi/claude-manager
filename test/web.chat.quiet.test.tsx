import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { BROKE_OFF } from "../src/host/connection.goon.ts";
import { cutNote } from "../src/host/crash.cut.ts";
import { driveWakeText } from "../src/host/drive.rules.ts";
import { GO_ON } from "../src/host/host.condense.turns.ts";
import { LEFT_OUT_HEAD } from "../src/host/host.condenser.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { turnMessages } from "../src/managers/turn.parts.ts";
import { nudgeNote } from "../src/tasks/tasks.inbox.ts";
import { QuietNote } from "../src/web/components/chat.quiet.note.tsx";
import { isForManager, quietLine, quietRuns } from "../src/web/lib/chat.system.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const task = (id: number, title = "Menu; [todo] and more") => ({ id, title, status: "todo" });
const DRIVE = driveWakeText([task(1), task(2), task(3)] as never);
const NUDGE = nudgeNote([{ id: 7, text: "Fix the menu" }, { id: 8, text: "And the footer" }] as never);
const CUT = cutNote({ reason: "budget" } as never);

let restore = () => {};
beforeAll(() => { restore = installTinyDom(); });
// React finishes its work a tick later; the page must still be there then.
afterAll(async () => { await Bun.sleep(20); restore(); });

describe("the quiet line for a note only for the manager", () => {
  test("Drive's count is the one in its first sentence, never one from a title; an older note is counted by its tags", () => {
    const item = (id: number, status: string) => ({ ...task(id, "ended with 99 open tasks"), status });
    expect(quietLine([driveWakeText([item(1, "blocked"), { ...item(2, "review"), finished: true }] as never, false, [item(3, "backlog")] as never)]))
      .toBe("Continued by itself: 3 tasks are still open");
    expect(quietLine([driveWakeText([], false, Array.from({ length: 15 }, (_, i) => item(i, "backlog")) as never)])).toBe("Continued by itself: 15 tasks are still open");
    const older = "[claude-manager] Drive (app reminder, not an owner order): your turn ended with open tasks and nothing running. Next: T-1 ended with 99 open tasks [todo]; T-2 Menu [in progress]. Continue with the first.";
    expect(isForManager({ role: "user", text: older })).toBe(true);
    expect(quietLine([older])).toBe("Continued by itself: 2 tasks are still open");
  });

  test("each kind says why, with a count only when the note holds it", () => {
    const lines = (notes: string[]) => notes.map((n) => quietLine([n]));
    const notes = [DRIVE, driveWakeText([1, 2, 3, 4, 5, 6, 7].map((i) => task(i, "Menu")) as never), NUDGE, BROKE_OFF, GO_ON, `${LEFT_OUT_HEAD} T-1 Menu`, CUT];
    expect(lines(notes)).toEqual([
      "Continued by itself: 3 tasks are still open", "Continued by itself: 7 tasks are still open", "Noting 2 requests of yours", "Continued a turn that broke off",
      "Continued a turn that broke off", "Continued after tidying this chat's memory", "Continued after a step was cut off",
    ]);
    setCurrentLang("id");
    try {
      expect(lines([DRIVE, NUDGE, BROKE_OFF])).toEqual(["Melanjutkan sendiri: masih ada 3 tugas terbuka", "Mencatat 2 permintaan Anda", "Melanjutkan giliran yang terputus"]);
    } finally {
      setCurrentLang("en");
    }
  });

  test("notes in a row fold into one line with a count; anything between keeps them apart", () => {
    const messages = [DRIVE, NUDGE, "hello", BROKE_OFF].map((text, i) => ({ id: `m${i}`, role: "user", text }));
    const { at, skip } = quietRuns(messages);
    expect([...at]).toEqual([["m0", [DRIVE, NUDGE]], ["m3", [BROKE_OFF]]]);
    expect([...skip]).toEqual(["m1"]);
    expect(quietLine(at.get("m0")!)).toBe("Noting 2 requests of yours (2×)");
  });

  test("the owner's own message is never treated as a note", () => {
    const his = { id: "h", role: "user", text: DRIVE, own: true as const };
    expect(isForManager(his)).toBe(false);
    expect(quietRuns([his]).at.size).toBe(0);
  });

  test("a note ahead of his message comes apart from it, and only his words stay his", () => {
    const text = `${NUDGE}\n\n${BROKE_OFF}\n\nPaint it blue`;
    const out = turnMessages({ id: "u", text }, { len: text.length, at: text.indexOf("Paint"), his: true });
    expect(out).toEqual([{ id: "u:auto0", text: NUDGE }, { id: "u:auto1", text: BROKE_OFF }, { id: "u", text: "Paint it blue", own: true }]);
  });

  test("a click unfolds the exact text and a second one folds it", () => {
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(<QuietNote notes={[DRIVE]} />));
    expect(box.textContent).toBe(quietLine([DRIVE]));
    flushSync(() => press(box, quietLine([DRIVE])));
    expect(box.textContent).toBe(quietLine([DRIVE]) + DRIVE);
    flushSync(() => press(box, quietLine([DRIVE])));
    expect(box.textContent).toBe(quietLine([DRIVE]));
    flushSync(() => root.unmount());
  });
});

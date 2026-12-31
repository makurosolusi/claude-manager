import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { clearDesktopNote, readDesktopNote, writeDesktopNote } from "../src/desktop/desktop.note.ts";
import type { DesktopNote } from "../src/desktop/desktop.types.ts";
import { askTitle } from "../src/server/desktop.say.ts";
import { startNeeds } from "../src/needs/needs.host.ts";
import type { NeedsView } from "../src/needs/needs.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { NEED_SAY } from "../src/web/lib/host.say.ts";
import { useTempHome } from "./test.home.ts";

// The note Desktop leaves for "Needs you": written whole and private, and nothing wrong with the file ever breaks the list.

const home = useTempHome();
let db: Database;
beforeEach(() => void (db = openTasksDb(join(home.home, "tasks.db"))));

const path = () => join(appDir(), "desktop", "note.json");
const ask: DesktopNote = { kind: "ask", id: "q1", agent: { id: "s1", name: "Max" }, verb: "click", name: "Send", app: "Mail", at: 10 };
const raw = (text: string) => {
  mkdirSync(dirname(path()), { recursive: true });
  writeFileSync(path(), text);
};
function rig() {
  const needs = startNeeds({
    db, managers: () => [{ id: "m1", sessionId: "s1", agent: "manager" }], approvals: () => [], state: () => undefined,
    finish: { asks: () => ({ items: [], complete: true }), closed: () => [] }, emit: () => {}, log: () => {}, later: () => {},
  });
  const list = async () => {
    await needs.tick();
    return (await needs.view()).items.filter((i) => i.kind === "desktop") as NeedsView["items"];
  };
  return { needs, list };
}

describe("the note file", () => {
  test("written private and read back; written again it replaces; cleared it is gone", () => {
    expect(readDesktopNote()).toBeNull();
    writeDesktopNote(ask);
    expect([statSync(path()).mode & 0o777, statSync(dirname(path())).mode & 0o777]).toEqual([0o600, 0o700]);
    expect(readDesktopNote()).toEqual(ask);
    writeDesktopNote({ ...ask, id: "q2" });
    expect(readDesktopNote()?.id).toBe("q2");
    clearDesktopNote();
    clearDesktopNote();
    expect(readDesktopNote()).toBeNull();
  });

  test.each(["fill", "hover", "draw"] as const)("a question about %s is read back", (verb) => {
    writeDesktopNote({ ...ask, verb });
    expect(readDesktopNote()).toEqual({ ...ask, verb });
  });

  test("what a press leads to is read back, and Needs you asks by it", async () => {
    writeDesktopNote({ ...ask, name: "", app: "Telegram", leads: "send" });
    expect(readDesktopNote()?.leads).toBe("send");
    const [item] = await rig().list();
    expect(item!.detail).toBe("Send in Telegram?");
    expect(item!.say!.facts).toMatchObject({ leads: "send" });
    expect(NEED_SAY("id")["desktop-click"]!(item!.say!.facts as never)).toMatchObject({ detail: "Kirim di Telegram?" });
    writeDesktopNote({ ...ask, name: "shell", app: "Terminal", leads: "program" });
    expect((await rig().list())[0]!.detail).toBe("Quit Terminal?");
  });

  test("empty, half-written, foreign or oversized is no note", () => {
    const bad = [
      "", "{", JSON.stringify(ask).slice(0, 30), "null", "[]", '"ask"', "{}",
      ...[{ kind: "other" }, { id: 1 }, { name: null }, { app: undefined }, { agent: "Max" }, { agent: { id: "s1" } }, { verb: "shout" }, { verb: undefined }, { at: "now" }, { leads: "boom" }, { leads: null }]
        .map((o) => JSON.stringify({ ...ask, ...o })),
      JSON.stringify({ ...ask, name: "x".repeat(70_000) }),
    ];
    for (const text of bad) {
      raw(text);
      expect([text.slice(0, 60), readDesktopNote()]).toEqual([text.slice(0, 60), null]);
    }
  });
});

describe("Needs you", () => {
  test("an open question shows with its chat, in the host's words as the page says them, and leaves with the note", async () => {
    const r = rig();
    writeDesktopNote(ask);
    const [item, ...more] = await r.list();
    expect(more).toEqual([]);
    expect(item).toMatchObject({ key: "desktop:q1", managerId: "m1", at: 10, canSnooze: false, tone: "warning", title: "Max asks about this Mac", detail: 'Click "Send" in Mail?', say: { code: "desktop-click", facts: { agent: "Max", verb: "click", name: "Send", app: "Mail" } } });
    expect(NEED_SAY("en")["desktop-click"]!(item!.say!.facts as never)).toEqual({ title: item!.title, detail: item!.detail! });
    for (const until of ["tonight", "dismiss"] as const) expect(() => r.needs.handlers["needs.snooze"]!({ keys: ["desktop:q1"], until, by: "owner:loopback" }, {} as never)).toThrow("not possible");
    clearDesktopNote();
    expect(await r.list()).toEqual([]);
  });

  test("every verb reads as on the page", async () => {
    const r = rig();
    for (const verb of ["click", "drag", "scroll", "type", "key", null] as const) {
      writeDesktopNote({ ...ask, verb, agent: null });
      const [item] = await r.list();
      expect(item!.managerId).toBeNull();
      expect(NEED_SAY("en")["desktop-click"]!(item!.say!.facts as never)).toEqual({ title: item!.title, detail: item!.detail! });
    }
  });

  test("filling, pointing and drawing are asked in the card's words", async () => {
    const r = rig();
    for (const verb of ["fill", "hover", "draw"] as const) {
      writeDesktopNote({ ...ask, verb });
      const [item] = await r.list();
      expect(item!.detail).toBe(askTitle({ verb, name: "Send", app: "Mail" }, "en"));
      for (const lang of ["en", "id"] as const) {
        expect(NEED_SAY(lang)["desktop-click"]!(item!.say!.facts as never)).toMatchObject({ detail: askTitle({ verb, name: "Send", app: "Mail" }, lang) });
      }
    }
  });

  test("a name that is empty or only repeats the app's is left out, on the host as on the page", async () => {
    const r = rig();
    const cases = [
      ["type", "Terminal", "Terminal", "Type in Terminal?"],
      ["click", "", "Mail", "Click in Mail?"],
      [null, "Terminal", "Terminal", "Use in Terminal?"],
      ["key", " terminal ", "Terminal", "Press in Terminal?"],
      ["fill", "", "Mail", "Type in Mail?"],
      ["hover", "", "Mail", "Point in Mail?"],
      ["draw", "", "Mail", "Draw in Mail?"],
      ["window", "Terminal", "Terminal", "Close a window in Terminal?"],
      ["file", "Safari", "Safari", "Use a file in Safari?"],
      ["click", "Send", "Mail", 'Click "Send" in Mail?'],
    ] as const;
    for (const [verb, name, app, detail] of cases) {
      writeDesktopNote({ ...ask, verb, name, app });
      const [item] = await r.list();
      expect(item!.detail).toBe(detail);
      expect(NEED_SAY("en")["desktop-click"]!(item!.say!.facts as never)).toEqual({ title: item!.title, detail });
      if (verb) expect(NEED_SAY("id")["desktop-click"]!(item!.say!.facts as never)).toMatchObject({ detail: askTitle({ verb, name, app }, "id") });
    }
  });

  test("a lost permission, known or not", async () => {
    const r = rig();
    for (const which of ["ax", "screen", "camera", "constructor"]) {
      writeDesktopNote({ kind: "grant", id: "g1", agent: null, verb: null, name: which, app: "", at: 1 });
      const [item] = await r.list();
      expect(item!.say).toEqual({ code: "desktop-grant", facts: { which } });
      expect({ title: item!.title, detail: item!.detail }).toEqual({ detail: undefined, ...NEED_SAY("en")["desktop-grant"]!(item!.say!.facts as never) });
    }
  });

  test("a very long name is trimmed to one line; a broken file is no item and no error", async () => {
    const r = rig();
    writeDesktopNote({ ...ask, name: `a\n${"x".repeat(5000)}`, app: "y".repeat(5000), agent: { id: "s1", name: "z".repeat(5000) } });
    const [item] = await r.list();
    expect(item!.detail).not.toContain("\n");
    expect(item!.detail!.length).toBeLessThan(500);
    expect(item!.title.length).toBeLessThan(300);
    raw("{half");
    expect(await r.list()).toEqual([]);
    expect((await r.needs.view()).partial).not.toContain("desktop");
  });
});

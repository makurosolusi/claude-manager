// QC 27 (T-1053): what a tester found while using the workspace page as the owner. The assertions are the behaviour the owner expects.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { takeoverTurn } from "../src/host/host.brain.inject.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { lastSentence } from "../src/search/search.line.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { getTask, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TasksVerbs } from "../src/tasks/tasks.verbs.types.ts";
import { SystemMessage } from "../src/web/components/chat.system.tsx";
import { underDialog } from "../src/web/components/command.palette.tsx";
import { SessionLine } from "../src/web/components/workspace.dock.session.tsx";
import { FLOAT_LABEL } from "../src/web/lib/workspace.floats.ts";
import { chatTitle } from "../src/web/lib/workspace.use.ts";
import { fakeReg } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

// "Needs you" lists every open task whose assignee is "owner" and has no open question (needs.host.ts `parked`).
// After "Send back" the task went to In progress but stayed on him, so the card stayed in "Needs you" as if nothing happened.
test("a request he sent back no longer waits for him", () => {
  const d = mkdtempSync(join(tmpdir(), "qc27-"));
  dirs.push(d);
  const t = startTasks({ reg: fakeReg([]), log: () => undefined, budgetPaused: () => false, dbPath: join(d, "tasks.db"), now: () => 1000, everyMs: 3_600_000 });
  t.dispose();
  const { task } = upsertTask(t.db!, { project: "-tmp-proj", cwd: "/tmp/proj", title: "new colours", source: "owner", kind: "request", status: "review", assigneeName: "owner" }, "host", 1000);
  const status = t.handlers["tasks.status"] as (a: TasksVerbs["tasks.status"]["args"], c: unknown) => unknown;
  status({ id: task.id, status: "in_progress", from: "review", by: "owner:loopback" }, {});
  expect(getTask(t.db!, task.id)!.assigneeName).not.toBe("owner");
});

// The Overview's first line read "memory 90%": that is what is LEFT, and reads like "90% full".
test("the memory number says it is what is left", () => {
  const html = renderToStaticMarkup(createElement(SessionLine, { session: { model: "claude-opus-4-7", usedPct: 10, costUsd: 0.42 } }));
  const line = html.slice(0, html.indexOf("</summary>")).replace(/<[^>]+>/g, "");
  expect(line).toMatch(/90% (memory )?(left|free)|(left|free)[^·]*90%/);
});

describe("a chat that takes over", () => {
  const old = { id: "e670070f-0000-4333-8444-555555555555", cwd: "/p/shop", brainKey: "-p-shop", transcriptPath: null } as unknown as ManagerRecord;
  const card = (text: string) => plain(renderToStaticMarkup(createElement(SystemMessage, { text, role: "user" })));
  test("the hand-over tells the manager why: the memory was nearly full, or really unavailable", () => {
    const full = takeoverTurn(old, "full").text;
    expect(full).toStartWith("[claude-manager] You are taking over as manager of shop; the owner goes on here because the memory of the previous chat was nearly full.");
    expect(full).not.toContain("unavailable");
    expect(takeoverTurn(old, "lost").text).toStartWith("[claude-manager] You are taking over as manager of shop; the previous session e670070f is unavailable.");
  });
  test("he reads one plain line; the long text waits behind Details", () => {
    for (const why of ["full", "lost"] as const) {
      const shown = card(takeoverTurn(old, why).text);
      const before = shown.slice(0, shown.indexOf(" Details "));
      expect(before).toStartWith("This chat took over from the last one.");
      expect(before).not.toContain("unavailable");
      expect(before).not.toContain("Take over from");
    }
  });
});

test("a chat that began with \"lanjut\" has the sidebar's title everywhere; a name he gave wins", () => {
  const chat = { cwd: "/p/shop", createdAt: "2026-12-23T08:00:00Z", title: "lanjut", board: { step: "T-7 Tidy the settings page" } };
  expect(chatTitle(chat)).toBe("Tidy the settings page");
  expect(chatTitle({ ...chat, name: "lanjut" })).toBe("lanjut");
  expect(chatTitle({ ...chat, title: "Release 3.31.1" })).toBe("Release 3.31.1");
});

test("the quick search does not open on top of another dialog, and still closes itself", () => {
  const own = {} as Element;
  const doc = (...open: unknown[]) => ({ querySelectorAll: () => open }) as unknown as Document;
  expect([underDialog(own, doc()), underDialog(own, doc(own)), underDialog(own, doc({}))]).toEqual([false, false, true]);
});

test("the last thing said of a chat is words, also when it ends in a table", () => {
  expect(lastSentence("Selesai.\n\n| Berkas | Alasan |\n|---|:--:|\n| a.ts | satu |")).toBe("Berkas, Alasan a.ts, satu");
});

test("Messages has one name, in the menu and on its window", () => {
  expect(FLOAT_LABEL.chat).toBe("Messages");
});

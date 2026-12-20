import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { openHref } from "../src/web/components/managers.peek.tsx";
import { createThrottle } from "../src/web/lib/home.workers.ts";
import { activityOf, firstLine, LAST_MAX } from "../src/web/lib/managers.live.ts";
import { applyEvent, emptyChat, type WireEvent } from "../src/web/lib/managers.model.ts";
import { MemoryProjectList } from "../src/web/components/memory.list.tsx";

// test-only fixtures
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/w/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const chat = (...evs: object[]) => evs.reduce<ReturnType<typeof emptyChat>>((s, e) => applyEvent(s, e as WireEvent), emptyChat());
const msg = (text: string, toolUses: object[] = [], msgId = "m1") => ({ type: "message", msgId, text, toolUses });
const END = { type: "turn_end", subtype: "success", isError: false, costUsd: 1, durationMs: 1, terminalReason: null, userMessageUuid: null };

describe("activity of a manager, from its events", () => {
  test("the open tool call, then the reply being written, then nothing", () => {
    const tool = chat(msg("Reading it", [{ id: "t1", name: "Read", input: {} }]));
    expect(activityOf(tool)).toEqual({ doing: "Using Read", last: "Reading it" });
    const thinking = chat({ type: "delta", msgId: "m2", kind: "thinking", text: "hm" });
    expect(activityOf(thinking).doing).toBe("Thinking");
    expect(activityOf(chat({ type: "delta", msgId: "m2", kind: "text", text: "So" })).doing).toBe("Writing a reply");
    expect(activityOf(chat(msg("All done"), END))).toEqual({ doing: null, last: "All done" });
  });

  test("a running worker is not the manager's own tool, and an unknown state says nothing", () => {
    expect(activityOf(chat(msg("", [{ id: "t1", name: "Agent", input: {} }])))).toEqual({ doing: null, last: null });
    expect(activityOf(emptyChat())).toEqual({ doing: null, last: null });
  });

  test("the last message is its first line, cut to fit", () => {
    expect([firstLine("\n  Done \nmore"), firstLine(""), firstLine(undefined)]).toEqual(["Done", null, null]);
    expect(firstLine("x".repeat(LAST_MAX + 1))).toBe(`${"x".repeat(LAST_MAX)}…`);
  });
});

test("worker refetches of one manager are at least the gap apart, and a cancelled one never runs", async () => {
  const at: number[] = [];
  const t = createThrottle(() => void at.push(Date.now()), 60);
  for (let i = 0; i < 10; i++) { t.poke(); await Bun.sleep(10); }
  await Bun.sleep(80);
  expect(at.length).toBeGreaterThan(1);
  for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(58);
  const n = at.length;
  t.poke();
  t.cancel();
  await Bun.sleep(80);
  expect(at.length).toBe(n);
});

test("a manager's Open goes to its chat in Workspace; a terminal manager keeps its own page", () => {
  expect(openHref(rec("app"))).toBe("#/workspace?root=%2Fw%2Fapp&chat=app");
  expect(openHref(rec("app", { mode: "terminal" }))).toBe("#/managers/app");
});

test("only Logs marks notices as seen", async () => {
  const src = new Bun.Glob("**/*.tsx").scan(`${import.meta.dir}/../src/web`);
  const users: string[] = [];
  for await (const f of src) if (/<WhatHappened[^>]*\sseen\b/.test(await Bun.file(`${import.meta.dir}/../src/web/${f}`).text())) users.push(f.replaceAll("\\", "/")); // Bun.Glob yields `\` on Windows
  expect(users).toEqual(["pages/logs.page.tsx"]);
});

test("memory lists Global first, then each project with its note count", () => {
  const row = { key: "-w-app", name: "w/app", path: "/w/app", updatedAt: "2026-11-28T10:00:00.000Z", counts: { goal: 2, tasks: 1 } };
  const html = renderToStaticMarkup(createElement(MemoryProjectList, { rows: [row as never], selected: null, globalCount: 4 }));
  expect(html.indexOf("#/memory/_global")).toBeLessThan(html.indexOf("#/memory/-w-app"));
  expect(html).toContain("3 notes");
  expect(html).toContain("4 notes");
  expect(renderToStaticMarkup(createElement(MemoryProjectList, { rows: [], selected: null, globalCount: undefined }))).toContain("Global");
});

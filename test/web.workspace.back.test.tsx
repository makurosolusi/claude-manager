import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Bot } from "../src/web/lib/workspace.team.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { ChatOptionsView } from "../src/web/components/workspace.chips.tsx";
import { ChatDock, type DockData } from "../src/web/components/workspace.dock.tsx";
import { TeamRecap } from "../src/web/components/workspace.reply.tsx";
import { SessionLine } from "../src/web/components/workspace.dock.session.tsx";

// T-1146: what the tidy-up of /workspace hid, merged or removed is in sight again.

// test-only fixtures
const noop = () => {};
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const bot = (name: string, state: Bot["state"] = "idle"): Bot => ({ name, nickname: name, job: "", model: "sonnet", state });
const team = (bots: Bot[]): NonNullable<DockData["team"]> => ({ team: { id: "default", name: "Default", implicit: true, manager: "manager", roster: bots.map((b) => b.name), purpose: "" } as never, bots, managerId: "m1", workers: [], readOnly: false, hidePaths: false });
const dock = (over: Partial<DockData> = {}) => renderToStaticMarkup(createElement(ChatDock, {
  docked: true, run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] }, session: { usedPct: null, costUsd: 0 }, board: null, onOpenBoard: noop, ...over,
}));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const TEN = ["coder", "tester", "reviewer", "architect", "writer", "scout", "designer", "security", "devops", "researcher"];

describe("3: the whole team in sight", () => {
  test("every face and how many are free, also when nobody works", () => {
    const out = dock({ team: team(TEN.map((n) => bot(n))) });
    expect([...out.matchAll(/data-face="([^"]+)"/g)].map((m) => m[1])).toEqual(TEN);
    expect(text(out)).toContain("All 10 are free");
  });
  test("the ones at work come first and are not counted as free", () => {
    const out = dock({ team: team([bot("coder"), bot("tester", "working"), bot("reviewer", "paused"), bot("writer")]) });
    expect([...out.matchAll(/data-face="([^"]+)"/g)][0]![1]).toBe("tester");
    expect(text(out)).toContain("2 of 4 are free");
  });
});

test("4: what this chat cost stands beside its memory", () => {
  const out = renderToStaticMarkup(createElement(SessionLine, { session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42, today: { usd: 3.1, at: Date.now() } } }));
  expect(text(out.slice(0, out.indexOf("</summary>")))).toContain("Opus 4.7 · 62% memory left · this chat $0.42 · today $3.10");
});

describe("5: role, model and mode are three buttons", () => {
  const view = (over: object = {}) => renderToStaticMarkup(createElement(ChatOptionsView, {
    role: { value: "manager", cwd: undefined, confirm: false, onPick: noop }, model: { picked: undefined, name: "claude-opus-5-6", busy: false, onPick: noop },
    mode: { shown: "bypassPermissions", isDefault: true, running: null, usual: "bypassPermissions", onPick: noop }, ...over,
  } as Parameters<typeof ChatOptionsView>[0]));
  /** The words on a button that opens a panel, by its name. */
  const face = (html: string, name: string) => text(new RegExp(`<button[^>]*aria-label="${name}: [^>]*>([\\s\\S]*?)</button>`).exec(html)?.[1] ?? "").trim();
  test("each writes its value", () => {
    const html = view();
    expect([face(html, "Role"), face(html, "Model"), face(html, "Mode")]).toEqual(["Manager", "Opus 5.6", "Don&#x27;t ask"]);
    expect(html).not.toContain('aria-label="Options');
  });
  test("on a phone they stay behind the one Options button", () => {
    expect(view({ one: true })).toContain('aria-label="Options: Manager, Opus 5.6 (default), Don&#x27;t ask (default)"');
  });
});

test("6: the team recap under an answer is open", () => {
  const html = renderToStaticMarkup(createElement(TeamRecap, { items: [{ taskId: "t1", nick: "Cody", task: "Build the form", outcome: "ok", files: 1 }] as never }));
  expect(html).not.toMatch(/<details(?![^>]* open="")/);
  expect(text(html)).toContain("Team recap: 1 task");
});

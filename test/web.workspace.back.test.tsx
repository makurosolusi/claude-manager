import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { LiveRow, PastRow } from "../src/web/components/workspace.recents.tsx";
import { buildSidebar, NO_FILTERS, type ModelInput } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { prefActions } from "../src/web/lib/workspace.sidebar.pane.ts";
import { DEFAULT_PREFS } from "../src/web/lib/workspace.sidebar.use.ts";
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

const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const root = (id: string) => ({ id, name: id.split("/").pop()!, path_display: id });
const chat = (id: string, cwd: string, over: object = {}) => ({ id, cwd, agent: "manager", status: "waiting", exit: null, title: `Chat ${id}`, createdAt: ago(1), lastEventAt: ago(1), callName: "kambing-gunung-yang-tinggi", animal: "kambing", ...over }) as unknown as ManagerRow;
const tree = (over: Partial<ModelInput> = {}, handlers: object = {}, props: object = {}) => renderToStaticMarkup(createElement(ProjectsTree, {
  model: buildSidebar({ roots: [root("/p/api"), root("/p/web")], doc: emptySidebar(), managers: [], titleOf: (m) => m.title ?? m.id, sort: "manual", filters: NO_FILTERS, query: "", now: NOW, ...over }),
  selected: "/p/api", now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop, handlers: { onOpen: noop, onMenu: noop, ...handlers }, ...props,
} as never));

describe("7: every chat row has its manager's animal and whole name", () => {
  const select = { mode: false, on: false, pick: noop };
  test("an open chat: the face and the name uncut; the title wraps to two lines and gives way", () => {
    const line = buildSidebar({ roots: [root("/p/api")], doc: emptySidebar(), managers: [chat("a", "/p/api")], titleOf: () => "A title", sort: "manual", filters: NO_FILTERS, query: "", now: NOW }).flat[0]!.chats[0]!;
    const html = renderToStaticMarkup(createElement(LiveRow, { c: line, hint: "", href: "#", current: false, onNavigate: noop, select }));
    expect(html).toContain('data-animal="kambing"');
    expect(html).toMatch(/data-slot="who" class="flex max-w-full flex-none">.*kambing-gunung-yang-tinggi/);
    expect(html).toMatch(/class="[^"]*line-clamp-2[^"]*">A title</);
  });
  test("an earlier chat, whose animal is no longer known, has its manager's face and name; plain Claude too", () => {
    const row = (agent: string) => renderToStaticMarkup(createElement(PastRow, { id: "s", title: "Old one", agent, lastTs: ago(40), busy: false, disabled: false, onOpen: noop, select }));
    expect(text(row("manager"))).toContain("Max");
    expect(row("manager")).toMatch(/data-slot="who"[^>]*>.*<svg|data-slot="who"[^>]*>.*<img/);
    expect(text(row("claude"))).toContain("Claude");
  });
});

describe("8: the marks and the group button", () => {
  test("a project with a chat at hand has the green dot, one without has none", () => {
    const row = (html: string, id: string) => { const at = html.indexOf(`data-tree-id="${id}"`); return html.slice(at, html.indexOf("</li>", at)); };
    const html = tree({ managers: [chat("b", "/p/web")] });
    expect(row(html, "/p/web")).toContain('aria-label="Connected"');
    expect(row(html, "/p/api")).not.toContain('aria-label="Connected"');
  });
});

describe("19: a project row says what it hid", () => {
  test("its branch, uncommitted changes and today's cost are in the row", () => {
    const html = text(tree({ git: { "/p/api": { branch: "main", dirty: true, main: true, repo: "/p/api", merged: false } as never }, cost: { "/p/api": 1.5 } }));
    expect(html).toMatch(/ main .*Uncommitted.*\$1\.50/);
  });
  test("projects left alone for two weeks are open from the start, and stay folded once he folds them", () => {
    const old = { roots: [root("/p/now"), root("/p/old1"), root("/p/old2")], lastActive: { "/p/now": ago(0), "/p/old1": ago(20), "/p/old2": ago(20) }, known: true };
    let prefs = DEFAULT_PREFS;
    const act = () => prefActions(prefs, (fn) => { prefs = fn(prefs); });
    expect(act().othersOpen("")).toBe(true);
    expect(tree(old, {}, { othersOpen: act().othersOpen })).toContain('data-tree-id="/p/old2"');
    act().onOthers("", false);
    expect(act().othersOpen("")).toBe(false);
    act().onOthers("", true);
    expect(act().othersOpen("")).toBe(true);
  });
});

describe("20: the chats under every project", () => {
  const managers = [chat("a", "/p/api"), ...Array.from({ length: 7 }, (_, n) => chat(`w${n}`, "/p/web"))];
  test("open for the project he is in, one click for another", () => {
    const html = tree({ managers });
    expect(html).toContain("Chat a");
    expect(html).not.toContain("Chat w0");
    expect(html).toMatch(/aria-label="7 chats in web, folded"/);
  });
  test("opened there, five and then more; the choice is remembered for each project", () => {
    let prefs = DEFAULT_PREFS;
    const act = () => prefActions(prefs, (fn) => { prefs = fn(prefs); });
    expect([act().chatsOpen("/p/api", true), act().chatsOpen("/p/web", false)]).toEqual([true, false]);
    act().onChats("/p/web", true);
    act().onChats("/p/api", false);
    expect([act().chatsOpen("/p/api", true), act().chatsOpen("/p/web", false)]).toEqual([false, true]);
    const html = tree({ managers }, { chatsOpen: act().chatsOpen });
    expect(html.match(/>Chat w\d</g)).toHaveLength(5);
    expect(text(html)).toContain("+2 more");
    expect(html).not.toContain("Chat a");
  });
});

test("6: the team recap under an answer is open", () => {
  const html = renderToStaticMarkup(createElement(TeamRecap, { items: [{ taskId: "t1", nick: "Cody", task: "Build the form", outcome: "ok", files: 1 }] as never }));
  expect(html).not.toMatch(/<details(?![^>]* open="")/);
  expect(text(html)).toContain("Team recap: 1 task");
});

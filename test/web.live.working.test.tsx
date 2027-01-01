import { describe, expect, jest, test } from "bun:test";
import { createElement, Fragment } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { NavGroups } from "../src/web/components/shell.sidebar.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetManagerRows } from "../src/web/lib/managers.list.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { NavLiveBadge } from "../src/web/components/nav.live.badge.tsx";
import { WorkingList } from "../src/web/components/presence.menu.tsx";
import { callNameOf } from "../src/web/lib/manager.callname.ts";
import { navLive } from "../src/web/lib/nav.live.ts";
import { isRunning, isWorkingShortcut, workingTree } from "../src/web/lib/presence.menu.ts";
import { keyLabel } from "../src/web/lib/shortcuts.keys.ts";
import { isNotesShortcut } from "../src/web/lib/notes.float.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

const NOW = Date.parse("2026-12-18T10:10:00.000Z");
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/w/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-12-18T10:00:00.000Z", lastEventAt: "2026-12-18T10:09:59.000Z", pid: 1, exit: null, restarts: [], ...over,
});
const worker = (over: Partial<WorkerView> = {}): WorkerView => ({ taskId: "t1", agentId: null, type: "coder", description: "Add the login form", status: "running", by: null, startedAt: "2026-12-18T10:06:00.000Z", lastTool: null, unsafe: false, transcriptPath: null, ...over });
const roots = [{ id: "/w/shop", name: "shop", path_display: "/w/shop" }];

describe("sidebar live counts", () => {
  test("each item counts its own thing and a zero count is left out", () => {
    const managers = [rec("a", { status: "working" }), rec("b", { status: "working" }), rec("c")];
    const live = navLive({ managers, now: NOW, browser: 3 });
    expect(live["/workspace"]).toEqual({ count: 2, word: "working", pulse: true });
    expect(live["/browser"]).toEqual({ count: 3, word: "live", pulse: true });
    // Managers and Jobs show no running count any more (T-592).
    expect(Object.keys(live).sort()).toEqual(["/browser", "/workspace"]);
    expect(navLive({ managers: [], now: NOW, browser: 0 })).toEqual({});
  });

  test("the badge says its count in words after the label and shows working, else waiting for you", () => {
    const html = renderToStaticMarkup(createElement(NavLiveBadge, { live: { count: 2, word: "working", pulse: true } }));
    expect(html).toContain(", 2 working");
    expect(html).toContain('data-act="think"');
    expect(renderToStaticMarkup(createElement(NavLiveBadge, { live: { count: 2, word: "active", pulse: false } }))).toContain('data-act="you"');
  });
});

describe("working menu", () => {
  const managers = [
    rec("m1", { cwd: "/w/shop/api", status: "working", callName: "parrot", animal: "parrot", workers: 1 }),
    rec("m2", { cwd: "/w/shop", status: "working", callName: "otter", animal: "otter" }),
    rec("m3", { cwd: "/w/blog", status: "waiting" }),
  ];
  const tree = workingTree(managers, { m1: [worker(), worker({ taskId: "t2", status: "completed" })] }, roots, NOW);

  test("groups by project, then manager, with the running workers only", () => {
    expect(tree.map((p) => p.name)).toEqual(["shop"]);
    expect(tree[0]!.managers.map((m) => m.call)).toEqual(["Otter", "Parrot"]);
    expect(tree[0]!.managers[1]!.workers).toEqual([{ id: "t1", role: "coder", title: "Add the login form", elapsed: "4m" }]);
  });

  test("a project and a manager row link to that workspace chat", () => {
    const parrot = tree[0]!.managers[1]!;
    expect(parrot.href).toBe("#/workspace?root=%2Fw%2Fshop&chat=m1");
    expect(tree[0]!.href).toBe(tree[0]!.managers[0]!.href);
    const html = renderToStaticMarkup(createElement(WorkingList, { tree }));
    expect(html).toContain('href="#/workspace?root=%2Fw%2Fshop&amp;chat=m1"');
    expect(html).toContain("Parrot");
    expect(html).toContain("Add the login form");
    expect(html).toContain("4m");
  });

  test("a folder that is no known project groups under its own name; nothing running says so", () => {
    const solo = workingTree([rec("x", { cwd: "/else/docs", status: "working" })], {}, roots, NOW);
    expect(solo[0]!.name).toBe("docs");
    expect(solo[0]!.href).toBe("#/workspace?root=%2Felse%2Fdocs&chat=x");
    expect(renderToStaticMarkup(createElement(WorkingList, { tree: workingTree([rec("i")], {}, roots, NOW) }))).toContain("Nothing running");
  });

  test("workers count only while the manager is on: a stopped or ended one with fresh worker heartbeats is not working", () => {
    const at = "2026-12-18T10:09:00.000Z";
    const stopped = rec("s", { status: "suspended", exit: { reason: "owner", at }, workers: 2 } as Partial<ManagerRow>);
    const ended = rec("e", { status: "exited", exit: { reason: "owner", at }, workers: 1 } as Partial<ManagerRow>);
    const idleWithWorkers = rec("i", { status: "waiting", workers: 1 });
    expect(isRunning(stopped, NOW)).toBe(false);
    expect(isRunning(ended, NOW)).toBe(false);
    expect(isRunning(idleWithWorkers, NOW)).toBe(true);
    expect(workingTree([stopped, ended], {}, roots, NOW)).toEqual([]);
  });

  test("Alt+Shift+W opens it and does not collide with Notes", () => {
    const e = { key: "„", code: "KeyW", metaKey: false, ctrlKey: false, shiftKey: true, altKey: true };
    expect(isWorkingShortcut(e)).toBe(true);
    expect(isNotesShortcut(e)).toBe(false);
    expect(isWorkingShortcut({ ...e, shiftKey: false })).toBe(false);
    expect(keyLabel("working", true)).toBe("⌥⇧W");
    expect(keyLabel("working", false)).toBe("Alt+Shift+W");
  });
});

describe("an agent using the Mac, in the side menu", () => {
  interface Using { status?: number; body?: unknown }
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

  /** Draws the side menu `copies` times over a fake server and a fake clock. */
  async function menu(answer: Using, managers: ManagerRow[], run: (m: { using: Using; asked: () => number; entry: () => string; pass: (ms: number) => Promise<void>; tick: (n: number) => Promise<void> }) => Promise<void>, copies = 1): Promise<number> {
    const restore = installTinyDom(), realFetch = globalThis.fetch;
    Object.assign(globalThis, { ResizeObserver: undefined });
    jest.useFakeTimers();
    const using = { ...answer };
    let asked = 0;
    globalThis.fetch = (async (url: string) => {
      const path = String(url).split("?")[0];
      if (path === "/api/session") return Response.json({ token: "test-only", readOnly: false });
      if (path === "/api/managers") return Response.json({ managers, others: [], max: 5 });
      if (path === "/api/nodes") return Response.json({ nodes: [] });
      if (path === "/api/feedback") return Response.json({ reader: { via: null } });
      if (path !== "/api/desktop/using") return Response.json({ items: [], requests: [] });
      asked++;
      return Response.json(using.body ?? {}, { status: using.status ?? 200 });
    }) as unknown as typeof fetch;
    resetStore();
    resetManagerRows();
    const box = tinyBox(), root = createRoot(box);
    const tick = async (n: number) => {
      flushSync(() => root.render(createElement(Fragment, null, ...Array.from({ length: copies }, (_, key) => createElement(NavGroups, { key, path: "/usage", range: "30d", tick: n })))));
      await settle();
    };
    const pass = async (ms: number) => { for (let t = 0; t < ms; t += 1_000) { jest.advanceTimersByTime(1_000); await settle(); } };
    // What the Hands-free link reads as: its label, the words read out, and the shown count.
    const find = (n: Node): Node | undefined => (n.nodeName === "A" && (n as Element).getAttribute("href")!.startsWith("#/desktop") ? n : [...n.childNodes].map(find).find(Boolean));
    const entry = () => find(box)!.textContent!;
    try {
      await tick(1);
      await run({ using, asked: () => asked, entry, pass, tick });
    } finally {
      root.unmount();
      await pass(1_000);
      const before = asked;
      await pass(20_000);
      expect(asked).toBe(before); // no timer outlives the menu
      jest.useRealTimers();
      closeManagersSocket(); restore(); globalThis.fetch = realFetch; resetSession(); resetStore(); resetManagerRows();
    }
    return asked;
  }
  const busy = () => [rec("a", { status: "working", lastEventAt: new Date().toISOString() })];

  test("working says so on its entry, in both languages; not working says nothing", async () => {
    for (const [lang, said] of [["en", ", 1 working"], ["id", ", 1 bekerja"]] as const) {
      setCurrentLang(lang);
      try {
        await menu({ body: { working: true } }, [], async (m) => expect(m.entry()).toContain(said));
        await menu({ body: { working: false } }, [], async (m) => expect(m.entry()).not.toContain(", 1"));
      } finally {
        setCurrentLang("en");
      }
    }
  });

  test("an answer that failed or has another shape counts as not working", async () => {
    for (const answer of [{ status: 404 }, { status: 403 }, { body: {} }, { body: { working: "yes" } }]) {
      await menu(answer, [], async (m) => {
        expect(m.asked()).toBe(1);
        expect(m.entry()).toBe(DESKTOP_NAME);
      });
    }
  });

  test("a running manager: asked again every 5 s, by one timer for two menus", async () => {
    await menu({ body: { working: false } }, busy(), async (m) => {
      const first = m.asked();
      await m.pass(5_000);
      expect(m.asked()).toBe(first + 1);
      await m.pass(5_000);
      expect(m.asked()).toBe(first + 2);
    }, 2);
  });

  test("nothing running: no 5 s reads, one on the next tick", async () => {
    await menu({ body: { working: false } }, [], async (m) => {
      await m.pass(10_000);
      expect(m.asked()).toBe(1);
      await m.tick(2);
      expect(m.asked()).toBe(2);
    });
  });

  test("still working after every manager stopped: asked every 5 s until it ends, then the badge goes", async () => {
    await menu({ body: { working: true } }, [], async (m) => {
      await m.pass(5_000);
      expect(m.asked()).toBe(2);
      expect(m.entry()).toContain(", 1 working");
      m.using.body = { working: false };
      await m.pass(5_000);
      expect(m.asked()).toBe(3);
      expect(m.entry()).toBe(DESKTOP_NAME);
      await m.pass(10_000);
      expect(m.asked()).toBe(3);
    });
  });
});

describe("one name for a manager", () => {
  test("the call name wins, the persona is only the fallback", () => {
    expect(callNameOf(rec("a", { callName: " parrot " }))).toBe("Parrot");
    expect(callNameOf(rec("a", { callName: "  " }))).toBe("Max");
    expect(callNameOf(rec("a"))).toBe("Max");
    expect(callNameOf(rec("a"), "Ezra")).toBe("Ezra");
  });
});

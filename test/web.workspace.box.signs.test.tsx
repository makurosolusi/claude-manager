import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ImageGrid } from "../src/web/components/chat.images.tsx";
import { AttachmentChips } from "../src/web/components/workspace.attach.chips.tsx";
import * as composer from "../src/web/components/workspace.composer.tsx";
import { ManagerMenu } from "../src/web/components/workspace.mention.menu.tsx";
import { saveDraft } from "../src/web/lib/chat.draft.ts";
import { SlashMenu } from "../src/web/components/workspace.slash.tsx";
import { onFreeEscape } from "../src/web/lib/escape.ts";
import * as mention from "../src/web/lib/workspace.mention.manager.ts";
import { mentionToken } from "../src/web/lib/workspace.mention.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";

// T-1053 E5-E8, B8, E10-E12, E16: one sign finds one kind of thing, every list answers, and nothing written is lost.

// test-only fixtures
const noop = () => {};
const realFetch = globalThis.fetch;
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});
/** Modules of this wave; null on a base without them, so a test fails on what it asserts. */
const refsLib = () => import("../src/web/lib/workspace.refs.ts").catch(() => null);
const textLib = () => import("../src/web/lib/workspace.attach.text.ts").catch(() => null);
const againLib = () => import("../src/web/lib/picture.again.ts").catch(() => null);
const filesLib = () => import("../src/web/lib/workspace.mention.files.ts").catch(() => null);

const attach = { rootId: "/p", items: [], notice: null, add: () => [], remove: noop, clear: noop, restore: () => 0, uploading: false, failed: false };
/** The message box with `text` in it, as a saved draft puts it there. */
const box = (text: string, over: Record<string, unknown> = {}) => {
  const kept = new Map<string, string>();
  const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
  saveDraft("chat:t", text, []);
  return renderToStaticMarkup(createElement(composer.WorkspaceComposer, { managerId: "m1", draftKey: "chat:t", onSend: noop, working: false, onStop: noop, onNewChat: noop, onBrowse: noop, meta: EMPTY_META, attach, placeholder: "Reply", ...over } as never));
};
const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
/** Answers the page's reads by path; `null` fails that read. */
const serve = (routes: Record<string, unknown>) => {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const u = String(url);
    if (u.endsWith("/api/session")) return Response.json({ write: true, token: "t" });
    asked.push(u);
    const hit = Object.entries(routes).find(([path]) => u.split("?")[0] === path);
    return hit?.[1] === null ? Response.json({ error: "host is down" }, { status: 503 }) : hit ? Response.json(hit[1]) : Response.json({ error: "no such task" }, { status: 404 });
  }) as unknown as typeof fetch;
  return asked;
};
const task = (id: number, title: string, project = "-p") => ({ id, title, project });

describe("E5: @ finds managers, then files of the project", () => {
  test("part of a file name or its folder finds it, after the managers; a pick puts in what the Files panel puts in", async () => {
    const lib = await filesLib();
    const hits = [{ path: "readme", kind: "dir" }, { path: "docs/my notes.md", kind: "file" }, { path: "README.md", kind: "file" }, { path: "src/readme.old.md", kind: "file" }] as const;
    const files = lib?.fileChoices(hits, "readme") ?? [];
    expect(files).toEqual([{ path: "README.md", insert: "@README.md " }, { path: "src/readme.old.md", insert: "@src/readme.old.md " }]);
    expect(lib?.fileChoices(hits, "notes")).toEqual([{ path: "docs/my notes.md", insert: mentionToken("docs/my notes.md")! }]);
    expect(mention.atQuery("see @src/rea")).toBe("src/rea");
    expect(mention.withChoice("see @src/rea", files[1]!)).toBe("see @src/readme.old.md ");
    const m = { name: "Otter", project: "here", handle: "h", animal: null, device: "This computer", insert: "x ", task: null, status: "idle", head: { key: "me" } };
    const group = { key: "me", device: "This computer", face: "me", trust: null, presence: null, online: true, waiting: null, projects: [{ project: "here", more: 0, items: [m] }] };
    const html = renderToStaticMarkup(createElement(ManagerMenu, { listId: "l", groups: [group], files, lines: [], active: 1, onPick: noop, onPickFile: noop, onHover: noop } as never));
    const rows = [...html.matchAll(/id="l-opt-(\d)" role="option" aria-selected="(\w+)".*?<\/li>/gs)].map((r) => [r[1], r[2], plain(r[0]).includes("README.md")]);
    expect(rows).toEqual([["0", "false", false], ["1", "true", true], ["2", "false", false]]);
  });

  test("what the search does not answer is not offered: the menu asks the route of the Files panel", async () => {
    const lib = await filesLib();
    expect(lib?.fileChoices([{ path: '/etc/passwd', kind: "file" }, { path: 'a"b.md', kind: "file" }], "a")).toEqual([]);
  });
});

describe("E6: # finds tasks, notes and reports", () => {
  test("opens on a # that starts a word; a heading, C# and an address do not", async () => {
    const lib = await refsLib();
    expect(lib?.refQuery("like in #hal", false)).toEqual({ q: "hal", reports: false });
    expect(lib?.refQuery("#fb1", true)).toEqual({ q: "1", reports: true });
    expect(lib?.refQuery("#fb1", false)).toEqual({ q: "fb1", reports: false });
    for (const t of ["# Title", "C#", "x.md#part", "#done here", "plain"]) expect(lib?.refQuery(t, true)).toBeNull();
  });

  test("a pick is plain words a manager can use: number or id, with the title on one line", async () => {
    const lib = await refsLib();
    expect(lib?.withRef("like #hal", { kind: "task", id: 1044, title: "Payment page" })).toBe("like #T-1044 (Payment page) ");
    expect(lib?.withRef("see #rap", { kind: "note", id: "ab12cd34", title: 'The "big"\nmeeting `x`‮' })).toBe("see note \"The 'big' meeting x\" (id ab12cd34) ");
    expect(lib?.withRef("fix #1", { kind: "report", row: { id: 1, kind: "bug", title: "T" } as never })).toBe("fix feedback report #1 (bug: T) ");
  });

  test("words search the project's tasks and the notes; a source that fails is named and the other still shows", async () => {
    const lib = await refsLib();
    const asked = serve({ "/api/tasks": { items: [task(7, "Payment page")] }, "/api/notes": { items: [{ id: "ab12cd34", title: "Payment talk" }] } });
    expect(await lib?.findRefs("/p", "pay")).toEqual({ items: [{ kind: "task", id: 7, title: "Payment page" }, { kind: "note", id: "ab12cd34", title: "Payment talk" }], failed: [] });
    expect(asked.map((u) => new URL(u, "http://x").searchParams.get("q"))).toEqual(["pay", "pay"]);
    serve({ "/api/tasks": null, "/api/notes": { items: [] } });
    expect(await lib?.findRefs("/p", "pay")).toEqual({ items: [], failed: ["tasks"] });
    expect(lib?.refFailed(["tasks", "reports"])).toBe("Couldn't read the tasks and the reports.");
  });

  test("a title match is listed before newer matches in a body, within the menu's room", async () => {
    const lib = await refsLib();
    const newer = [1, 2, 3, 4, 5, 6].map((i) => task(20 + i, `Body hit ${i}`));
    serve({ "/api/tasks": { items: [...newer, task(3, "Payment page")] }, "/api/notes": { items: [] } });
    const items = (await lib!.findRefs("/p", "payment")).items;
    expect(items.map((r) => (r.kind === "task" ? r.id : 0))).toEqual([3, 21, 22, 23, 24]);
  });

  test("a number finds that task, only in this project; one that is not there is no failure", async () => {
    const lib = await refsLib();
    serve({ "/api/tasks": { items: [task(7, "x")] }, "/api/tasks/1044": { task: task(1044, "Payment page") }, "/api/tasks/9": { task: task(9, "Other", "-other") }, "/api/notes": { items: [] } });
    expect((await lib?.findRefs("/p", "T-1044"))?.items).toEqual([{ kind: "task", id: 1044, title: "Payment page" }]);
    expect(await lib?.findRefs("/p", "9")).toEqual({ items: [], failed: [] });
    expect(await lib?.findRefs("/p", "12345")).toEqual({ items: [], failed: [] });
  });

  test("reports by number or by a word of the title", async () => {
    const lib = await refsLib();
    const rows = [{ id: 12, title: "Crash on start", kind: "bug", status: "new", place: null }, { id: 3, title: "Colour", kind: "idea", status: "new", place: null }] as never;
    const ids = (q: string, reports = false) => lib?.reportRefs(rows, { q, reports }).map((r) => (r.kind === "report" ? r.row.id : 0));
    expect([ids("1"), ids("crash"), ids("zzz"), ids("", true)]).toEqual([[12], [12], [], [12, 3]]);
  });
});

describe("E7: a sign always gets an answer", () => {
  test("typing @, # or / opens a list at once, before anything is read", () => {
    for (const text of ["@", "#", "/", "ask #nothing"]) expect([text, box(text).includes('role="listbox"')]).toEqual([text, true]);
    expect(box("plain")).not.toContain('role="listbox"');
  });

  test("nothing found and nothing there are said in words", async () => {
    const lib = await refsLib();
    expect(lib?.refEmpty({ q: "", reports: true }, false, [])).toBe("No reports yet");
    expect(lib?.refEmpty({ q: "x", reports: false }, false, [])).toBe("Nothing by that name");
    expect(lib?.refEmpty({ q: "x", reports: false }, true, [])).toBe("Searching…");
    expect(renderToStaticMarkup(createElement(SlashMenu, { listId: "l", items: [], active: 0, onPick: noop, onHover: noop }))).toContain("Nothing by that name");
    const o = { me: { deviceId: "me", name: "me", projects: [] }, contacts: [] } as never;
    const files = { items: [], offered: true, busy: false, failed: false };
    expect(mention.atMenu(o, undefined, "zzz", 0, files).lines).toEqual(["Nothing by that name"]);
    expect(mention.atMenu(o, undefined, "", 0).lines).toEqual(["No managers to mention yet"]);
    expect(mention.atMenu(null, undefined, "zzz", 0, { ...files, failed: true }, true).lines).toEqual(["Couldn't read the managers.", "Couldn't search the project's files."]);
  });
});

test("a long / list ends in half a row on computer and phone, a short one is as high as its rows", () => {
  const html = renderToStaticMarkup(createElement(SlashMenu, { listId: "l", items: [{ kind: "command", name: "clear" }], active: 0, onPick: noop, onHover: noop }));
  const list = /<ul[^>]*class="([^"]*)"/.exec(html)![1]!.split(" ");
  expect(list.filter((c) => /^(min-|max-)?h-/.test(c))).toEqual(["max-h-[17.125rem]"]);
  const EDGE = 1 + 4 + 1; // the border and p-1 above the first row, the border below the cut one
  for (const row of [36, 48]) {
    const cut = ((17.125 * 16 - EDGE) / row) % 1;
    expect(cut).toBeGreaterThan(0.4);
    expect(cut).toBeLessThan(0.6);
  }
});

describe("E8: the + menu names the signs", () => {
  test("one example each; / only in an empty box", () => {
    const html = box("");
    for (const name of ["Managers and files: @README.md", "Tasks, notes, reports: #T-12", "Commands and skills: /clear"]) expect(html).toContain(`aria-label="${name}"`);
    expect(composer.withSign?.("look at", "@")).toBe("look at @");
    expect(composer.withSign?.("", "/")).toBe("/");
    expect(composer.withSign?.("look at", "/")).toBeNull();
  });
});

describe('B8: "ya semua" shows the answers first', () => {
  const view = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ kind: "question", keys: [`question:${i + 1}`], title: "May I start?", managerId: "m1" })) }) as never;
  test("exactly those words, two answers to accept, nothing else in the message", () => {
    const shows = composer.showsAcceptAll;
    expect([shows?.("Ya semua.", false, view(2), "m1"), shows?.("yes to all", false, view(3), "m1")]).toEqual([true, true]);
    expect([shows?.("ya semua", false, view(1), "m1"), shows?.("ya semua", true, view(2), "m1"), shows?.("ya semua", false, view(2), "m2"), shows?.("ya semua kecuali satu", false, view(2), "m1"),
      shows?.("ya semua?", false, view(2), "m1"), shows?.("ya semua", false, null, "m1"), shows?.("ya semua", false, view(2), undefined)]).toEqual(Array(7).fill(false));
  });
});

describe("E10: pictures in one low row", () => {
  test("small, side by side, and still opened, numbered and removed", () => {
    const pic = (key: string) => ({ key, name: "image.png", image: true, status: "done" as const, progress: 100, preview: `blob:${key}` });
    const html = renderToStaticMarkup(createElement(AttachmentChips, { items: [pic("a"), pic("b"), pic("c")], onRemove: noop, onInsert: noop, onDraw: noop, onUndoDraw: noop }));
    expect(html).not.toContain("flex-wrap");
    expect(html).toContain("overflow-x-auto");
    expect(html).not.toContain("size-20");
    for (const n of [1, 2, 3]) for (const what of [`Open image ${n}`, `Insert image ${n} in the text`, `Remove image ${n}`]) expect(html).toContain(`aria-label="${what}"`);
  });
});

describe("E11: use an old picture again", () => {
  const png = { key: "a".repeat(64), mime: "image/png", name: "shot.png" };
  const grid = (image: object = png) => renderToStaticMarkup(createElement(ImageGrid, { images: [image as never] }));
  test("offered while a message box is open, never on a picture that is gone", async () => {
    expect(grid()).not.toContain("Use shot.png again");
    const off = (await againLib())?.onPictureAgain(noop);
    expect(grid()).toContain('aria-label="Use shot.png again"');
    expect(grid({ mime: "image/png", name: "shot.png", missing: "gone" })).not.toContain("again");
    off?.();
    expect(grid()).not.toContain("Use shot.png again");
  });

  test("the stored picture comes back as a file of the same kind; one that is gone says so", async () => {
    const lib = await againLib();
    const asked: string[] = [];
    const answer = (status: number) => (async (u: string) => { asked.push(u); return new Response(new Uint8Array([1, 2]), { status, headers: { "Content-Type": "image/webp" } }); }) as unknown as typeof fetch;
    const f = await lib?.pictureFile({ key: png.key, mime: "image/webp" }, answer(200));
    expect([f?.name, f?.type, f?.size, asked[0]]).toEqual(["image.webp", "image/webp", 2, `/api/attachments/${png.key}`]);
    expect(lib?.pictureFile(png, answer(404))).rejects.toThrow("It is no longer on this computer");
  });
});

describe("E12: a text that is too long can go as a file", () => {
  const MAX = 32 * 1024;
  test("says by how much and offers it; without a project there is no button", () => {
    const html = box("x".repeat(MAX + 1234));
    expect(html).toContain("This message is 1,234 characters too long.");
    expect(html).toContain(">Make it an attachment</button>");
    expect(box("x".repeat(MAX + 1), { attach: { ...attach, rootId: undefined } })).not.toContain("Make it an attachment");
    expect(box("x".repeat(MAX))).not.toContain("too long");
  });

  test("counts what the host counts: letters that take more room", async () => {
    const lib = await textLib();
    expect(lib?.charsOver("é".repeat(MAX), MAX)).toBe(MAX / 2);
    expect(lib?.charsOver("a".repeat(MAX), MAX)).toBe(0);
  });

  test("the file takes the place of the text and keeps what was typed behind it; a changed text is left alone", async () => {
    const lib = await textLib();
    expect(lib?.withTextFile("long text and more", "long text", "@uploads/a.md ")).toBe("@uploads/a.md and more");
    expect(lib?.withTextFile("other", "long text", "@uploads/a.md ")).toBeNull();
  });
});

describe("E16: Esc closes a list and never stops the work", () => {
  test("a search field keeps its Esc; the answers of ya semua count as an open list", () => {
    const win = new EventTarget();
    let stopped = 0;
    const off = onFreeEscape(() => { stopped++; }, win as never, () => false);
    const press = (target: object, at: number) => {
      const e = new Event("keydown", { cancelable: true });
      for (const [k, v] of Object.entries({ key: "Escape", timeStamp: at, target })) Object.defineProperty(e, k, { value: v });
      win.dispatchEvent(e);
    };
    press({ id: "workspace-find-project", matches: () => true }, 10_000);
    expect(stopped).toBe(0);
    press({ id: "workspace-composer", matches: () => true }, 20_000);
    expect(stopped).toBe(1);
    off();
    expect(composer.escapeDoes({ list: true, working: true, waiting: false })).toBe("close-list");
  });
});

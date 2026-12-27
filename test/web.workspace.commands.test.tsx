import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { decide, ownItems, type Decision, type Done, type Handlers } from "../src/web/lib/workspace.commands.ts";
import { EMPTY_META, type ChatMeta } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-2054: every slash command does what its writer expects, and no message to Claude is swallowed. Cases 1-15 of the plan
// (docs/plans/chat-commands-t2053-t2054.md).

const ok = async (): Promise<Done> => ({ ok: true });
const ALL: Handlers = { model: ok, effort: ok, plan: ok, rename: ok, status: ok };
const META: ChatMeta = { ...EMPTY_META, slashCommands: ["compact", "context", "/division", "clear", "model", "mcp"], skills: ["pdf", "docs:write"] };
const d = (text: string, can: Handlers = ALL, meta: ChatMeta = META) => decide(text, meta, can);
const said = (x: Decision | null) => (x && "say" in x ? x.say : "");

describe("decide", () => {
  test("a picker alone, a value with it (3, 11)", () => {
    expect(d("/effort")).toEqual({ to: "open", picker: "effort" });
    expect(d("/permissions")).toEqual({ to: "open", picker: "mode" });
    expect(d("/EFFORT High ")).toEqual({ to: "run", deed: "effort", value: "high" });
    expect([d("/effort auto"), d("/model default")]).toEqual([{ to: "run", deed: "effort", value: null }, { to: "run", deed: "model", value: null }]);
    expect(d("/model claude-opus-4-1")).toEqual({ to: "run", deed: "model", value: "claude-opus-4-1" });
    expect(d("/model gpt")?.to).toBe("refuse");
    expect(said(d("/model gpt"))).toContain("haiku, sonnet, opus, default");
    expect(said(d("/effort lots"))).toContain("low, medium, high, xhigh, max, auto");
    expect(d("/effort ultracode")).toEqual({ to: "claude" });
  });

  test("paths and sentences are no commands (5)", () => {
    for (const text of ["/Users/bip/x", "/tmp is full", "/ then", "/", "//x", "hello /effort high"]) expect([text, d(text)]).toEqual([text, null]);
    expect(d("/tmp x", ALL, { ...META, skills: ["tmp"] })).toEqual({ to: "claude" });
  });

  test("Claude's go to Claude, also one a refusal names once Claude lists it (9)", () => {
    for (const text of ["/context", "/division", "/compact keep the names", "/docs:write a page", "/usage", "/mcp enable x"]) expect([text, d(text)]).toEqual([text, { to: "claude" }]);
    expect(d("/export")?.to).toBe("refuse");
    expect(d("/export", ALL, { ...META, slashCommands: ["export"] })).toEqual({ to: "claude" });
  });

  test("a name nobody knows, with the closest; without a list nothing is unknown (4)", () => {
    expect(d("/efort")).toEqual({ to: "unknown", say: "No command /efort; closest: /effort. Press Send again to send it anyway." });
    expect(said(d("/nosuch"))).toBe("No command /nosuch. Press Send again to send it anyway.");
    expect(d("/nosuch", ALL, EMPTY_META)).toEqual({ to: "claude" });
    expect(d("/constructor")?.to).toBe("unknown");
  });

  test("one of ours is a short line; only /plan and /btw take a long text (14)", () => {
    expect([d("/effort \nhigh"), d(`/rename ${"x".repeat(200)}`)]).toEqual([{ to: "claude" }, { to: "claude" }]);
    const long = `fix this:\n${"x".repeat(300)}`;
    expect(d(`/plan ${long}`)).toEqual({ to: "run", deed: "plan", value: null, send: long });
    expect(d(`/btw ${long}`)).toEqual({ to: "box", act: "aside", arg: long });
  });

  test("what the page cannot do, and words where none belong, are refused and never dropped (15)", () => {
    for (const text of ["/effort", "/effort high", "/plan x", "/rename a", "/status"]) expect([text, d(text, {})?.to]).toEqual([text, "refuse"]);
    for (const text of ["/clear the cache", "/tasks today", "/rename", "/btw", "/exit", "/vim", "/logout"]) expect([text, d(text)?.to]).toEqual([text, "refuse"]);
  });

  test("links", () => {
    expect([d("/tasks"), d("/continue"), d("/mcp"), d("/agents")].map((x) => x && "href" in x && x.href)).toEqual(["#/tasks", "#/sessions", expect.stringContaining("tab=mcp"), "#/agents"]);
  });

  test("the menu lists nothing that would then refuse (10)", () => {
    for (const can of [ALL, {}, { model: ok, effort: ok, plan: ok }]) {
      for (const it of ownItems({ can, aside: true, readOnly: false })) {
        expect([it.name, d(`/${it.name}${it.needs ? " x" : ""}`, can)?.to]).not.toEqual([it.name, "refuse"]);
        expect(it.about).toBeTruthy();
      }
    }
    const names = (s: Parameters<typeof ownItems>[0]) => ownItems(s).map((i) => i.name);
    expect(names({ can: {}, aside: false, readOnly: false })).not.toContain("btw");
    const read = names({ can: ALL, aside: false, readOnly: true });
    expect(read).toEqual(expect.arrayContaining(["clear", "help", "tasks", "status"]));
    for (const n of ["effort", "model", "plan", "permissions", "rename"]) expect(read).not.toContain(n);
  });
});

// The box itself.
type Node = { nodeName: string; childNodes: Node[]; textContent: string; getAttribute?: (k: string) => string | null } & Record<string, unknown>;
interface BoxProps { value: string; onChange: (e: object) => void; onKeyDown: (e: object) => void }
let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
const old = { fetch: globalThis.fetch, observer: globalThis.MutationObserver };
let write = true;
let asked: string[] = [];
let served: Record<string, unknown> = {};
let sent: { text: string; images: number }[] = [];
let calls: string[] = [];
let warn: ReturnType<typeof spyOn>;

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(window.location, { hostname: "localhost" });
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  globalThis.fetch = (async (input: string) => {
    const path = String(input).split("?")[0]!;
    asked.push(path);
    if (path === "/api/session") return Response.json({ token: "t", write });
    return path in served ? Response.json(served[path]) : Response.json({ error: "not here" }, { status: 404 });
  }) as unknown as typeof fetch;
});
afterAll(async () => { await Bun.sleep(20); Object.assign(globalThis, { fetch: old.fetch, MutationObserver: old.observer }); restore(); });
beforeEach(() => {
  setCurrentLang("en");
  asked = []; served = {}; sent = []; calls = [];
  warn = spyOn(console, "warn").mockImplementation(() => {});
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => { flushSync(() => root.unmount()); resetStore(); warn.mockRestore(); window.location.hash = ""; await Bun.sleep(1); });

const all = (match: (n: Node) => boolean, n: Node = box as unknown as Node): Node[] => [...(match(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(match, c))];
const propsOf = <T,>(n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as T;
const settle = async () => { for (let i = 0; i < 4; i++) await Bun.sleep(1); flushSync(() => {}); };
const area = () => propsOf<BoxProps>(all((n) => n.nodeName === "TEXTAREA")[0]!);
const text = () => area().value;
const type = async (value: string) => { flushSync(() => area().onChange({ target: { value } })); await settle(); };
const hit = (key: string) => flushSync(() => area().onKeyDown({ key, nativeEvent: {}, preventDefault() {} }));
const key = async (k: string) => { hit(k); await settle(); };
const enter = async (value: string) => { await type(value); await key("Enter"); };
const by = (role: string) => all((n) => n.getAttribute?.("role") === role);
const status = () => by("status").map((n) => n.textContent).join("");
const alert = () => by("alert").map((n) => n.textContent).join(" ");
const rows = () => by("option").map((n) => n.textContent);

const PICTURE = { key: "k", name: "a.png", status: "done", image: true, id: "img1", size: 1 };
const attach = (items: object[] = []) => ({ rootId: "/p", items, notice: null, add: () => [], remove: () => {}, clear: () => void calls.push("attach.clear"), restore: () => 0, redraw: () => {}, undoDraw: () => {}, uploading: false, failed: false });
const draw = async (over: Record<string, unknown> = {}) => {
  flushSync(() => root.render(createElement(WorkspaceComposer, {
    managerId: "m1", onSend: (t: string, images: unknown[]) => void sent.push({ text: t, images: images.length }), working: false, onStop: () => {}, onNewChat: () => void calls.push("new"),
    meta: META, attach: attach(), placeholder: "Reply", commands: ALL, openPicker: (_: unknown, p: string) => { calls.push(`open ${p}`); return true; }, ...over,
  } as never)));
  await settle();
};
/** A deed that answers when the test says so. */
const held = () => {
  let answer: (r: Done) => void = () => {};
  const asks: (string | null)[] = [];
  return { asks, deed: (v: string | null) => { asks.push(v); return new Promise<Done>((r) => { answer = r; }); }, answer: async (r: Done) => { answer(r); await settle(); } };
};

describe("the message box", () => {
  test("1: /effort opens the picker, by Enter and by the Send button; nothing is sent", async () => {
    await draw();
    await enter("/effort");
    expect([calls, text(), sent]).toEqual([["open effort"], "", []]);
    await type("/effort");
    flushSync(() => press(box, "Send message"));
    await settle();
    expect([calls, text(), sent]).toEqual([["open effort", "open effort"], "", []]);
  });

  test("1: a picker that is not there says so and keeps the text", async () => {
    await draw({ openPicker: () => false });
    await enter("/model");
    expect([text(), alert()]).toEqual(["/model", "That choice is not available in this chat."]);
  });

  test("2: the confirmation shows only once the host accepted, also while Claude works", async () => {
    const h = held();
    await draw({ working: true, commands: { ...ALL, effort: h.deed } });
    await enter("/effort high");
    expect([h.asks, text(), status()]).toEqual([["high"], "/effort high", "One moment…"]);
    await h.answer({ ok: true, say: "Saved." });
    expect([text(), status(), alert(), sent]).toEqual(["", "Effort: High. Saved.", "", []]);
    await type("next");
    expect(status()).toBe("");
  });

  test("2: a failure and a broken call show the reason and keep the text", async () => {
    await draw({ commands: { ...ALL, effort: async () => ({ ok: false, why: "Effort was not changed: host down" }), model: async () => { throw new Error("gone"); } } });
    await enter("/effort high");
    expect([text(), status(), alert()]).toEqual(["/effort high", "", "Effort was not changed: host down"]);
    await enter("/model opus");
    expect([text(), alert()]).toEqual(["/model opus", "/model did not work: gone"]);
  });

  test("3: a wrong value names the choices; nothing is sent", async () => {
    await draw();
    await enter("/model gpt");
    expect([text(), sent]).toEqual(["/model gpt", []]);
    expect(alert()).toContain("haiku, sonnet, opus, default");
  });

  test("4: an unknown name is asked about once; the same text again goes", async () => {
    await draw();
    await enter("/nosuch");
    expect([text(), sent, alert()]).toEqual(["/nosuch", [], "No command /nosuch. Press Send again to send it anyway."]);
    await key("Enter");
    expect([text(), alert()]).toEqual(["", ""]);
    expect(sent.map((s) => s.text)).toEqual(["/nosuch"]);
    await enter("/nosuch2");
    await enter("/nosuch3");
    expect(sent).toHaveLength(1);
  });

  test("5, 9, 14: paths, Claude's commands and long texts go out as they are", async () => {
    await draw();
    const messages = ["/Users/bip/x", "/tmp is full", "/compact keep names", "/compact", "/division", "/docs:write", "/effort \nhigh"];
    for (const m of messages) await enter(m);
    expect(sent.map((s) => s.text)).toEqual(messages);
    expect(calls.filter((c) => c !== "attach.clear")).toEqual([]);
  });

  test("6: /plan with words sets the mode first, then sends the words with it", async () => {
    const log: string[] = [];
    function NewChat() {
      const [mode, setMode] = useState("default");
      return createElement(WorkspaceComposer, { onSend: (t: string) => void log.push(`${mode}: ${t}`), working: false, onStop: () => {}, onNewChat: () => {}, meta: EMPTY_META, attach: attach(), placeholder: "Reply",
        commands: { plan: async () => { setMode("plan"); return { ok: true }; } } } as never);
    }
    flushSync(() => root.render(<NewChat />));
    await settle();
    await enter("/plan fix the login");
    expect([log, text()]).toEqual([["plan: fix the login"], ""]);
  });

  test("6: a box that cannot send refuses before the mode changes", async () => {
    const h = held();
    await draw({ blockedReason: "The host is down.", commands: { ...ALL, plan: h.deed } });
    await enter("/plan fix the login");
    expect([h.asks, text(), sent]).toEqual([[], "/plan fix the login", []]);
    expect(alert()).toContain("The host is down.");
  });

  test("7, 12: the picture stays, a second Enter does not run it twice, and what is typed meanwhile is kept", async () => {
    const h = held();
    await draw({ attach: attach([PICTURE]), commands: { ...ALL, effort: h.deed } });
    await enter("/effort high");
    await key("Enter");
    expect(h.asks).toEqual(["high"]);
    await type("and now this");
    await h.answer({ ok: true });
    expect([text(), status(), calls, sent]).toEqual(["and now this", "Effort: High", [], []]);
    await key("Enter");
    expect(sent).toEqual([expect.objectContaining({ images: 1 })]);
  });

  test("7: words typed while /plan waits are not sent for him", async () => {
    const h = held();
    await draw({ commands: { ...ALL, plan: h.deed } });
    await enter("/plan fix it");
    await type("/plan fix it, but slowly");
    await h.answer({ ok: true });
    expect([text(), sent]).toEqual(["/plan fix it, but slowly", []]);
  });

  test("8: read-only: links and /help work, a change says why not", async () => {
    write = false;
    try {
      await draw({ blockedReason: "Read-only." });
      await enter("/tasks");
      expect([window.location.hash, text()]).toEqual(["#/tasks", ""]);
      await enter("/help");
      expect(text()).toBe("/");
      expect(rows().some((r) => r.startsWith("/effort"))).toBe(false);
      await enter("/effort");
      expect([text(), calls]).toEqual(["/effort", []]);
      expect(alert()).toContain("This dashboard is read-only");
    } finally { write = true; }
  });

  test("/clear starts a new chat, /btw asks on the side, and without a side question it says why", async () => {
    await draw({ onAside: (q: string) => void calls.push(`aside ${q}`) });
    await enter("/new");
    await enter("/btw how far?");
    expect([calls, text(), sent]).toEqual([["new", "aside how far?"], "", []]);
    await draw({ onAside: undefined });
    await enter("/btw how far?");
    expect([text(), alert()]).toEqual(["/btw how far?", "A side question is still being answered. Ask again after that."]);
  });

  test("15: without handlers the commands refuse, nothing breaks and nothing is sent", async () => {
    await draw({ commands: undefined });
    for (const m of ["/effort high", "/model", "/plan", "/rename x", "/status"]) {
      await enter(m);
      expect([m, text(), alert()]).toEqual([m, m, `${m.split(" ")[0]} does not work in this chat.`]);
    }
    expect(sent).toEqual([]);
  });
});

describe("10, 13: the menu", () => {
  test("rows name, hint and description; custom ones are described from the machine, read once", async () => {
    served = { "/api/claude/commands": [{ name: "division", description: "Work with a team" }], "/api/claude/skills": [{ name: "pdf", description: null }] };
    await draw();
    expect(asked.some((p) => p.startsWith("/api/claude/"))).toBe(false);
    await type("/");
    expect(rows()[0]).toBe("/clearStart a new chat");
    expect(rows()).toContain("/effort[level]How hard Claude thinks");
    expect(rows()).toContain("/divisionWork with a team");
    expect(rows()).toContain("/pdfSkill");
    await type("");
    await type("/");
    expect(asked.filter((p) => p.startsWith("/api/claude/"))).toEqual(["/api/claude/commands", "/api/claude/skills"]);
  });

  test("a failed read leaves the names; a new chat has ours", async () => {
    await draw({ meta: EMPTY_META, managerId: undefined, commands: { effort: ok, model: ok, plan: ok } });
    await type("/");
    expect(rows().map((r) => r.match(/^\/[a-z]+(?=[A-Z[<])/)?.[0])).toEqual(expect.arrayContaining(["/clear", "/effort", "/model", "/plan", "/tasks"]));
    expect(rows().some((r) => r.startsWith("/rename"))).toBe(false);
    expect(warn.mock.calls.filter(([m]: unknown[]) => String(m).startsWith("slash menu:"))).toHaveLength(2);
  });

  test("Tab completes; Enter runs ours, completes Claude's, and sends it once the name is whole", async () => {
    await draw();
    await type("/eff");
    await key("Tab");
    expect([text(), calls]).toEqual(["/effort ", []]);
    await enter("/eff");
    expect([text(), calls]).toEqual(["", ["open effort"]]);
    await enter("/comp");
    expect([text(), sent]).toEqual(["/compact ", []]);
    await enter("/compact");
    expect(sent.map((s) => s.text)).toEqual(["/compact"]);
    await enter("/ren");
    expect(text()).toBe("/rename ");
  });

  test("a known command never turns into the row it resembles; Esc closes; a click runs ours", async () => {
    await draw({ meta: { ...META, slashCommands: ["faster"] } });
    await enter("/fast");
    expect(text()).toBe("/fast");
    expect(alert()).toContain("/fast does not work here");
    await enter("/");
    expect(calls).toEqual(["new"]);
    await type("/mod");
    flushSync(() => press(box, rows()[0]!));
    await settle();
    expect(calls).toEqual(["new", "open model"]);
  });

  test("the highlighted row is scrolled into view", async () => {
    const seen: string[] = [];
    const get = document.getElementById;
    document.getElementById = ((id: string) => ({ scrollIntoView: () => void seen.push(id), focus() {}, value: "" })) as never;
    try {
      await draw();
      await type("/");
      await key("ArrowDown");
      expect(seen.at(-1)).toEndWith("-opt-1");
    } finally { document.getElementById = get; }
  });
});

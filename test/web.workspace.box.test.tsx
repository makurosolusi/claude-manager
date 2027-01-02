import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import * as chips from "../src/web/components/workspace.chips.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { setOverrides } from "../src/web/lib/shortcuts.keys.ts";
import { beginRead, hostTooOld, resetRepliesStore } from "../src/web/lib/voice.replies.store.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import * as model from "../src/web/lib/workspace.model.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// T-1053 E1-E4, S1, S3, S5, S17: the message box has five controls, and each says what it does.

// test-only fixtures
const noop = () => {};
const attach = { items: [], notice: null, add: async () => {}, remove: noop, clear: noop, uploading: false, failed: false };
const box = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(WorkspaceComposer, {
  managerId: "m1", allowQuestion: true, onSend: noop, working: false, onStop: noop, onNewChat: noop, meta: EMPTY_META, attach, placeholder: "Reply", ...over,
} as never));
test("what goes above the box stands directly on it", () => {
  // Only a voice note's own row stands between, and empty it takes no height.
  expect(box({ above: createElement("i", { id: "above" }) })).toContain('<i id="above"></i><div data-note-slot="" class="empty:hidden"></div><div class="group/composer ');
});

/** The buttons on screen: menus are popovers, closed until opened, and parked triggers are hidden from everyone. */
const onScreen = (html: string): string[] => {
  let depth = 0, out = "";
  // A closed popover is a <div popover="auto">: drop it with everything in it.
  for (const part of html.replace(/<dialog[\s\S]*?<\/dialog>/g, "").split(/(<div[^>]*>|<\/div>)/)) {
    if (depth) { if (part.startsWith("<div")) depth++; else if (part === "</div>") depth--; continue; }
    if (/^<div[^>]*popover="auto"/.test(part)) { depth = 1; continue; }
    out += part;
  }
  return [...out.matchAll(/<button[^>]*>/g)].map((m) => m[0]).filter((b) => !b.includes('aria-hidden="true"')).map((b) => /aria-label="([^"]*)"/.exec(b)?.[1] ?? "?");
};
type Options = Parameters<typeof chips.ChatOptionsView>[0];
const options = (over: Partial<Options> = {}) => renderToStaticMarkup(createElement(chips.ChatOptionsView ?? "i", {
  role: { value: "manager", cwd: undefined, confirm: false, onPick: noop },
  model: { picked: undefined, name: "claude-opus-5-6", busy: false, onPick: noop },
  mode: { shown: "bypassPermissions", isDefault: true, running: null, usual: "bypassPermissions", onPick: noop },
  ...over,
} as Options));

describe("E1: one Options button on a phone", () => {
  test("the box has +, camera, mic, conversation, the call's ear, voice replies, the phone's arrow and Send; nothing else", () => {
    expect(onScreen(box())).toEqual(["Add files", "Take a screenshot", "Talk", "Conversation", "Call the manager", "Voice replies: off", "More ways to use your voice", "Send message"]);
  });

  test("the button writes what matters, its name says all of it", () => {
    const html = options({ one: true });
    expect(onScreen(html)).toEqual(["Options: Manager, Opus 5.6 (default), Don&#x27;t ask (default)"]);
    expect(html).toContain('<span class="truncate">Don&#x27;t ask</span>');
  });

  test("a role is written only when it is not the usual Manager", () => {
    expect(model.optionsWords({ role: "Manager", usualRole: true, model: "claude-opus-5-6", mode: "plan" })).toEqual({ role: "", state: "Opus · Plan only" });
    expect(model.optionsWords({ role: "Frontend", usualRole: false, model: "sonnet", mode: "default" })).toEqual({ role: "Frontend", state: "Sonnet · Ask first" });
    expect(model.optionsWords({ role: "Manager", usualRole: true, model: undefined, mode: null })).toEqual({ role: "", state: "Options" });
  });

  test("the menu has role, model and mode, each with its state in words", () => {
    const html = options({ one: true });
    expect(html).toContain('aria-label="Role: Manager"');
    expect(html).toContain('aria-label="Model: Opus 5.6 (default)"');
    expect(html).toContain('aria-label="Mode: Don&#x27;t ask (default)"');
  });

  test("Central's role is told with its reason and cannot be changed", () => {
    const html = options({ one: true, role: { fixed: "Central", reason: "One fixed agent" } });
    expect(html).toContain("One fixed agent");
    expect(html).not.toContain('aria-label="Role: Central" aria-haspopup');
    expect(html).not.toContain("Plain Claude");
  });
});

describe("E2 and E3: the voice buttons", () => {
  test("one mic to dictate, conversation beside it and no menu for it alone", () => {
    hostTooOld(beginRead()); // a host without voice replies: conversation is alone
    try {
      const html = box();
      expect(html).not.toContain('aria-label="Conversation: talk back and forth"');
      expect(html.match(/aria-label="Talk"/g)).toHaveLength(1);
      expect(onScreen(html)).toContain("Conversation");
      expect(onScreen(html)).not.toContain("More ways to use your voice");
    } finally {
      resetRepliesStore();
    }
  });

  test("without a running conversation or a chat to talk to, the button only dictates", () => {
    const html = box({ managerId: undefined });
    expect(html).toContain('aria-label="Talk"');
    expect(html).not.toContain('aria-label="Conversation');
  });

  test("while it records the button shows the time and one click stops it", async () => {
    const { TalkButton } = await import("../src/web/components/mic.button.tsx");
    let clicks = 0;
    const mic = { state: "recording" as const, elapsed: 65_000, message: null, code: null, toggle: () => { clicks++; }, discard: noop, dismiss: noop };
    const props = { talk: { mic, noting: false, talking: false } };
    const html = renderToStaticMarkup(createElement(TalkButton, props));
    expect(html).toMatch(/<button[^>]*aria-label="Stop and write it down"[^>]*aria-pressed="true"/);
    expect(html).toContain(">1:05<");
    (TalkButton(props) as unknown as { props: { children: { props: { onClick: () => void } } } }).props.children.props.onClick();
    expect(clicks).toBe(1);
  });

  test("while the microphone opens the button cancels; it is off only while writing down or while another holds the mic", async () => {
    const { TalkButton } = await import("../src/web/components/mic.button.tsx");
    const { setCurrentLang } = await import("../src/lang/lang.ts");
    type State = "idle" | "asking" | "recording" | "sending";
    const props = (state: State, held: { noting?: boolean; talking?: boolean } = {}) =>
      ({ talk: { mic: { state, elapsed: 0, message: null, code: null, toggle: noop, discard: noop, dismiss: noop }, noting: false, talking: false, ...held } });
    const html = (...a: Parameters<typeof props>) => renderToStaticMarkup(createElement(TalkButton, props(...a)));
    const off = (...a: Parameters<typeof props>) => html(...a).includes('disabled=""');
    const states: State[] = ["idle", "asking", "recording", "sending"];
    expect(states.map((s) => off(s))).toEqual([false, false, false, true]);
    expect(states.map((s) => off(s, { talking: true }))).toEqual([true, false, false, true]);
    expect(states.map((s) => off(s, { noting: true }))).toEqual([true, false, false, true]);
    expect(states.map((s) => html(s).includes('aria-busy="true"'))).toEqual([false, true, false, true]);
    const tip = () => (TalkButton(props("asking", { noting: true })) as unknown as { props: { content: string } }).props.content;
    expect(html("asking")).toContain('aria-label="Cancel"');
    expect(html("asking")).not.toContain(" title="); // one tooltip, not the browser's as well
    expect(tip()).toBe("Cancel");
    try {
      setCurrentLang("id");
      expect(html("asking")).toContain('aria-label="Batal"');
      expect(tip()).toBe("Batal");
    } finally { setCurrentLang("en"); }
  });

  test("voice not set up: one calm line, no company and no key", async () => {
    const v = await import("../src/web/components/voice.button.tsx").catch(() => null);
    expect(v).not.toBeNull();
    const { CONV_SAY } = await import("../src/web/lib/conversation.vad.ts");
    const { MIC_SAY } = await import("../src/web/lib/mic.record.ts");
    for (const text of [CONV_SAY.noKeys, CONV_SAY.noListenKey, CONV_SAY.noSpeakKey, MIC_SAY.noKey]) {
      const html = renderToStaticMarkup(createElement(v!.VoiceNote, { text, href: "#/settings/voice?focus=x", onDismiss: noop }));
      expect(html).toContain("Voice doesn&#x27;t work on this computer yet.");
      expect(html).toMatch(/<a href="#\/settings\/voice\?focus=x"[^>]*>See why<\/a>/);
      expect(html).not.toMatch(/OpenAI|OpenRouter|key/i);
    }
    const other = renderToStaticMarkup(createElement(v!.VoiceNote, { text: MIC_SAY.quiet, href: null, onDismiss: noop }));
    expect(other).toContain("No speech was heard.");
    expect(other).not.toContain("<a ");
  });
});

describe("the box's buttons sit in one row or two", () => {
  test("a grid sized by the box, with no wrapping container; the options above the buttons until there is room", () => {
    const html = box({ working: true, options: createElement("span", null, "OPTIONS") });
    const bar = html.slice(html.indexOf("data-composer-bar"), html.indexOf("</textarea>") > html.indexOf("data-composer-bar") ? undefined : html.length);
    expect(html).toContain("@container/box");
    expect(/data-composer-bar="" class="([^"]*)"/.exec(html)![1]).not.toContain("flex");
    expect(bar).toMatch(/row-start-1[^"]*@\[64rem\]\/box:col-start-2[^"]*"><div class="flex min-w-0 flex-1[^"]*"><span>OPTIONS/);
    // Every button group starts on the second row and joins the first one only in a wide box.
    expect(bar.match(/row-start-2 [^"]*@\[64rem\]\/box:row-start-1|row-start-2 @\[64rem\]\/box:row-start-1/g)).toHaveLength(4);
  });
});

describe("a 320 px phone: the mic never covers the camera", () => {
  test("under 22rem options, switch and buttons each take a row, so nothing above the buttons sizes their columns", () => {
    const html = box({ working: true, options: createElement("span", null, "OPTIONS") });
    // Full-width rows span the flexible column, which keeps them out of the button columns' widths.
    expect(html).toMatch(/class="col-span-5 col-start-1 row-start-1 [^"]*"><div class="flex min-w-0 flex-1[^"]*"><span>OPTIONS/);
    expect(html).toMatch(/class="[^"]*@max-\[22rem\]\/box:col-span-5 @max-\[22rem\]\/box:col-start-1 @max-\[22rem\]\/box:row-start-2 [^"]*"><span class="group\/tip[^>]*><span role="radiogroup"/);
    // The three button slots (+ and camera, voice, Send) move together to the third row.
    const slots = [...html.matchAll(/class="(col-start-[135] row-start-2 [^"]*)"/g)].map((m) => m[1]!);
    expect(slots).toHaveLength(3);
    for (const slot of slots) expect(slot).toContain("@max-[22rem]/box:row-start-3 ");
    expect(slots[1]).toContain("@max-[22rem]/box:[&amp;&gt;span]:flex-wrap ");
    expect(html.match(/OPTIONS/g)).toHaveLength(1);
  });

  test("from 22rem to 26rem the switch stands in the options line and the buttons share one bottom line", () => {
    const html = box({ working: true, options: createElement("span", null, "OPTIONS") });
    // Two copies, and at every width exactly one is not display:none.
    expect(html.match(/role="radiogroup"/g)).toHaveLength(2);
    expect(html).toContain('<span>OPTIONS</span><div class="ml-auto flex-none @[26rem]/box:hidden @max-[22rem]/box:hidden">');
    expect(html).toMatch(/class="col-span-2 col-start-4 row-start-1 [^"]* @\[22rem\]\/box:@max-\[26rem\]\/box:hidden"/);
    const slots = [...html.matchAll(/class="(col-start-[135] row-start-2 [^"]*)"/g)].map((m) => m[1]!);
    expect(slots).toHaveLength(3);
    for (const slot of slots) expect(slot).toContain("@max-[26rem]/box:self-end ");
    // The voice buttons take the switch's empty column too, so Send follows them without a hole.
    // An end line, not a span: a span would override col-start and let the grid place the cell itself.
    expect(slots[1]).toContain("@max-[26rem]/box:col-end-5 ");
  });

  test("recording there puts the time under the stop icon", async () => {
    const { TalkButton } = await import("../src/web/components/mic.button.tsx");
    const html = renderToStaticMarkup(createElement(TalkButton, { talk: { mic: { state: "recording", elapsed: 5, toggle: noop }, noting: false, talking: false } } as never));
    expect(html).toContain("@max-[22rem]/box:flex-col @max-[22rem]/box:gap-0 @max-[22rem]/box:px-0");
  });
});

describe("E4 and S5: Ask or Do it", () => {
  test("one switch next to Send, on Do it", () => {
    const html = box();
    expect(html).not.toContain("Question only");
    expect(html).not.toContain("Send to team");
    expect(html).toMatch(/role="radiogroup"/);
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="do"|<input[^>]*value="do"[^>]*checked=""/);
    expect(html).not.toMatch(/<input[^>]*checked=""[^>]*value="ask"|<input[^>]*value="ask"[^>]*checked=""/);
  });

  test("a box that cannot ask has no switch", () => {
    expect(box({ allowQuestion: false })).not.toContain('role="radiogroup"');
  });
});

describe("S2: \"Don't ask\" for this task only", () => {
  const mode = { shown: "default", isDefault: true, running: null, usual: "default", onPick: noop };
  const checked = (html: string) => [...html.matchAll(/role="menuitemradio" aria-checked="true"[^>]*>[\s\S]*?flex-1">([^<]*)</g)].map((x) => x[1]);
  test("one more choice under the modes, with the mode it goes back to", () => {
    const html = options({ mode: { ...mode, task: { on: false, back: "default", onPick: noop } } });
    expect(html).toContain("For this task only, then back to Ask first");
    expect(checked(html)).toContain("Ask first");
    expect(html).toContain('aria-label="Mode: Ask first (default)"');
  });
  test("while it is on the button says so, and \"Don't ask\" for good is not the chosen one", () => {
    const html = options({ mode: { ...mode, shown: "bypassPermissions", isDefault: false, task: { on: true, back: "default", onPick: noop } } });
    expect(html).toContain('aria-label="Mode: Don&#x27;t ask, this task"');
    expect(checked(html)).toContain("Don&#x27;t ask, this task");
    expect(checked(html)).not.toContain("Don&#x27;t ask");
  });
  test("one line says when it went back and why, until he writes again", async () => {
    const { modeBackLine } = await import("../src/web/lib/workspace.task.mode.ts");
    const back = { at: 1000, why: "done" as const, to: "default" as const };
    expect(modeBackLine(back, [{ role: "user", at: 900 }])).toMatch(/^Back to Ask first at .+: the task is done\.$/);
    expect(modeBackLine(back, [{ role: "user", at: 1100 }])).toBeNull();
    expect(modeBackLine(undefined, [])).toBeNull();
  });
});

describe("S1: plain names for the modes", () => {
  test("stored values stay, the words are plain and all different", () => {
    expect(model.MODES.map((m) => [m.value, m.label])).toEqual([
      ["default", "Ask first"], ["acceptEdits", "Edit without asking"], ["plan", "Plan only"],
      ["auto", "Ask when risky"], ["dontAsk", "Only what's allowed"], ["bypassPermissions", "Don't ask"],
    ]);
    expect(model.modeLabel(null)).toBe("Default");
  });

  test("Don't ask says what is still guarded; the sandbox warning is in the details", () => {
    const html = options();
    expect(html).toContain("Still guarded");
    for (const line of model.STILL_GUARDED ?? ["-"]) expect(html).toContain(line.replaceAll("'", "&#x27;"));
    // One step deeper than the modes: its own panel, not a warning on every row.
    expect(/aria-label="Mode"[\s\S]*?role="menuitem"/.exec(html)?.[0]).not.toContain("sandbox");
    expect(html).toMatch(/aria-label="Still guarded in &quot;Don&#x27;t ask&quot;"[\s\S]*not a sandbox/);
    expect(html).not.toContain("Bypass");
  });

  test("Don't ask still asks for a yes, unless the chat already runs in it", () => {
    expect(chips.needsYes("bypassPermissions", null)).toBe(true); // shown as the default, never picked: as before
    expect(chips.needsYes("bypassPermissions", "plan")).toBe(true);
    expect(chips.needsYes("bypassPermissions", "bypassPermissions")).toBe(false);
    expect(chips.needsYes("plan", null)).toBe(false);
  });
});

describe("S3: the mode that will really apply", () => {
  const key = (value: unknown, source: string | null = "user", overridden: unknown[] = []) => ({ key: "permissions.defaultMode", value, source, overridden });
  const settings = (...effective: unknown[]) => ({ effective });
  const presets = (active: string | null, notes: string[] = []) => ({ active, notes });
  const resolve = async () => (await import("../src/web/lib/workspace.defaults.ts").catch(() => null))?.defaultModeOf as ((s: unknown, p: unknown) => string | null) | undefined;

  test("read from the settings Claude Code will read", async () => {
    const of = await resolve();
    expect(of?.(settings(key("bypassPermissions")), presets("skip"))).toBe("bypassPermissions");
    expect(of?.(settings(key("manual")), presets("manual"))).toBe("default");
    expect(of?.(settings(key("plan", "project", [{ scope: "user", value: "bypassPermissions" }])), presets("skip"))).toBe("plan");
    expect(of?.(settings(key(undefined, null)), presets("auto"))).toBe("auto");
    const off = settings(key("bypassPermissions"), { key: "permissions.disableBypassPermissionsMode", value: "disable", source: "managed", overridden: [] });
    expect(of?.(off, presets("skip"))).toBe("auto");
    expect(of?.(off, presets("skip", ["Auto isn't available here"]))).toBe("acceptEdits");
    expect(of?.(off, undefined)).toBeNull();
  });

  test("never guessed: unread settings, Auto that may not be there, a project file that is ignored", async () => {
    const of = await resolve();
    expect(of?.(undefined, presets("skip"))).toBeNull();
    expect(of?.(settings(key(undefined, null)), undefined)).toBeNull();
    expect(of?.(settings(key("auto")), presets("auto", ["Auto isn't available here"]))).toBeNull();
    expect(of?.(settings(key("bypassPermissions", "project", [{ scope: "user", value: "plan" }])), presets("plan"))).toBeNull();
  });

  test("a running chat shows what it runs in; a sleeping one its pick, else the default", async () => {
    const shown = (await import("../src/web/lib/workspace.defaults.ts").catch(() => null))?.modeShown;
    expect(shown?.({ changed: null, running: "plan", picked: undefined, live: true, usual: "default" })).toEqual({ shown: "plan", isDefault: false });
    expect(shown?.({ changed: null, running: "plan", picked: undefined, live: false, usual: "default" })).toEqual({ shown: "default", isDefault: true });
    expect(shown?.({ changed: null, running: "plan", picked: "acceptEdits", live: false, usual: "default" })).toEqual({ shown: "acceptEdits", isDefault: false });
    expect(shown?.({ changed: null, running: null, picked: undefined, live: true, usual: "bypassPermissions" })).toEqual({ shown: "bypassPermissions", isDefault: true });
    expect(shown?.({ changed: "plan", running: null, picked: undefined, live: false, usual: "default" })).toEqual({ shown: "plan", isDefault: false });
  });
});

describe("S17: the real model name", () => {
  test("its name with (default); only Default while it is not known", () => {
    expect(model.modelShort(undefined)).toBe("Default");
    expect(options({ model: { picked: undefined, name: undefined, busy: false, onPick: noop } })).toContain('aria-label="Model: Default"');
    expect(options({ model: { picked: "sonnet", name: "sonnet", busy: false, onPick: noop } })).toContain('aria-label="Model: Sonnet"');
  });

  test("a role's model comes from the agents list, plain Claude's from the settings", async () => {
    const of = (await import("../src/web/lib/workspace.defaults.ts").catch(() => null))?.defaultModelOf;
    const agents = { items: [{ name: "manager", model_id: "claude-opus-5-6" }] } as never;
    const settings = { effective: [{ key: "model", value: "claude-sonnet-5", source: "user", overridden: [] }] } as never;
    expect(of?.("manager", agents, settings)).toBe("claude-opus-5-6");
    expect(of?.("claude", agents, settings)).toBe("claude-sonnet-5");
    expect(of?.("frontend-manager", agents, settings)).toBeUndefined();
    expect(of?.("claude", agents, undefined)).toBeUndefined();
  });
});

describe("T-2494: the keys of the message box", () => {
  type Node = { tagName?: string; childNodes: Node[] } & Record<string, unknown>;
  type Fn = (e: object) => void;
  const g = globalThis as unknown as Record<string, unknown>;
  const old = { fetch: globalThis.fetch, Element: Object.getOwnPropertyDescriptor(g, "Element") };
  /** A place with its own keys (the terminal). */
  class OwnKeys { closest() { return this; } }
  let restore = () => {};
  let heard: [string, Fn][] = [];
  let write = true;
  const roots: Root[] = [];

  beforeAll(() => {
    restore = installTinyDom();
    Object.assign(window, {
      addEventListener: (type: string, fn: Fn) => void heard.push([type, fn]),
      removeEventListener: (type: string, fn: Fn) => { heard = heard.filter(([t, f]) => t !== type || f !== fn); },
    });
    g.Element = OwnKeys;
    // One answer for every read the box makes: the session, the settings, the ideas.
    globalThis.fetch = (async () => Response.json({ token: "t", write, settings: [], open: [], discussed: [], deleted: [], items: [] })) as unknown as typeof fetch;
  });
  beforeEach(() => { write = true; resetSession(); });
  afterEach(() => {
    for (const r of roots.splice(0)) flushSync(() => r.unmount());
    setOverrides([]);
    Object.assign(document, { activeElement: null, querySelectorAll: () => [] });
  });
  afterAll(async () => {
    await Bun.sleep(20); // React's last effects still read `window`
    globalThis.fetch = old.fetch;
    if (old.Element) Object.defineProperty(g, "Element", old.Element); else delete g.Element;
    restore();
  });

  const all = (n: Node, tag: string): Node[] => [...(n.tagName === tag ? [n] : []), ...n.childNodes.flatMap((c) => all(c, tag))];
  const propsOf = (n: Node) => n[Object.keys(n).find((k) => k.startsWith("__reactProps$"))!] as Record<string, unknown>;

  /** A mounted box, with what its keys did. */
  async function mount(over: Record<string, unknown> = {}) {
    const host = tinyBox() as unknown as Node;
    const root = createRoot(host as unknown as HTMLElement);
    roots.push(root);
    flushSync(() => root.render(createElement(WorkspaceComposer, { allowQuestion: true, onSend: noop, working: false, onStop: noop, onNewChat: noop, meta: EMPTY_META, attach, placeholder: "Reply", ...over } as never)));
    await Bun.sleep(20);
    const textarea = all(host, "TEXTAREA")[0]!;
    const did = { focus: 0, picker: 0, caret: -1 };
    textarea.value ??= ""; // as a real textarea has it
    textarea.focus = () => void did.focus++;
    textarea.setSelectionRange = (at: number) => void (did.caret = at);
    all(host, "INPUT").find((i) => propsOf(i).type === "file")!.click = () => void did.picker++;
    /** Whether Ask is chosen in each switch drawn. */
    const asks = () => all(host, "INPUT").filter((i) => propsOf(i).value === "ask").map((i) => propsOf(i).checked);
    const type = (text: string) => flushSync(() => (propsOf(textarea).onChange as Fn)({ target: { value: text } }));
    return { textarea, did, asks, type, text: () => propsOf(textarea).value };
  }
  /** A keydown as the window gets it; true when it was taken (nothing is typed). */
  function key(letter: string, over: object = {}, up = true): boolean {
    let taken = false;
    const e = { key: "Œ", code: `Key${letter}`, altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, isComposing: false, repeat: false, target: null, preventDefault: () => { taken = true; }, ...over };
    flushSync(() => { for (const [t, fn] of [...heard]) if (t === "keydown") fn(e); });
    if (up) for (const [t, fn] of [...heard]) if (t === "keyup") fn(e);
    return taken;
  }

  test("the height is counted again when the box's width changes, not when only its height does", async () => {
    const kept = g.ResizeObserver, seen: (() => void)[] = [];
    g.ResizeObserver = class { constructor(look: () => void) { seen.push(look); } observe() {} disconnect() {} };
    try {
      const { textarea, type } = await mount();
      const el = textarea as unknown as { clientWidth: number; scrollHeight: number; style: { height: string } };
      let width = 600;
      Object.defineProperty(el, "clientWidth", { get: () => width });
      const resize = async (content: number) => { el.scrollHeight = content; flushSync(() => seen.forEach((look) => look())); await Bun.sleep(5); return el.style.height; };
      type("four lines of text");
      expect(await resize(76)).toBe("76px");
      width = 300;
      expect(await resize(96)).toBe("96px");
      expect(await resize(120)).toBe("96px"); // the same width: nothing is counted
      width = 100;
      expect(await resize(500)).toBe("200px");
    } finally {
      g.ResizeObserver = kept;
    }
  });

  test("⌥⇧M goes to the box, the caret at the end", async () => {
    const box = await mount();
    box.type("halo");
    expect(key("M")).toBe(true);
    expect(box.did).toMatchObject({ focus: 1, caret: 4 });
  });

  test("⌥⇧Q flips the switch and back, both copies of it, and leaves the text", async () => {
    const box = await mount();
    box.type("halo");
    expect(box.asks()).toEqual([false, false]);
    expect(key("Q")).toBe(true);
    expect([box.asks(), box.text(), box.did.focus, box.did.caret]).toEqual([[true, true], "halo", 0, -1]);
    key("Q");
    expect(box.asks()).toEqual([false, false]);
  });

  test("without the switch ⌥⇧Q is left alone", async () => {
    await mount({ allowQuestion: false });
    expect(key("Q")).toBe(false);
  });

  test("⌥⇧U opens the picker once; a held key types nothing, also after Alt is up", async () => {
    const box = await mount();
    expect([key("U", {}, false), key("U", { repeat: true }, false), key("U", { repeat: true, altKey: false, shiftKey: false }, false)]).toEqual([true, true, true]);
    expect(box.did.picker).toBe(1);
  });

  test("a read-only page, a blocked box, the terminal and a dialog without a box: nothing acts", async () => {
    const none = () => ["M", "Q", "U"].map((k) => key(k));
    const blocked = await mount({ blockedReason: "Host is down" });
    expect([none(), blocked.did.focus, blocked.did.picker]).toEqual([[false, false, false], 0, 0]);
    flushSync(() => roots.pop()!.unmount());
    write = false;
    resetSession();
    const readOnly = await mount();
    expect([none(), readOnly.did.focus, readOnly.did.picker]).toEqual([[false, false, false], 0, 0]);
    flushSync(() => roots.pop()!.unmount());
    write = true;
    resetSession();
    const box = await mount();
    expect(["M", "Q", "U"].map((k) => key(k, { target: new OwnKeys() }))).toEqual([false, false, false]);
    Object.assign(document, { querySelectorAll: () => [{ closest: () => null, contains: () => false }] });
    expect([none(), box.did.focus, box.did.picker]).toEqual([[false, false, false], 0, 0]);
  });

  test("of two boxes the one with the focus takes the key, else the newest", async () => {
    const first = await mount(), second = await mount();
    key("M");
    expect([first.did.focus, second.did.focus]).toEqual([0, 1]);
    Object.assign(document, { activeElement: first.textarea });
    key("M");
    expect([first.did.focus, second.did.focus]).toEqual([1, 1]);
  });

  test("his own key takes the place of the default", async () => {
    const box = await mount();
    setOverrides(["question=Alt+Shift+KeyX"]);
    expect([key("Q"), box.asks()]).toEqual([false, [false, false]]);
    expect([key("X"), box.asks()]).toEqual([true, [true, true]]);
  });

  test("the last box to leave takes the listener along", async () => {
    await mount();
    flushSync(() => roots.pop()!.unmount());
    expect(key("M")).toBe(false);
  });
});

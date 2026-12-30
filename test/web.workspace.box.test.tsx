import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as chips from "../src/web/components/workspace.chips.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import * as model from "../src/web/lib/workspace.model.ts";

// T-1053 E1-E4, S1, S3, S5, S17: the message box has five controls, and each says what it does.

// test-only fixtures
const noop = () => {};
const attach = { items: [], notice: null, add: async () => {}, remove: noop, clear: noop, uploading: false, failed: false };
const box = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(WorkspaceComposer, {
  managerId: "m1", allowQuestion: true, onSend: noop, working: false, onStop: noop, onNewChat: noop, meta: EMPTY_META, attach, placeholder: "Reply", ...over,
} as never));
test("what goes above the box stands directly on it", () => {
  expect(box({ above: createElement("i", { id: "above" }) })).toContain('<i id="above"></i><div class="group/composer ');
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
  test("the box has +, camera, mic, conversation, the voice menu, and Send; nothing else", () => {
    expect(onScreen(box())).toEqual(["Add files", "Take a screenshot", "Talk", "Conversation", "More ways to use your voice", "Send message"]);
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
  test("one mic to dictate, conversation beside it and still in the menu", () => {
    const html = box();
    expect(html).toContain('aria-label="Conversation: talk back and forth"');
    expect(html.match(/aria-label="Talk"/g)).toHaveLength(1);
    expect(onScreen(html)).toContain("Conversation");
  });

  test("without a running conversation or a chat to talk to, the button only dictates", () => {
    const html = box({ managerId: undefined });
    expect(html).toContain('aria-label="Talk"');
    expect(html).not.toContain("Conversation:");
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
    expect(html("asking")).toMatch(/aria-label="Cancel" title="Cancel"/);
    expect(tip()).toBe("Cancel");
    try {
      setCurrentLang("id");
      expect(html("asking")).toMatch(/aria-label="Batal" title="Batal"/);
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
    expect(of?.(settings(key("bypassPermissions"), { key: "permissions.disableBypassPermissionsMode", value: "disable", source: "managed", overridden: [] }), presets("skip"))).toBe("default");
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

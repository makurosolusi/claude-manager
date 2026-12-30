import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceButton, VoiceMenu, VoiceNote, VoiceToggles } from "../src/web/components/voice.button.tsx";
import { applyFrame, REPLIES_SAY, viewOf,VOICE_KEY_HREF, type RepliesState, type RepliesView } from "../src/web/lib/voice.replies.ts";

const noop = () => {};
/** While dictating no speaker stands beside the mic, so the menu has the entry in every state. */
const render = (view: RepliesView | null, setUp?: string, dictating = true) => renderToStaticMarkup(createElement(VoiceMenu, { replies: { view, turnOn: noop, turnOff: noop }, setUp, dictating }));
const on: RepliesView = { on: true, ready: true, why: null, idle: false };
const frame = (o: Record<string, unknown>) => ({ type: "voiceMode", id: "e1", managerId: "m1", scope: "web", on: true, ready: true, at: 1, ...o });

describe("voice replies in the voice menu", () => {
  test("the entry says in words whether answers are read aloud, with a 44 px phone tap area", () => {
    const html = render(on);
    expect(html).toContain('aria-label="Voice replies: on, answers are read aloud"');
    expect(html).toContain("min-h-11");
    expect(render({ ...on, on: false })).toContain('aria-label="Voice replies: off"');
  });

  test("on while voice doesn't work here yet: a calm line with a link to the Voice page, and it can still be turned off", () => {
    const html = render({ ...on, ready: false, why: "add the speech key in Settings" }, VOICE_KEY_HREF);
    expect(html).toContain(`href="${VOICE_KEY_HREF}"`);
    expect(VOICE_KEY_HREF).toBe("#/settings/voice");
    expect(html).toContain("Voice doesn&#x27;t work on this computer yet.");
    expect(html).not.toContain("speech key");
    expect(html).toContain('aria-label="Voice replies: on, once voice is set up"');
  });

  test("an unknown host has no entry; set-up is not mentioned when nothing is missing", () => {
    expect(render(null)).not.toContain("Voice replies");
    expect(render(on)).not.toContain("set up");
  });

  test("the entry turns it on when off and off when on", () => {
    const calls: string[] = [];
    const press = (view: RepliesView) => {
      const menu = VoiceMenu({ replies: { view, turnOn: () => calls.push("on"), turnOff: () => calls.push("off") }, dictating: true }) as unknown as { props: { children: ({ props: { name?: string; onSelect: () => void } } | false | undefined)[] } };
      const entry = menu.props.children.find((c) => c && c.props.name === "Voice replies");
      if (entry) entry.props.onSelect();
    };
    press({ ...on, on: false });
    press(on);
    expect(calls).toEqual(["on", "off"]);
  });

  test("no entry while the speaker stands beside the mic; off or not set up keeps it", () => {
    expect(render(on, undefined, false)).not.toContain("Voice replies");
    expect(render({ ...on, on: false }, undefined, false)).toContain('aria-label="Voice replies: off"');
    expect(render({ ...on, ready: false }, undefined, false)).toContain('aria-label="Voice replies: on, once voice is set up"');
  });

  test("a quiet-stretch switch-off says so in plain words, until it is closed", () => {
    const html = renderToStaticMarkup(createElement(VoiceNote, { text: REPLIES_SAY("en").idle, href: null, onDismiss: noop }));
    expect(html).toContain("Voice replies turned off after a quiet stretch");
    expect(html).toContain('aria-label="Dismiss"');
  });
});

describe("conversation and voice replies beside the microphone", () => {
  const conversation = { busy: false, start: noop };
  const buttons = (view: RepliesView | null, conv: typeof conversation | undefined = conversation) => renderToStaticMarkup(createElement(VoiceToggles, { conversation: conv, replies: { view, turnOn: noop, turnOff: noop } }));
  const tags = (html: string) => html.match(/<button[^>]*>/g) ?? [];

  test("each is its own button; voice replies says whether it is on, to eyes and screen readers", () => {
    const [conv, replies] = tags(buttons(on));
    expect(conv).toContain('aria-label="Conversation"');
    expect(replies).toContain('aria-label="Voice replies: on, answers are read aloud"');
    expect(replies).toContain('aria-pressed="true"');
    expect(replies).toContain("bg-tone-info-bg");
    const off = tags(buttons({ ...on, on: false }))[1]!;
    expect(off).toContain('aria-pressed="false"');
    expect(off).not.toContain("bg-tone-info-bg");
  });

  test("on a phone only a switched-on speaker is shown", () => {
    const [conv, speaker] = tags(buttons(on));
    expect(conv).toContain("max-sm:hidden");
    expect(speaker).not.toContain("max-sm:hidden");
    for (const b of tags(buttons({ ...on, on: false }))) expect(b).toContain("max-sm:hidden");
  });

  test("a click turns replies on or off; before voice works it opens the voice settings instead", () => {
    const calls: string[] = [];
    const click = (view: RepliesView) => {
      const toggles = VoiceToggles({ replies: { view, turnOn: () => calls.push("on"), turnOff: () => calls.push("off") } }) as unknown as { props: { children: (false | undefined | { props: { children: { props: { onClick: () => void } } } })[] } };
      toggles.props.children.find((c) => !!c)!.props.children.props.onClick();
    };
    const before = Object.getOwnPropertyDescriptor(globalThis, "location");
    const location = { hash: "" };
    Object.defineProperty(globalThis, "location", { value: location, configurable: true });
    try {
      click({ ...on, on: false, ready: false });
      click(on);
      expect(location.hash).toBe("");
      click({ ...on, ready: false });
      expect(location.hash).toBe(VOICE_KEY_HREF);
      expect(calls).toEqual(["on", "off"]);
    } finally {
      if (before) Object.defineProperty(globalThis, "location", before);
      else Reflect.deleteProperty(globalThis, "location");
    }
  });

  test("the message box has them next to the microphone", () => {
    const html = renderToStaticMarkup(createElement(VoiceButton, { managerId: "m1", canConverse: true, canSwitch: true, working: false, send: () => undefined, onText: noop }));
    expect(html.indexOf('aria-label="Conversation"')).toBeGreaterThan(html.indexOf('aria-label="Talk"'));
  });
});

describe("voice replies state", () => {
  test("viewOf reads this manager's switch and the key state from the host", () => {
    const s: RepliesState = { web: { m1: { on: true, at: 1, by: "owner" }, m2: { on: false, at: 1, by: "owner" } }, ready: false, why: "no key" };
    expect(viewOf(s, "m1")).toEqual({ on: true, ready: false, why: "no key", idle: false });
    expect(viewOf(s, "m2").on).toBe(false);
    expect(viewOf(s, "m3").on).toBe(false);
  });

  test("frames for this web conversation apply; others are ignored", () => {
    expect(applyFrame(null, frame({}), "m1")).toEqual({ on: true, ready: true, why: null, idle: false });
    expect(applyFrame(on, frame({ managerId: "m2", on: false }), "m1")).toBe(on);
    expect(applyFrame(on, frame({ scope: "telegram", managerId: null, on: false }), "m1")).toBe(on);
    expect(applyFrame(on, { type: "voice", id: "x" }, "m1")).toBe(on);
    expect(applyFrame(on, frame({ on: false }), "m1")).toMatchObject({ on: false, idle: false });
  });

  test("an off frame with reason idle sets the quiet-stretch note; turning on again clears it", () => {
    const idle = applyFrame(on, frame({ on: false, reason: "idle" }), "m1");
    expect(idle).toMatchObject({ on: false, idle: true });
    expect(applyFrame(idle, frame({ on: true }), "m1")).toMatchObject({ on: true, idle: false });
  });

  test("a frame without a key marks it not ready", () => {
    expect(applyFrame(on, frame({ ready: false }), "m1")).toMatchObject({ on: true, ready: false });
  });
});

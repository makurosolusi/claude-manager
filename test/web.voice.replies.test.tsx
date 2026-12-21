import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceRepliesChipView } from "../src/web/components/voice.replies.chip.tsx";
import { applyFrame, IDLE_OFF_TEXT, viewOf, VOICE_KEY_HREF, type RepliesState, type RepliesView } from "../src/web/lib/voice.replies.ts";

const noop = () => {};
const render = (view: RepliesView | null) => renderToStaticMarkup(createElement(VoiceRepliesChipView, { view, onTurnOn: noop, onTurnOff: noop, onDismiss: noop }));
const on: RepliesView = { on: true, ready: true, why: null, idle: false };
const frame = (o: Record<string, unknown>) => ({ type: "voiceMode", id: "e1", managerId: "m1", scope: "web", on: true, ready: true, at: 1, ...o });

describe("voice replies chip", () => {
  test("on: a speaker button named Voice replies that turns it off, with a 44 px phone tap area", () => {
    const html = render(on);
    expect(html).toContain("Voice replies");
    expect(html).toContain("<svg");
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*title="Voice replies are on\. Click to turn off"/);
    expect(html).toContain("max-sm:min-h-11");
    expect(html).toMatch(/<button[^>]*class="[^"]*tone-info[^"]*"/);
    expect(html).not.toContain("claude-manager");
  });

  test("on without the speech key: a warning link to the key field", () => {
    const html = render({ ...on, ready: false, why: "add the speech key in Settings" });
    expect(html).toContain(`href="${VOICE_KEY_HREF}"`);
    expect(VOICE_KEY_HREF).toBe("#/settings/voice?focus=voice-key");
    expect(html).toContain("text-tone-warning-fg");
    expect(html).not.toContain("<button");
  });

  test("off: a muted toggle (aria-pressed false); an unknown host shows nothing", () => {
    const html = render({ ...on, on: false });
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*title="Voice replies are off\. Click to turn on"/);
    expect(html).toContain("max-sm:min-h-11");
    expect(render(null)).toBe("");
  });

  test("the toggle calls turn-on when off and turn-off when on", () => {
    const calls: string[] = [];
    const handlers = { onTurnOn: () => calls.push("on"), onTurnOff: () => calls.push("off"), onDismiss: noop };
    const press = (view: RepliesView) => (VoiceRepliesChipView({ view, ...handlers }) as unknown as { props: { onClick: () => void } }).props.onClick();
    press({ ...on, on: false });
    press(on);
    expect(calls).toEqual(["on", "off"]);
  });

  test("a quiet-stretch switch-off says so in plain words beside the toggle", () => {
    const html = render({ on: false, ready: true, why: null, idle: true });
    expect(html).toContain("Voice replies turned off after a quiet stretch");
    expect(IDLE_OFF_TEXT).toBe("Voice replies turned off after a quiet stretch");
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-label="Close this note"');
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

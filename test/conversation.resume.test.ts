import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { endedOnPurpose, forgetOn, rememberOn, RESUME_MS, resumeKey, resumeLeft } from "../src/web/lib/conversation.resume.ts";
import { CONV_SAY } from "../src/web/lib/conversation.vad.ts";
import { CONV_BUTTON_SAY, RESUME_CHIP } from "../src/web/components/conversation.button.tsx";
import { VoiceButton } from "../src/web/components/voice.button.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// T-823: a reload within RESUME_MS of the conversation being on offers one click to resume it; a deliberate end forgets it.

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m };
};

describe("remembering a conversation across a reload", () => {
  test("on within the window: offered for the time left; per chat; gone after the window", () => {
    const s = memory();
    expect(resumeLeft("m1", 1000, s)).toBe(0); // never on
    rememberOn("m1", 1000, s);
    expect(resumeLeft("m1", 1000 + 60_000, s)).toBe(RESUME_MS - 60_000);
    expect(resumeLeft("m2", 1000 + 60_000, s)).toBe(0); // another chat
    expect(resumeLeft("m1", 1000 + RESUME_MS, s)).toBe(0);
    rememberOn("m1", 1000 + RESUME_MS, s); // still on later: the newest time counts
    expect(resumeLeft("m1", 1000 + RESUME_MS + 1, s)).toBe(RESUME_MS - 1);
  });

  test("a deliberate end (button or Esc, end words) forgets it; a reload, a hidden tab or an error keeps it", () => {
    expect([endedOnPurpose(CONV_SAY.stopped), endedOnPurpose(CONV_SAY.words)]).toEqual([true, true]);
    expect([CONV_SAY.hidden, CONV_SAY.quiet, CONV_SAY.errors, CONV_SAY.notSent, null].map(endedOnPurpose)).toEqual([false, false, false, false, false]);
    const s = memory();
    rememberOn("m1", 1000, s);
    forgetOn("m1", s);
    expect(resumeLeft("m1", 1001, s)).toBe(0);
  });

  test("an unreadable or future value, or a storage that throws, offers nothing", () => {
    const s = memory();
    s.setItem(resumeKey("m1"), "nonsense");
    expect(resumeLeft("m1", 1000, s)).toBe(0);
    s.setItem(resumeKey("m1"), "5000");
    expect(resumeLeft("m1", 1000, s)).toBe(0);
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("denied"); } };
    expect(resumeLeft("m1", 1000, broken)).toBe(0);
    expect(() => { rememberOn("m1", 1000, broken); forgetOn("m1", broken); }).not.toThrow();
  });
});

describe("the resume prompt", () => {
  const g = globalThis as Record<string, unknown>;
  const had = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  afterEach(() => {
    closeManagersSocket(); // the render opened it; its reconnect would fail in a later file
    if (had) Object.defineProperty(globalThis, "sessionStorage", had); else delete g.sessionStorage;
  });
  const render = () => renderToStaticMarkup(createElement(VoiceButton, { managerId: "m-1", canConverse: true, canSwitch: true, working: false, send: () => undefined, onText: () => undefined }));

  test("shows as a quiet chip beside the button after a reload within the window, not otherwise", () => {
    const s = memory();
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: s });
    const label = CONV_BUTTON_SAY("en").resume;
    expect(render()).not.toContain(label);
    rememberOn("m-1", Date.now() - 60_000, s);
    const html = render();
    expect(html).toContain(label);
    expect(html).toContain(RESUME_CHIP);
    rememberOn("m-1", Date.now() - RESUME_MS - 1, s);
    expect(render()).not.toContain(label);
  });
});

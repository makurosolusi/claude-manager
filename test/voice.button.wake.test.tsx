import { afterEach, describe, expect, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { VoiceControls, VoiceNote } from "../src/web/components/voice.button.tsx";
import { ariaKeys } from "../src/web/lib/shortcuts.keys.ts";
import type { RepliesView } from "../src/web/lib/voice.replies.ts";
import type { WakeState } from "../src/web/lib/wake.app.ts";

// The ear in the message box's row (T-2760).

type Props = ComponentProps<typeof VoiceControls>;
type MicState = Props["talk"]["mic"]["state"];

const noop = () => {};
const off: RepliesView = { on: false, ready: true, why: null, idle: false };
const on: RepliesView = { ...off, on: true };

interface Case { wake?: WakeState; who?: string; turned?: boolean; muted?: boolean; view?: RepliesView; mic?: MicState; canConverse?: boolean; conv?: Props["conv"]["state"] }
const render = ({ wake = "off", who, turned, muted, view = off, mic = "idle", canConverse = true, conv = "off" }: Case = {}) => renderToStaticMarkup(createElement(VoiceControls, {
  talk: { mic: { state: mic, elapsed: 0, message: null, code: null, toggle: noop, discard: noop, dismiss: noop }, noting: false, talking: false },
  conv: { state: conv, hearing: false, pause: null, resumable: false, sendNow: noop, resume: noop, start: noop, stop: noop },
  replies: { view, turnOn: noop, turnOff: noop },
  wake: { on: wake !== "off", state: wake, who, turned, muted, toggle: noop },
  managed: true, canConverse, micBusy: mic !== "idle", onMenu: noop, note: null,
}));

const buttons = (html: string) => (html.match(/<button[^>]*>/g) ?? []).filter((b) => !b.includes('role="menuitem"'));
const label = (b: string) => /aria-label="([^"]*)"/.exec(b)?.[1];
const ear = (html: string) => buttons(html).find((b) => label(b) === "Call the manager" || label(b) === "Panggil manager");
const lit = (b: string) => /(?<![\w:-])bg-tone-info-bg/.test(b);
const shownOnPhone = (b: string) => !/(?<![\w-])max-sm:hidden/.test(b);
const chip = (html: string) => /<span role="status"[^>]*>([^<]*)<\/span>/.exec(html)?.[1];
const entries = (html: string) => (html.match(/role="menuitem"/g) ?? []).length;

afterEach(() => setCurrentLang("en"));

describe("the ear in the row", () => {
  test("off: unpressed, unlit, no chip; between Conversation and the speaker; it says what it does and its key", () => {
    const html = render();
    expect(buttons(html).map(label).slice(0, 4)).toEqual(["Talk", "Conversation", "Call the manager", "Voice replies: off"]);
    expect(ear(html)).toContain('aria-pressed="false"');
    expect(ear(html)).toContain(`aria-keyshortcuts="${ariaKeys("wake")}"`);
    expect(ear(html)).toContain('data-focus-skip=""');
    expect(lit(ear(html)!)).toBe(false);
    expect(chip(html)).toBeUndefined();
    expect(html).toContain("Listen for “hai manager”");
    expect(html).toContain("Say “hai manager”, or just “manager” after a pause, then your request. While it is on, the answers in this chat are read aloud.");
  });

  test("on and waiting: pressed and lit like the speaker, no chip, no pulse", () => {
    const html = render({ wake: "waiting", view: on });
    expect(ear(html)).toContain('aria-pressed="true"');
    expect(lit(ear(html)!)).toBe(true);
    expect(ear(html)).not.toMatch(/animate-pulse|(?<![\w:-])opacity-50/);
    expect(chip(html)).toBeUndefined();
    expect(html).toContain("Waiting for “hai manager”. The answers in this chat are read aloud. Click to turn off.");
  });

  test("the ear and the speaker beside it explain each other; the speaker's name stays its plain state", () => {
    const speaker = (html: string) => buttons(html).map(label).find((l) => l?.startsWith("Voice replies"));
    const byEar = render({ wake: "waiting", view: on, turned: true });
    expect(byEar).toContain("Voice replies: on together with the ear, answers are read aloud");
    expect(speaker(byEar)).toBe("Voice replies: on, answers are read aloud");
    expect(render({ wake: "waiting", view: on })).not.toContain("together with the ear"); // his own press
    expect(render({ view: on, turned: true })).not.toContain("together with the ear"); // the ear is off by now
    const byItself = render({ wake: "waiting" }); // off after 6 h: his next message is read
    expect(byItself).toContain("The answers in this chat are read aloud. Click to turn off.");
    expect(byItself).not.toContain("Answers are not read");
    expect(render({ wake: "waiting", view: on, muted: true })).not.toContain("Answers are not read"); // another chat's speaker, lit by him
    const muted = render({ wake: "waiting", muted: true });
    expect(muted).toContain("Waiting for “hai manager”. Answers are not read, because the speaker is off. Click to turn off.");
    expect(muted).toContain("Voice replies: off, the ear still listens");
    expect(speaker(muted)).toBe("Voice replies: off");
    expect(lit(ear(muted)!)).toBe(true);
    expect(render()).not.toContain("the ear still listens");
    setCurrentLang("id");
    expect(render({ wake: "waiting", view: on, turned: true })).toContain("Balasan suara: aktif bersama telinga, jawaban dibacakan");
    expect(render({ wake: "waiting", muted: true })).toContain("Jawaban tidak dibacakan karena pengeras suaranya mati.");
  });

  test("the chip stands before the buttons only when it has something to say; only `called` pulses, and not with reduced motion", () => {
    const said = { called: "Go ahead, I&#x27;m listening", writing: "Writing down…", sending: "Sending…", click: "Click once to listen" } as const;
    for (const [state, words] of Object.entries(said) as [WakeState, string][]) {
      const html = render({ wake: state });
      expect(chip(html)).toBe(words);
      expect(html.indexOf('role="status"')).toBeLessThan(html.indexOf('aria-label="Talk"'));
      expect(ear(html)!.includes("motion-safe:animate-pulse")).toBe(state === "called");
      // The same buttons as while waiting, so nothing moves along the row.
      expect(buttons(html).map(label)).toEqual(buttons(render({ wake: "waiting" })).map(label));
    }
    for (const state of ["starting", "waiting", "aside", "elsewhere"] as const) expect(chip(render({ wake: state }))).toBeUndefined();
  });

  test("speaker on and ear on: both lit", () => {
    expect(buttons(render({ wake: "waiting", view: on })).filter(lit).map(label)).toEqual(["Call the manager", "Voice replies: on, answers are read aloud"]);
  });

  test("a call for another manager than this chat's says for whom; the chip looks like the header's sign", () => {
    expect(chip(render({ wake: "called", who: "Amel" }))).toBe("Go ahead, Amel is listening");
    expect(chip(render({ wake: "sending", who: "Amel" }))).toBe("Sending to Amel…");
    expect(chip(render({ wake: "writing", who: "Amel" }))).toBe("Writing down…");
    expect(/<span role="status"[^>]*class="([^"]*)"/.exec(render({ wake: "called" }))![1]).toContain("bg-tone-info/10");
  });

  test("a narrow box: the chip is never cut and the row may wrap", () => {
    setCurrentLang("id");
    const html = render({ wake: "called" });
    expect(chip(html)).toBe("Silakan, saya mendengarkan");
    expect(html).toMatch(/^<span class="[^"]*(?<![\w:-])flex-wrap/);
    const words = /<span role="status"[^>]*class="([^"]*)"/.exec(html)![1]!;
    expect(words).toContain("whitespace-normal");
    expect(words).not.toMatch(/(?<![\w:-])(truncate|whitespace-nowrap)/);
    expect(render({ wake: "waiting" })).not.toMatch(/^<span class="[^"]*(?<![\w:-])flex-wrap/);
  });

  test("aside and elsewhere: pressed but quiet, and the tooltip says why", () => {
    for (const [state, why] of [["aside", "Waits while the microphone is in use"], ["elsewhere", "Another tab is listening"]] as const) {
      const html = render({ wake: state });
      expect(ear(html)).toContain('aria-pressed="true"');
      expect(ear(html)).toMatch(/(?<![\w:-])opacity-50/);
      expect(html).toContain(why);
    }
    expect(ear(render({ wake: "starting" }))).toContain('aria-pressed="true"');
  });

  test("dictating: keeps its place, disabled and unlit; a Conversation takes it away", () => {
    const html = render({ wake: "aside", mic: "recording" });
    expect(ear(html)).toContain('disabled=""');
    expect(lit(ear(html)!)).toBe(false);
    expect(shownOnPhone(ear(html)!)).toBe(false);
    const talking = render({ wake: "aside", conv: "listening" });
    expect(ear(talking)).toBeUndefined();
    expect(entries(talking)).toBe(0);
  });

  test("a chat that cannot converse has no ear, not in the menu either", () => {
    for (const wake of ["off", "called"] as const) {
      const html = render({ wake, canConverse: false });
      expect(html).not.toContain("Call the manager");
      expect(chip(html)).toBeUndefined();
    }
  });

  test("phone: off with replies off is a menu entry with its sentence; off with replies on, or on, it is in the row", () => {
    const folded = render();
    expect(shownOnPhone(ear(folded)!)).toBe(false);
    expect(entries(folded)).toBe(3);
    expect(folded.match(/Say “hai manager”, or just “manager” after a pause, then your request\./g)).toHaveLength(2); // the tooltip and the menu

    const roomy = render({ view: on });
    expect(shownOnPhone(ear(roomy)!)).toBe(true);
    expect(roomy).not.toContain("aria-haspopup");

    const listening = render({ wake: "waiting" });
    expect(shownOnPhone(ear(listening)!)).toBe(true);
    expect(entries(listening)).toBe(2); // Conversation and replies, as before
  });

  test("a note with a very long name stays whole and wraps", () => {
    const text = `Not sent to ${"Amel".repeat(60)}: try again.`;
    const html = renderToStaticMarkup(createElement(VoiceNote, { text, href: null, onDismiss: noop }));
    expect(html).toContain(text);
    expect(html).toContain("min-w-0 flex-1 break-words");
    expect(html).not.toContain("truncate");
  });
});

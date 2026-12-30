import { describe, expect, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceControls } from "../src/web/components/voice.button.tsx";
import type { RepliesView } from "../src/web/lib/voice.replies.ts";

type Props = ComponentProps<typeof VoiceControls>;
type Conv = Props["conv"];
type MicState = Props["talk"]["mic"]["state"];

const noop = () => {};
const off: RepliesView = { on: false, ready: true, why: null, idle: false };
const on: RepliesView = { ...off, on: true };

interface Case { mic?: MicState; conv?: Partial<Conv>; view?: RepliesView | null; canConverse?: boolean }
const render = ({ mic = "idle", conv, view = off, canConverse = true }: Case = {}) => renderToStaticMarkup(createElement(VoiceControls, {
  talk: { mic: { state: mic, elapsed: 0, message: null, code: null, toggle: noop, discard: noop, dismiss: noop }, noting: false, talking: false },
  conv: { state: "off", hearing: false, pause: null, resumable: false, sendNow: noop, resume: noop, start: noop, stop: noop, ...conv },
  replies: { view, turnOn: noop, turnOff: noop },
  managed: true, canConverse, micBusy: mic !== "idle", onMenu: noop, note: null,
}));

/** The box's own controls, without the rows of the menu under the arrow. */
const buttons = (html: string) => (html.match(/<button[^>]*>/g) ?? []).filter((b) => !b.includes('role="menuitem"'));
/** Lit: the info tint or the recording red, not only on hover. */
const lit = (html: string) => buttons(html).filter((b) => /(?<![\w:-])bg-tone-(info|danger)-bg/.test(b));
const label = (b: string) => /aria-label="([^"]*)"/.exec(b)?.[1];
const button = (html: string, name: string) => buttons(html).find((b) => label(b)?.startsWith(name));
/** What a phone shows. */
const phone = (html: string) => buttons(html).filter((b) => !/(?<![\w-])max-sm:hidden/.test(b));

describe("one lit voice control at a time", () => {
  test("1: nothing runs, replies off: mic, waveform, crossed speaker, arrow; none lit", () => {
    const html = render();
    expect(buttons(html).map(label)).toEqual(["Talk", "Conversation", "Voice replies: off", "More ways to use your voice"]);
    expect(html).toContain("lucide-volume-x");
    expect(lit(html)).toHaveLength(0);
  });

  test("2: nothing runs, replies on and ready: only the speaker is lit", () => {
    const html = render({ view: on });
    expect(lit(html).map(label)).toEqual(["Voice replies: on, answers are read aloud"]);
  });

  test("3: replies on but voice not set up: the speaker looks exactly as when off, also on a phone", () => {
    const html = render({ view: { ...on, ready: false } });
    const speaker = button(html, "Voice replies: on, once voice is set up")!;
    const offSpeaker = button(render(), "Voice replies: off")!;
    const classOf = (b: string) => /class="([^"]*)"/.exec(b)?.[1];
    expect(classOf(speaker)).toBe(classOf(offSpeaker)!);
    expect(speaker).not.toMatch(/(?<![\w:-])bg-(accent|tone-info-bg)/);
    expect(speaker).toContain('aria-pressed="false"');
    // The icon of the speaker itself; the menu row under the arrow keeps its own.
    expect(html.slice(html.indexOf(speaker) + speaker.length).split("</button>")[0]).toContain("lucide-volume-x");
    expect(phone(html).map(label)).not.toContain("Voice replies: on, once voice is set up");
    expect(lit(html)).toHaveLength(0);
    expect(button(render({ view: { ...on, ready: false }, mic: "recording" }), "Voice replies: on")).toContain('disabled=""');
  });

  test("4: dictating: only the mic is lit; waveform and speaker keep their place, disabled, and a phone hides both", () => {
    for (const mic of ["asking", "recording", "sending"] as const) {
      const html = render({ mic, view: on });
      expect(buttons(html)).toHaveLength(4);
      expect(button(html, "Conversation")).toContain('disabled=""');
      expect(button(html, "Conversation")).toContain("disabled:opacity-50");
      const speaker = button(html, "Voice replies: on, answers are read aloud");
      expect(speaker).toContain('disabled=""');
      expect(speaker).toContain('aria-pressed="true"');
      expect(speaker).toMatch(/(?<![\w-])max-sm:hidden/);
      expect(phone(html)).toHaveLength(2);
      expect(lit(html)).toHaveLength(mic === "recording" ? 1 : 0);
      if (mic === "recording") expect(label(lit(html)[0]!)).toBe("Stop and write it down");
    }
  });

  test("5: a conversation runs: state chip and lit End only, no menu", () => {
    for (const state of ["listening", "hearing", "thinking", "speaking"] as const) {
      const html = render({ conv: { state }, view: on });
      expect(html).toContain('role="status"');
      expect(buttons(html).map(label)).toEqual(["End conversation"]);
      expect(lit(html).map(label)).toEqual(["End conversation"]);
      expect(html).not.toContain("aria-haspopup");
      expect(html).not.toContain('role="menu');
      // The lit button says in a visible word how to end it.
      expect(html).toMatch(/lucide-phone-off[^>]*>(?:<[^>]*>)*?<\/svg>End<\/button>/);
    }
    const counting = render({ conv: { state: "listening", pause: 2 }, view: on });
    expect(button(counting, "End conversation")).toBeDefined();
    expect(lit(counting)).toHaveLength(1);
  });

  test("6: paused: a short chip, neutral Resume and End as one group, nothing lit, no menu; the phrase is in the titles", () => {
    const html = render({ conv: { state: "paused" }, view: on });
    // A phone only reads the chip out, so Resume and End keep the line.
    expect(html).toMatch(/<span role="status"[^>]*title="Paused — say “manager lanjut”"[^>]*max-sm:sr-only[^>]*>Paused<\/span>/);
    expect(render({ conv: { state: "listening" }, view: on })).not.toContain("max-sm:sr-only");
    expect(buttons(html).map(label)).toEqual(["Resume", "End conversation"]);
    expect(button(html, "Resume")).toContain("bg-foreground/[0.06]");
    expect(button(html, "Resume")).toContain("manager lanjut");
    expect(html).toContain('<span class="inline-flex items-center gap-1"><button type="button" title=');
    expect(html).toContain(">End</button>");
    expect(html).not.toContain("aria-haspopup");
    expect(lit(html)).toHaveLength(0);
  });

  test("7: after a reload the resume chip is neutral; the rest is case 1 or 2", () => {
    for (const [view, count] of [[off, 0], [on, 1]] as const) {
      const html = render({ conv: { resumable: true }, view });
      expect(html).toMatch(/<button[^>]*bg-foreground\/\[0\.06\][^>]*>Resume conversation<\/button>/);
      expect(buttons(html)).toHaveLength(5);
      expect(lit(html)).toHaveLength(count);
    }
  });

  test("8: no conversation possible here: no waveform; no arrow once the speaker shows; at most one lit", () => {
    for (const [c, count, shown] of [[{}, 0, 3], [{ view: on }, 1, 2], [{ view: { ...on, ready: false } }, 0, 3], [{ view: on, mic: "recording" }, 1, 3]] as const) {
      const html = render({ ...c, canConverse: false });
      expect(button(html, "Conversation")).toBeUndefined();
      expect(buttons(html)).toHaveLength(shown);
      expect(html.includes("aria-haspopup")).toBe(shown === 3);
      expect(lit(html)).toHaveLength(count);
    }
  });

  test("9: on a phone mic, the speaker only while replies are on, and the arrow; End alone in a conversation", () => {
    const idle = render({ view: on });
    expect(phone(idle).map(label)).toEqual(["Talk", "Voice replies: on, answers are read aloud", "More ways to use your voice"]);
    expect(lit(phone(idle).join(""))).toHaveLength(1);
    expect(idle).not.toContain('aria-label="Voice replies: on, answers are read aloud" role="menuitem"');
    expect(idle.match(/role="menuitem"/g)).toHaveLength(1);
    // Dictating hides the speaker, so the menu and the arrow's name say it instead.
    const dictating = render({ view: on, mic: "recording" });
    expect(button(dictating, "More ways")).toContain('aria-label="More ways to use your voice. Voice replies are on"');
    expect(dictating.match(/role="menuitem"/g)).toHaveLength(2);
    expect(phone(render()).map(label)).toEqual(["Talk", "More ways to use your voice"]);
    const talking = render({ view: on, conv: { state: "speaking" } });
    expect(phone(talking).map(label)).toEqual(["End conversation"]);
    expect(lit(phone(talking).join(""))).toHaveLength(1);
  });

  test("the arrow is for a phone only; conversation and speaker stay on a wide screen", () => {
    for (const view of [off, on, { ...on, ready: false }]) {
      const html = render({ view });
      expect(button(html, "More ways")).toMatch(/(?<![\w:-])sm:hidden/);
      for (const name of ["Talk", "Conversation", "Voice replies"]) expect(button(html, name)).not.toMatch(/(?<![\w:-])sm:hidden/);
    }
  });

  test("10: a host without voice replies has no speaker and no menu row", () => {
    const html = render({ view: null });
    expect(buttons(html).map(label)).toEqual(["Talk", "Conversation", "More ways to use your voice"]);
    expect(html).not.toContain("Voice replies");
    expect(lit(html)).toHaveLength(0);
  });
});

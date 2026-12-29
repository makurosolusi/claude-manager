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
const row = (html: string, name: string) => new RegExp(`<button[^>]*role="menuitem" aria-label="${name}[^"]*".*?</button>`).exec(html)?.[0];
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

  test("4: dictating: only the mic is lit; waveform and speaker keep their place, disabled", () => {
    for (const mic of ["asking", "recording", "sending"] as const) {
      const html = render({ mic, view: on });
      expect(buttons(html)).toHaveLength(4);
      expect(button(html, "Conversation")).toContain('disabled=""');
      expect(button(html, "Conversation")).toContain("disabled:opacity-50");
      const speaker = button(html, "Voice replies: on, answers are read aloud");
      expect(speaker).toContain('disabled=""');
      expect(speaker).toContain('aria-pressed="true"');
      expect(lit(html)).toHaveLength(mic === "recording" ? 1 : 0);
      if (mic === "recording") expect(label(lit(html)[0]!)).toBe("Stop and write it down");
    }
  });

  test("5: a conversation runs: state chip, lit End and the arrow only; its menu row alone has the mark", () => {
    for (const state of ["listening", "hearing", "thinking", "speaking"] as const) {
      const html = render({ conv: { state }, view: on });
      expect(html).toContain('role="status"');
      expect(buttons(html).map(label)).toEqual(["End conversation", "More ways to use your voice. Voice replies are on"]);
      expect(lit(html).map(label)).toEqual(["End conversation"]);
      expect(row(html, "End conversation")).toContain("lucide-check");
      expect(row(html, "End conversation")).toContain(">on<");
      expect(row(html, "Voice replies: on")).not.toContain("lucide-check");
      // The lit button says in a visible word how to end it.
      expect(html).toMatch(/lucide-phone-off[^>]*>(?:<[^>]*>)*?<\/svg>End<\/button>/);
    }
    const counting = render({ conv: { state: "listening", pause: 2 }, view: on });
    expect(button(counting, "End conversation")).toBeDefined();
    expect(lit(counting)).toHaveLength(1);
  });

  test("6: paused: a short chip, neutral Resume and End, nothing lit; the phrase is in the title and the menu", () => {
    const html = render({ conv: { state: "paused" }, view: on });
    expect(html).toMatch(/<span role="status"[^>]*title="Paused — say “manager lanjut”"[^>]*>Paused<\/span>/);
    expect(buttons(html).map(label)).toEqual(["Resume", "End conversation", "More ways to use your voice. Voice replies are on"]);
    expect(button(html, "Resume")).toContain("bg-foreground/[0.06]");
    expect(html).toContain(">End</button>");
    expect(html).toContain(">Paused — say “manager lanjut”</p>");
    expect(row(html, "End conversation")).not.toContain("lucide-check");
    expect(row(html, "End conversation")).toContain(">paused<");
    expect(row(html, "End conversation")).not.toContain(">on<");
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

  test("8: no conversation possible here: no waveform; at most one lit", () => {
    for (const [c, count] of [[{}, 0], [{ view: on }, 1], [{ view: { ...on, ready: false } }, 0], [{ view: on, mic: "recording" }, 1]] as const) {
      const html = render({ ...c, canConverse: false });
      expect(button(html, "Conversation")).toBeUndefined();
      expect(buttons(html)).toHaveLength(3);
      expect(lit(html)).toHaveLength(count);
    }
  });

  test("9: on a phone mic, the speaker only while replies are on, and the arrow; End in a conversation", () => {
    const idle = render({ view: on });
    expect(phone(idle).map(label)).toEqual(["Talk", "Voice replies: on, answers are read aloud", "More ways to use your voice. Voice replies are on"]);
    expect(lit(phone(idle).join(""))).toHaveLength(1);
    expect(phone(render()).map(label)).toEqual(["Talk", "More ways to use your voice"]);
    const talking = render({ view: on, conv: { state: "speaking" } });
    expect(phone(talking).map(label)).toEqual(["End conversation", "More ways to use your voice. Voice replies are on"]);
    expect(lit(phone(talking).join(""))).toHaveLength(1);
  });

  test("10: a host without voice replies has no speaker and no menu row", () => {
    const html = render({ view: null });
    expect(buttons(html).map(label)).toEqual(["Talk", "Conversation", "More ways to use your voice"]);
    expect(html).not.toContain("Voice replies");
    expect(lit(html)).toHaveLength(0);
  });
});

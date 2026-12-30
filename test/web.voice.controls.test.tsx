import { describe, expect, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceControls } from "../src/web/components/voice.button.tsx";
import { ariaKeys, keyLabel, setOverrides, type ActionId } from "../src/web/lib/shortcuts.keys.ts";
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
/** The words of a button's tooltip, one space between its parts. */
const tipOf = (html: string, name: string) => {
  const b = button(html, name)!;
  const after = html.slice(html.indexOf(b) + b.length).split("</button>")[1]!;
  return after.slice(0, after.search(/<button|$/)).split('role="tooltip"')[1]!.replace(/^[^>]*>/, "").replace(/<[^>]*>/g, " ").replace(/ +/g, " ").trim();
};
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
    expect(tipOf(html, "Resume")).toContain("manager lanjut");
    expect(html).toMatch(/<span class="inline-flex items-center gap-1"><span class="group\/tip [^>]*><button type="button" aria-label="Resume"/);
    expect(html).toContain(">End</button>");
    expect(html).not.toContain("aria-haspopup");
    expect(lit(html)).toHaveLength(0);
  });

  test("7: after a reload the resume chip is neutral; the rest is case 1 or 2", () => {
    for (const [view, count, shown] of [[off, 0, 5], [on, 1, 4]] as const) {
      const html = render({ conv: { resumable: true }, view });
      expect(html).toMatch(/<button[^>]*bg-foreground\/\[0\.06\][^>]*>Resume conversation<\/button>/);
      expect(buttons(html)).toHaveLength(shown);
      expect(lit(html)).toHaveLength(count);
    }
  });

  test("8: no conversation possible here: no waveform; an arrow only while dictating; at most one lit", () => {
    for (const [c, count, shown] of [[{}, 0, 2], [{ view: on }, 1, 2], [{ view: { ...on, ready: false } }, 0, 2], [{ view: on, mic: "recording" }, 1, 3]] as const) {
      const html = render({ ...c, canConverse: false });
      expect(button(html, "Conversation")).toBeUndefined();
      expect(buttons(html)).toHaveLength(shown);
      expect(html.includes("aria-haspopup")).toBe(shown === 3);
      expect(lit(html)).toHaveLength(count);
    }
  });

  const READ = "Voice replies: on, answers are read aloud";
  const MORE = "More ways to use your voice";
  test("9: a phone shows the buttons themselves; the arrow only for two entries", () => {
    for (const [c, shown] of [
      [{ view: on }, ["Talk", "Conversation", READ]],
      [{ view: null }, ["Talk", "Conversation"]],
      [{ view: off, canConverse: false }, ["Talk", "Voice replies: off"]],
      [{ view: { ...on, ready: false }, canConverse: false }, ["Talk", "Voice replies: on, once voice is set up"]],
      [{ view: off }, ["Talk", MORE]],
    ] as const) {
      const html = render(c);
      expect(phone(html).map(label)).toEqual([...shown]);
      expect(html.match(/role="menuitem"/g)?.length ?? 0).toBe((shown as readonly string[]).includes(MORE) ? 2 : 0);
    }
    // Dictating hides both buttons, so the menu and the arrow's name say it instead.
    const dictating = render({ view: on, mic: "recording" });
    expect(phone(dictating).map(label)).toEqual(["Stop and write it down", `${MORE}. Voice replies are on`]);
    expect(dictating.match(/role="menuitem"/g)).toHaveLength(2);
    const talking = render({ view: on, conv: { state: "speaking" } });
    expect(phone(talking).map(label)).toEqual(["End conversation"]);
    expect(lit(phone(talking).join(""))).toHaveLength(1);
  });

  test("a wide screen has Talk, Conversation and the speaker in every state; the arrow is for a phone only", () => {
    for (const view of [off, on, { ...on, ready: false }]) {
      const html = render({ view });
      const wide = buttons(html).filter((b) => !/(?<![\w:-])sm:hidden/.test(b)).map(label);
      expect(wide).toHaveLength(3);
      expect(wide.slice(0, 2)).toEqual(["Talk", "Conversation"]);
      expect(wide[2]).toStartWith("Voice replies");
    }
  });

  test("each tooltip tells the key that works now, and no button inside one has a second, native one", () => {
    const keys = (html: string, name: string) => /aria-keyshortcuts="([^"]*)"/.exec(button(html, name)!)?.[1];
    const label = (id: ActionId) => keyLabel(id, /Mac/.test(navigator.platform ?? ""));
    try {
      for (const own of [[], ["conversation=Alt+Shift+KeyG", "replies=Alt+Shift+KeyX", "dictate=Alt+KeyG", "endConversation=Alt+Shift+KeyO"]]) {
        setOverrides(own);
        const [talk, dictate, end] = [label("conversation"), label("dictate"), label("endConversation")];
        const html = render();
        expect(tipOf(html, "Conversation")).toBe(`Start a conversation ${talk} I listen, send what you say and read the reply aloud. Esc ends it.`);
        expect(tipOf(html, "Voice replies")).toBe(`Voice replies: off ${label("replies")}`);
        expect([keys(html, "Conversation"), keys(html, "Voice replies")]).toEqual([ariaKeys("conversation"), ariaKeys("replies")]);
        const running = render({ conv: { state: "listening" } });
        expect(tipOf(running, "End")).toBe(`End the conversation ${end} Pause ${talk} Send what I say to the manager ${dictate}`);
        expect(keys(running, "End")).toBe(ariaKeys("endConversation")!);
        // Paused, the same key goes on: Resume tells it, not a row that says "Pause".
        const paused = render({ conv: { state: "paused" } });
        expect(tipOf(paused, "Resume")).toEndWith(talk);
        expect(keys(paused, "Resume")).toBe(ariaKeys("conversation"));
        expect(tipOf(paused, "End")).toBe(`End the conversation ${end} Send what I say to the manager ${dictate}`);
        for (const h of [html, running, paused, render({ mic: "recording" })]) expect(buttons(h).filter((b) => b.includes(" title="))).toEqual([]);
      }
      // The dictate key has both: no key is told, but Esc still ends it.
      setOverrides(["conversation=Alt+KeyV", "endConversation=Alt+KeyV"]);
      const none = render({ conv: { state: "listening" } });
      expect(tipOf(none, "End")).toBe(`End the conversation Esc Send what I say to the manager ${label("dictate")}`);
      expect(keys(none, "End")).toBeUndefined();
      expect(keys(render(), "Conversation")).toBeUndefined();
    } finally { setOverrides([]); }
  });

  test("10: a host without voice replies has no speaker and no menu", () => {
    const html = render({ view: null });
    expect(buttons(html).map(label)).toEqual(["Talk", "Conversation"]);
    expect(html).not.toContain("Voice replies");
    expect(lit(html)).toHaveLength(0);
  });
});

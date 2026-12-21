import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AlertTriangle, AudioLines, Cpu, FileSearch, Mic, MicOff, PenLine, Power, Send, Users, Volume2 } from "lucide-react";
import { BALLOON_CSS, BalloonView, pickPlace } from "../src/web/components/companion.balloon.tsx";
import { BALLOON, balloonOf, createHold, DONE_MS, ERROR_MS, SEARCH_TOOLS, wakingOf, type BalloonInput, type BalloonStatus } from "../src/web/lib/companion.status.ts";
import { CONV_SAY } from "../src/web/lib/conversation.vad.ts";

const base: BalloonInput = { state: "listening", pause: null, note: null, workers: 0 };
const of = (o: Partial<BalloonInput>) => balloonOf({ ...base, ...o });

describe("state to status", () => {
  test.each([
    [{ state: "listening" }, "listening", "👂", Mic, "Listening"],
    [{ state: "adding" }, "listening", "👂", Mic, "Listening"],
    [{ state: "hearing" }, "hearing", "🗣️", AudioLines, "Hearing you"],
    [{ state: "transcribing" }, "transcribing", "✍️", PenLine, "Writing down"],
    [{ state: "transcribing", waking: "Central" }, "transcribing", "✍️", PenLine, "Writing down"],
    [{ state: "sending" }, "sending", "📤", Send, "Sending"],
    [{ state: "sending", waking: "Central" }, "waking", "☕", Power, "Waking Central"],
    [{ state: "thinking", waking: "Otter" }, "waking", "☕", Power, "Waking Otter"],
    [{ state: "adding", waking: "Central" }, "waking", "☕", Power, "Waking Central"],
    [{ state: "hearing", waking: "Central" }, "hearing", "🗣️", AudioLines, "Hearing you"],
    [{ state: "listening", pause: 3 }, "sending", "📤", Send, "Sending"],
    [{ state: "thinking" }, "thinking", "🧠", Cpu, "Processing"],
    [{ state: "starting" }, "thinking", "🧠", Cpu, "Processing"],
    [{ state: "thinking", tool: "Grep" }, "searching", "🔍", FileSearch, "Searching data"],
    [{ state: "thinking", workers: 2 }, "team", "🤝", Users, "Team at work"],
    [{ state: "speaking" }, "speaking", "💬", Volume2, "Speaking"],
    [{ state: "paused" }, "paused", "⏸️", MicOff, "Paused"],
  ] as const)("%j", (o, kind, emoji, icon, label) => {
    const s = of(o as Partial<BalloonInput>)!;
    expect(s.kind).toBe(kind);
    expect(s.emoji).toContain(emoji);
    expect(s.icons).toContain(icon);
    expect(s.label).toBe(label);
  });

  test("every search tool reads as searching, others do not", () => {
    for (const t of ["Read", "Grep", "Glob", "WebSearch", "WebFetch"]) { expect(SEARCH_TOOLS.has(t)).toBe(true); expect(of({ state: "thinking", tool: t })?.kind).toBe("searching"); }
    expect(of({ state: "thinking", tool: "Edit" })?.kind).toBe("thinking");
  });

  test("a failure note while off is an error with its short words; idle and other notes show nothing", () => {
    const e = of({ state: "off", note: { text: CONV_SAY.notSent } })!;
    expect(e.kind).toBe("error");
    expect(e.label).toBe("Couldn't send");
    expect(e.emoji).toContain("⚠️");
    expect(e.icons).toContain(AlertTriangle);
    expect(of({ state: "off" })).toBeNull();
    expect(of({ state: "off", note: { text: CONV_SAY.stopped } })).toBeNull();
  });

  test("a manager row suspended or starting is being woken; one that runs or works is not (T-877)", () => {
    expect(wakingOf("suspended", "Central")).toBe("Central");
    expect(wakingOf("starting", "Otter")).toBe("Otter");
    for (const s of ["working", "waiting", "needs_you", "stuck", "exited", undefined]) expect(wakingOf(s, "Central")).toBeNull();
  });

  test("labels are two or three words", () => {
    for (const s of Object.values(BALLOON)) expect(s.label.split(" ").length).toBeLessThanOrEqual(3);
  });
});

describe("hold timing", () => {
  const fake = () => {
    let now = 0, id = 0;
    const timers = new Map<number, { at: number; f: () => void }>();
    return {
      clock: { set: (f: () => void, ms: number) => { timers.set(++id, { at: now + ms, f }); return id; }, clear: (t: unknown) => void timers.delete(t as number) },
      tick(ms: number) { now += ms; for (const [k, t] of [...timers]) if (t.at <= now) { timers.delete(k); t.f(); } },
    };
  };
  const seen = () => { const log: (string | null)[] = []; return { log, on: (s: BalloonStatus | null) => void log.push(s?.kind ?? null) }; };

  test("Done shows after a clean end and hides after DONE_MS", () => {
    const f = fake(), s = seen(), h = createHold(s.on, f.clock);
    h.feed(BALLOON.listening, false);
    h.feed(null, true);
    expect(s.log.at(-1)).toBe("done");
    f.tick(DONE_MS - 1);
    expect(s.log.at(-1)).toBe("done");
    f.tick(1);
    expect(s.log.at(-1)).toBeNull();
  });

  test("a new live status cancels the Done timer", () => {
    const f = fake(), s = seen(), h = createHold(s.on, f.clock);
    h.feed(null, true);
    h.feed(BALLOON.thinking, false);
    f.tick(DONE_MS * 2);
    expect(s.log.at(-1)).toBe("thinking");
  });

  test("an error stays ERROR_MS; idle with no end shows nothing", () => {
    const f = fake(), s = seen(), h = createHold(s.on, f.clock);
    h.feed(null, false);
    expect(s.log.at(-1)).toBeNull();
    h.feed(BALLOON.error, false);
    f.tick(ERROR_MS - 1);
    expect(s.log.at(-1)).toBe("error");
    f.tick(1);
    expect(s.log.at(-1)).toBeNull();
  });
});

describe("drawing", () => {
  const draw = (s: BalloonStatus, place: "side" | "above" | "below" = "side", toward: "left" | "right" = "left") => renderToStaticMarkup(<BalloonView status={s} place={place} toward={toward} />);

  test("each status renders its emoji, label and an svg icon, hidden from assistive tech", () => {
    for (const s of Object.values(BALLOON)) {
      const html = draw(s);
      expect(html).toContain(`data-balloon="${s.kind}"`);
      expect(html).toContain(s.label);
      for (const e of s.emoji) expect(html).toContain(e);
      expect(html).toContain("<svg");
      expect(html).toContain('aria-hidden="true"');
    }
  });

  test("animations: dots for listening, bars for speaking, none for paused", () => {
    expect(draw(BALLOON.listening)).toContain("cmb-dots");
    expect(draw(BALLOON.speaking)).toContain("cmb-bar");
    expect(draw(BALLOON.thinking)).toContain("cmb-ellipsis");
    expect(draw(BALLOON.paused)).not.toContain("cmb-dot");
  });

  test("leaving is marked; the tail follows the place", () => {
    expect(renderToStaticMarkup(<BalloonView status={BALLOON.done} place="above" toward="left" leaving />)).toContain("data-leaving");
    expect(draw(BALLOON.done, "above")).toContain("border-b-2");
    expect(draw(BALLOON.done, "side", "right")).toContain("border-l-2");
  });

  test("reduced motion stills every animation", () => {
    const m = BALLOON_CSS.slice(BALLOON_CSS.indexOf("@media (prefers-reduced-motion:reduce)"));
    for (const c of [".cmb,", ".cmb-dot", ".cmb-bar"]) expect(m).toContain(c);
    expect(m).toContain("animation:none!important");
  });
});

describe("placement", () => {
  const face = { x: 900, y: 500, w: 84, h: 84 }, ball = { w: 160, h: 36 };
  test("beside the avatar toward the page centre when clear", () => {
    expect(pickPlace(face, ball, "left", null, 1200, 800)).toBe("side");
  });
  test("above when the side would cover the composer stack", () => {
    expect(pickPlace(face, ball, "left", { x: 500, y: 480, w: 380, h: 200 }, 1200, 800)).toBe("above");
  });
  test("below when side and above are both covered or off screen", () => {
    expect(pickPlace({ x: 900, y: 10, w: 84, h: 84 }, ball, "left", { x: 500, y: 0, w: 300, h: 200 }, 1200, 800)).toBe("below");
  });
});

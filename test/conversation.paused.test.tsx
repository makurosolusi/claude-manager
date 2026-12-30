import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CONV, labelOf } from "../src/web/lib/conversation.vad.ts";
import { PAUSE, PAUSE_SAY } from "../src/web/lib/conversation.pause.ts";
import { CUE_SETS } from "../src/web/lib/cue.sets.ts";
import { ResumeButton } from "../src/web/components/conversation.button.tsx";
import { advance, clip, deliver, fx, LOUD, M, openMic, QUIET, recordTones, setup, speak, useConversationFakes } from "./conversation.harness.ts";

// T-833: "manager jeda" pauses the conversation loop (nothing sent; only short clips written down) until "manager lanjut" or Resume.

useConversationFakes();
const transcribed = () => fx.fetched.filter((u) => u === "/api/speech/transcribe").length;
const hzOf = (s: { notes: readonly { hz: number }[] }) => s.notes.map((n) => n.hz);
const SOFT = CUE_SETS.soft;

/** Speech of `ms` while paused, then the short pause that ends a paused clip. */
async function sayPaused(ms: number): Promise<void> {
  fx.level = LOUD; await advance(ms);
  fx.level = QUIET; await advance(CONV.QUICK_SILENCE_MS + 200);
}

/** A started conversation that was just paused by voice. */
async function pausedConv() {
  const h = setup();
  h.c.start();
  await advance(0);
  fx.transcript = "Manager, jeda.";
  await speak();
  await advance(200); // the pause cue
  return h;
}

describe("pausing by voice", () => {
  test("a pause phrase is not sent: paused state, its chip words, the pause cue, and the mic stays open", async () => {
    const tones = recordTones();
    try {
      const h = await pausedConv();
      expect(h.sent).toEqual([]);
      expect(h.state()).toBe("paused");
      expect(labelOf("paused")).toBe(PAUSE_SAY.label);
      expect(tones.hz.slice(-2)).toEqual(hzOf(SOFT.pause)); // the harness uses the soft set
      expect(openMic()).not.toBeNull();
    } finally { tones.restore(); }
  });

  test("an ordinary turn is still sent", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    fx.transcript = "manager tolong cek build";
    await speak();
    expect(h.sent).toEqual(["manager tolong cek build"]);
    expect(h.states).not.toContain("paused");
  });

  test("while paused, long speech is dropped without being written down, and nothing is sent", async () => {
    const h = await pausedConv();
    const before = transcribed();
    await sayPaused(PAUSE.MAX_CLIP_MS + 1000);
    expect(transcribed()).toBe(before);
    expect(h.sent).toEqual([]);
    expect(h.state()).toBe("paused");
    expect(openMic()).not.toBeNull(); // listening for the resume phrase again
  });

  test("while paused, a short clip that is not a resume phrase is dropped silently", async () => {
    const h = await pausedConv();
    const before = transcribed();
    fx.transcript = "halo apa kabar";
    await sayPaused(1000);
    expect(transcribed()).toBe(before + 1);
    expect(h.sent).toEqual([]);
    expect(h.state()).toBe("paused");
  });

  test("a short resume phrase listens again with the resume cue, not also the turn cue", async () => {
    const tones = recordTones();
    try {
      const h = await pausedConv();
      const at = tones.hz.length;
      fx.transcript = "manager lanjut";
      await sayPaused(1000);
      await advance(300);
      expect(h.state()).toBe("listening");
      expect(tones.hz.slice(at)).toEqual(hzOf(SOFT.resume));
      expect(openMic()).not.toBeNull();
      fx.transcript = "cek status";
      await speak();
      expect(h.sent).toEqual(["cek status"]); // back to normal turns
    } finally { tones.restore(); }
  });

  test("the Resume button does the same", async () => {
    const tones = recordTones();
    try {
      const h = await pausedConv();
      const at = tones.hz.length;
      const html = renderToStaticMarkup(<ResumeButton onResume={() => h.c.resume()} />);
      expect(html).toContain(`aria-label="${PAUSE_SAY.resume}"`);
      expect(html).toContain(`>${PAUSE_SAY.resume}</span></button>`);
      // Icon or word, never both: the icon only on a phone whose box is under 22rem, where the word gives way.
      expect(html).toContain("size-4 sm:hidden @[22rem]/box:hidden");
      expect(html).toContain('<span class="max-sm:@max-[22rem]/box:hidden">');
      (ResumeButton({ onResume: () => h.c.resume() }) as unknown as { props: { onClick: () => void } }).props.onClick();
      await advance(300);
      expect(h.state()).toBe("listening");
      expect(tones.hz.slice(at)).toEqual(hzOf(SOFT.resume));
    } finally { tones.restore(); }
  });

  test("a reply that arrives while paused plays, and the conversation stays paused after it", async () => {
    const tones = recordTones();
    try {
      const h = await pausedConv();
      expect(deliver(clip("c1", M))).toBe(true);
      await advance(0);
      expect(h.state()).toBe("speaking");
      expect(openMic()).toBeNull();
      const at = tones.hz.length;
      fx.sources[0]!.onended!();
      await advance(CONV.POST_PLAY_MS + 300);
      expect(h.state()).toBe("paused");
      expect(tones.hz.slice(at)).toEqual([]); // no "your turn" tone while paused
      expect(openMic()).not.toBeNull();
    } finally { tones.restore(); }
  });

  test("with no cue settings saved the robot set plays", async () => {
    fx.settings = [];
    const tones = recordTones();
    try {
      setup().c.start();
      await advance(0);
      expect(tones.hz).toEqual(hzOf(CUE_SETS.robot.turn));
    } finally { tones.restore(); }
  });
});

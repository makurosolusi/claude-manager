import { describe, expect, test } from "bun:test";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CUE_NAMES, CUE_SETS, cueLength, scheduleCue, type CueChoice, type CueName } from "../src/web/lib/cue.sets.ts";
import { CUE_SET_KEY, cueChoiceOf, cueKey, cuePrefsOf, DEFAULT_CUE_PREFS } from "../src/web/lib/cue.options.ts";
import { CUE_LABEL, CUES_TITLE, SoundCues, SoundCuesView } from "../src/web/components/voice.cues.tsx";
import { cueSet, SPEECH_SETTINGS } from "../src/speech/speech.config.ts";
import { ENTRIES, keysOf } from "../src/web/lib/settings.registry.ts";
import type { Config } from "../src/config/config.store.ts";

// T-833: the robot and soft cue sets, the cue settings (set + per-cue override, robot by default) and the Settings › Voice section.

const shape = (name: CueName, style: "robot" | "soft") => CUE_SETS[style][name].notes.map((n) => `${n.wave}:${n.hz}`).join(" ");

describe("cue sets", () => {
  test("the four robot cues differ from each other and from the soft ones", () => {
    const all = (["robot", "soft"] as const).flatMap((s) => CUE_NAMES.map((n) => shape(n, s)));
    expect(new Set(all).size).toBe(all.length);
    for (const n of CUE_NAMES) {
      expect(CUE_SETS.robot[n].notes.every((x) => x.wave === "square" || x.wave === "sawtooth")).toBe(true);
      expect(CUE_SETS.soft[n].notes.every((x) => x.wave === "sine")).toBe(true);
    }
  });

  test("robot cues: short, gentle, low-passed; turn and resume rise, sent and pause fall", () => {
    const hz = (n: CueName) => CUE_SETS.robot[n].notes.map((x) => x.hz);
    for (const n of CUE_NAMES) {
      const s = CUE_SETS.robot[n];
      expect(cueLength(s)).toBeGreaterThanOrEqual(100);
      expect(cueLength(s)).toBeLessThanOrEqual(350);
      expect(s.gain).toBeLessThanOrEqual(0.15);
      expect(s.lowpassHz).not.toBeNull();
    }
    const rising = (xs: number[]) => xs.every((x, i) => i === 0 || x > xs[i - 1]!);
    const falling = (xs: number[]) => xs.every((x, i) => i === 0 || x < xs[i - 1]!);
    expect([rising(hz("turn")), falling(hz("sent")), falling(hz("pause")), rising(hz("resume"))]).toEqual([true, true, true, true]);
    expect([hz("pause").length, hz("resume").length]).toEqual([3, 3]);
  });

  test("a robot cue goes through a low-pass filter, each note faded in and out at its own time", () => {
    const log: string[] = [];
    const param = (name: string) => ({ value: 0, setValueAtTime: () => {}, linearRampToValueAtTime: (v: number, t: number) => log.push(`${name} ${v}@${t.toFixed(3)}`) });
    const destination = { id: "out" };
    const filter = { type: "", frequency: { value: 0 }, connect: (n: unknown) => log.push(n === destination ? "filter->out" : "?") };
    const ctx = {
      currentTime: 1, destination, createBiquadFilter: () => filter, createGain: () => ({ gain: param("gain"), connect: (n: unknown) => log.push(n === filter ? "gain->filter" : "gain->?") }),
      createOscillator: () => ({ type: "", frequency: { value: 0 }, connect() {}, start: (t: number) => log.push(`start@${t.toFixed(3)}`), stop() {} }),
    } as unknown as AudioContext;
    const s = CUE_SETS.robot.pause;
    scheduleCue(ctx, s);
    expect([filter.type, filter.frequency.value]).toEqual(["lowpass", s.lowpassHz!]);
    expect(log.filter((l) => l === "gain->filter")).toHaveLength(3);
    const step = (s.notes[0]!.ms + s.gapMs) / 1000;
    expect(log.filter((l) => l.startsWith("start@"))).toEqual([0, 1, 2].map((i) => `start@${(1 + i * step).toFixed(3)}`));
    expect(log).toContain(`gain ${s.gain}@${(1 + s.fadeMs / 1000).toFixed(3)}`);
  });
});

describe("cue settings", () => {
  test("robot by default; a per-cue override wins over the set; unknown values read as the default", () => {
    expect(cuePrefsOf([])).toEqual(DEFAULT_CUE_PREFS);
    for (const n of CUE_NAMES) expect(cueChoiceOf(DEFAULT_CUE_PREFS, n)).toBe("robot");
    const p = cuePrefsOf([{ key: CUE_SET_KEY, value: "soft" }, { key: cueKey("pause"), value: "robot" }, { key: cueKey("sent"), value: "off" }, { key: cueKey("turn"), value: "loud" }]);
    expect(CUE_NAMES.map((n) => cueChoiceOf(p, n))).toEqual(["soft", "off", "robot", "soft"]);
    expect(cuePrefsOf([{ key: CUE_SET_KEY, value: "nope" }]).set).toBe("robot");
  });

  test("the config keys: manager-settable texts, set robot by default, each cue following it", () => {
    const rows = ["set", ...CUE_NAMES].map((k) => SPEECH_SETTINGS.find((s) => s.key === `speech.cues.${k}`)!);
    expect(rows.map((r) => [r.key, r.type, r.default, r.ownerOnly])).toEqual([
      ["speech.cues.set", "text", "robot", undefined],
      ...CUE_NAMES.map((n) => [`speech.cues.${n}`, "text", "default", undefined]),
    ]);
    expect(rows[0]!.values).toEqual(["robot", "soft", "off"]);
    expect(rows[1]!.values).toEqual(["default", "robot", "soft", "off"]);
    expect(cueSet({} as Config)).toBe("robot");
    expect(cueSet({ speech: { cues: { set: "soft" } } } as Config)).toBe("soft");
    expect(rows[3]!.get({ speech: { cues: { pause: "off" } } } as Config)).toBe("off");
    expect(rows[3]!.get({ speech: { cues: { pause: 3 } } } as Config)).toBe("default");
  });

  test("Settings has one home for them, with a ⌘K spot", () => {
    const e = ENTRIES.find((x) => x.id === "voice-cues")!;
    expect(e.section).toBe("voice");
    expect(keysOf(e)).toEqual(["speech.cues.set", ...CUE_NAMES.map((n) => `speech.cues.${n}`)]);
    expect(e.spots?.map((s) => s.id)).toEqual(["voice-cues-set"]);
  });
});

/** Every element under `node` (function components are not expanded). */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<Record<string, unknown>>;
  return [el, ...elements(el.props.children as ReactNode)];
}

describe("Settings › Voice › Sound cues", () => {
  test("renders the set picker and the four cues, the current choices pressed", () => {
    const view = { etag: "e1", local: true, settings: [{ key: CUE_SET_KEY, value: "soft" }, { key: cueKey("sent"), value: "off" }] } as never;
    const html = renderToStaticMarkup(<SoundCues view={view} disabled={false} />);
    expect(html).toContain(`>${CUES_TITLE}</h2>`);
    expect(html).toContain('data-spot="voice-cues-set"');
    for (const n of CUE_NAMES) expect(html).toContain(`aria-label="Play ${CUE_LABEL[n]}"`);
    expect(html.match(/aria-pressed="true"[^>]*>Soft</g)).toHaveLength(1); // the set
    expect(html.match(/aria-pressed="true"[^>]*>Same as set</g)).toHaveLength(3);
    expect(html.match(/aria-pressed="true"[^>]*>Off</g)).toHaveLength(1); // sent
    expect(html).toContain("tone-info"); // the app's selected style
  });

  test("▶ plays each cue in its own choice", () => {
    const played: [CueName, CueChoice][] = [];
    const prefs = cuePrefsOf([{ key: cueKey("pause"), value: "soft" }]);
    const tree = SoundCuesView({ prefs, busy: false, error: null, onSave: () => {}, play: (n, c) => { played.push([n, c]); } });
    const buttons = elements(tree).filter((el) => String(el.props["aria-label"] ?? "").startsWith("Play "));
    expect(buttons).toHaveLength(4);
    for (const b of buttons) (b.props.onClick as () => void)();
    expect(played).toEqual([["turn", "robot"], ["sent", "robot"], ["pause", "soft"], ["resume", "robot"]]);
  });

  test("picking a choice saves its key", () => {
    const saved: [string, string][] = [];
    const tree = SoundCuesView({ prefs: DEFAULT_CUE_PREFS, busy: false, error: null, onSave: (k, v) => saved.push([k, v]), play: () => {} });
    const pickers = elements(tree).filter((el) => typeof el.props.onPick === "function");
    expect(pickers).toHaveLength(5);
    (pickers[0]!.props.onPick as (v: string) => void)("off");
    (pickers[2]!.props.onPick as (v: string) => void)("soft");
    expect(saved).toEqual([[CUE_SET_KEY, "off"], [cueKey("sent"), "soft"]]);
  });
});

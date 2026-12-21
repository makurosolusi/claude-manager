// The conversation's four sound cues in two sets, made with Web Audio (no files): "soft" (short sines, the original tones) and
// "robot" (square and sawtooth bleeps with quick pitch steps, low-passed so they are not harsh). Each cue has its own pitch shape so
// the four are easy to tell apart: TURN rises twice, SENT drops quickly, PAUSE powers down, RESUME powers up.

export type CueName = "turn" | "sent" | "pause" | "resume";
export type CueStyle = "robot" | "soft";
/** A style or no sound. */
export type CueChoice = CueStyle | "off";
export const CUE_NAMES: readonly CueName[] = ["turn", "sent", "pause", "resume"];
export const CUE_CHOICES: readonly CueChoice[] = ["robot", "soft", "off"];

export interface CueNote { hz: number; ms: number; wave: OscillatorType }
export interface CueSound {
  notes: readonly CueNote[];
  /** Silence between notes. */
  gapMs: number;
  /** Fade in and out of each note, so it does not click. */
  fadeMs: number;
  /** Peak volume (0..1). */
  gain: number;
  /** Low-pass cut-off; null plays the raw wave. */
  lowpassHz: number | null;
}

const notes = (wave: OscillatorType, ms: number, hz: readonly number[]): CueNote[] => hz.map((h) => ({ hz: h, ms, wave }));
const SOFT = { gapMs: 0, fadeMs: 10, gain: 0.15, lowpassHz: null } as const;
const ROBOT = { gapMs: 30, fadeMs: 8, gain: 0.12, lowpassHz: 2400 } as const;

export const CUE_SETS: Record<CueStyle, Record<CueName, CueSound>> = {
  soft: {
    turn: { ...SOFT, fadeMs: 15, notes: notes("sine", 120, [880]) },
    sent: { ...SOFT, notes: notes("sine", 70, [660, 520]) },
    pause: { ...SOFT, notes: notes("sine", 100, [587, 392]) },
    resume: { ...SOFT, notes: notes("sine", 100, [392, 587]) },
  },
  robot: {
    turn: { ...ROBOT, notes: notes("square", 70, [600, 900]) },
    sent: { ...ROBOT, gapMs: 25, notes: notes("sawtooth", 55, [1100, 760]) },
    pause: { ...ROBOT, notes: notes("square", 80, [520, 390, 260]) },
    resume: { ...ROBOT, gapMs: 25, notes: notes("sawtooth", 65, [330, 495, 740]) },
  },
};

/** How long a cue sounds, first note start to last note end. */
export const cueLength = (s: CueSound): number => s.notes.reduce((t, n) => t + n.ms, 0) + s.gapMs * Math.max(0, s.notes.length - 1);

/** Schedules every note of `s` from the context's current time; throws when the context can't make them. */
export function scheduleCue(ctx: AudioContext, s: CueSound): void {
  let at = ctx.currentTime;
  const fade = s.fadeMs / 1000;
  const out: AudioNode = s.lowpassHz !== null && typeof ctx.createBiquadFilter === "function" ? lowpass(ctx, s.lowpassHz) : ctx.destination;
  for (const n of s.notes) {
    const end = at + n.ms / 1000;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = n.wave;
    osc.frequency.value = n.hz;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(s.gain, at + fade);
    gain.gain.setValueAtTime(s.gain, end - fade);
    gain.gain.linearRampToValueAtTime(0, end);
    osc.connect(gain);
    gain.connect(out);
    osc.start(at);
    osc.stop(end);
    at = end + s.gapMs / 1000;
  }
}

function lowpass(ctx: AudioContext, hz: number): AudioNode {
  const f = ctx.createBiquadFilter();
  f.type = "lowpass";
  f.frequency.value = hz;
  f.connect(ctx.destination);
  return f;
}

// claude-manager's own sounds, made in code: pure, no imports, used by the host (a WAV file for the player) and by the dashboard tab.

/** One struck note: it starts at `atMs`, rings for `ms` and fades out by itself. */
interface Note { hz: number; atMs: number; ms: number }
interface AppSound { label: string; notes: readonly Note[]; /** Loudest sample, 0 to 1. */ peak: number }

export const APP_SOUNDS = {
  chat: { label: "Two quick notes", peak: 0.5, notes: [{ hz: 1174.7, atMs: 0, ms: 160 }, { hz: 1568, atMs: 95, ms: 280 }] },
  message: { label: "One soft note", peak: 0.45, notes: [{ hz: 587.3, atMs: 0, ms: 620 }] },
  "needs-you": { label: "Three rising notes", peak: 0.85, notes: [{ hz: 659.3, atMs: 0, ms: 260 }, { hz: 880, atMs: 160, ms: 260 }, { hz: 1318.5, atMs: 320, ms: 500 }] },
} as const satisfies Record<string, AppSound>;
export type AppSoundName = keyof typeof APP_SOUNDS;
export const APP_SOUND_NAMES = Object.keys(APP_SOUNDS) as AppSoundName[];
export const isAppSound = (name: string): name is AppSoundName => Object.hasOwn(APP_SOUNDS, name);

export const SAMPLE_RATE = 44_100;
export const WAV_HEADER_BYTES = 44;
/** Silence after the last note, so a player that stops early cuts nothing. */
export const TAIL_MS = 60;
const BYTES_PER_SAMPLE = 2;
const PCM_MAX = 32_767;
/** A short rise and a fade to exactly zero, so no note clicks. */
const ATTACK_MS = 6;
const RELEASE_MS = 40;
/** How far a note has died away by its end (e^-DECAY). */
const DECAY = 4;
/** Overtones that make it a small bell instead of a test tone: [multiple of the pitch, strength]. */
const PARTIALS = [[1, 1], [2, 0.22], [3, 0.07]] as const;

const samplesOf = (ms: number): number => Math.round((ms / 1000) * SAMPLE_RATE);

function samples(sound: AppSound): Float64Array {
  const out = new Float64Array(samplesOf(Math.max(...sound.notes.map((n) => n.atMs + n.ms)) + TAIL_MS));
  for (const n of sound.notes) {
    const start = samplesOf(n.atMs), length = samplesOf(n.ms);
    for (let i = 0; i < length; i++) {
      const t = i / SAMPLE_RATE;
      const shape = Math.min(1, i / samplesOf(ATTACK_MS), (length - i) / samplesOf(RELEASE_MS)) * Math.exp((-DECAY * i) / length);
      for (const [times, strength] of PARTIALS) out[start + i]! += shape * strength * Math.sin(2 * Math.PI * n.hz * times * t);
    }
  }
  const loudest = out.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
  return out.map((v) => (v / loudest) * sound.peak);
}

/** The sound as a WAV file: mono, 16 bit PCM, which every player takes. */
export function appSoundWav(name: AppSoundName): Uint8Array<ArrayBuffer> {
  const pcm = samples(APP_SOUNDS[name]);
  const dataBytes = pcm.length * BYTES_PER_SAMPLE;
  const bytes = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); // size of the format block
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, BYTES_PER_SAMPLE * 8, true);
  text(36, "data");
  view.setUint32(40, dataBytes, true);
  pcm.forEach((v, i) => view.setInt16(WAV_HEADER_BYTES + i * BYTES_PER_SAMPLE, Math.round(v * PCM_MAX), true));
  return bytes;
}

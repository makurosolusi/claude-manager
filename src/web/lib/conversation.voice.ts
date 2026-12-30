import { getSession, loadSession } from "@/lib/api.write.ts";
import type { Voice } from "@/lib/conversation.gate.ts";
import { cutOf, openClip, type Clip, type Mic } from "@/lib/conversation.mic.ts";
import { wavOf } from "@/lib/conversation.vad.ts";
import { warn } from "@/lib/conversation.start.ts";

// Whose voice a turn has (T-2469): its print is compared with a sample of his own, made while he talks. Nobody waits for a print: until
// one is there the voice is "unsure" and everything goes as without it. The prints live in this memory only, for one conversation; they,
// and how near a voice was, are never stored, logged or shown.

const VOICE_PATH = "/api/speech/voice";

/** A voice as numbers, and how much speech they were made of. */
export interface Print { print: number[]; seconds: number }
/** "maybe": too far from his to be sure and too near to hold his words for it, so the words decide. */
export type Who = Exclude<Voice, "sound"> | "maybe";

export const VOICE = {
  /** Under this much speech a print says nothing. */
  MIN_S: 1,
  /** A sample of less speech judges nobody, and one of `SAMPLE_S` grows no more. */
  SAMPLE_MIN_S: 1.5,
  SAMPLE_S: 5,
  /** Only the first seconds of speech are printed. */
  PRINT_MAX_S: 10,
  /** The voice check may take this long: a request that hangs keeps one of the few connections of the page. */
  ASK_MAX_MS: 15_000,
  /** A turn over a paused reply is looked at after this much speech, and again after each further `LOOK_EVERY_MS`. */
  LOOK_FIRST_MS: 1_500,
  LOOK_EVERY_MS: 1_000,
  /** So many looks in a row must find somebody else: one bad look must not chop his sentence. */
  LOOKS: 2,
  /** Another voice was heard "nearby" for this long. */
  OTHER_MS: 60_000,
  /** A shorter reply clip has too little of the manager's voice in it. */
  AGENT_MIN_S: 1.5,
} as const;

/** From this much speech on: below `other` it is somebody else, below `maybe` nobody can tell. The longer, the surer. */
const BANDS = [
  { seconds: 2, other: 0.25, maybe: 0.35 },
  { seconds: 1.5, other: 0.25, maybe: 0.339 },
  { seconds: VOICE.MIN_S, other: 0.216, maybe: 0.283 },
];

/** How alike two prints are (cosine); NaN when they can't be compared. */
export function nearness(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return NaN;
  let ab = 0, aa = 0, bb = 0;
  a.forEach((x, i) => { const y = b[i]!; ab += x * y; aa += x * x; bb += y * y; });
  return ab / Math.sqrt(aa * bb);
}

/** What a voice this near to his sample is, by `seconds` of speech. */
export function voiceOf(near: number, seconds: number): "his" | "other" | "maybe" | "unsure" {
  const band = BANDS.find((b) => seconds >= b.seconds);
  if (!band || Number.isNaN(near)) return "unsure";
  return near < band.other ? "other" : near < band.maybe ? "maybe" : "his";
}

/** The first PRINT_MAX_S of a WAV of ours; another sound (it could not be read here) stays whole. */
async function firstOf(blob: Blob, seconds: number): Promise<{ blob: Blob; seconds: number }> {
  if (blob.type !== "audio/wav" || seconds <= VOICE.PRINT_MAX_S) return { blob, seconds };
  const HEAD = 44;
  const head = new DataView(await blob.slice(0, HEAD).arrayBuffer());
  const size = VOICE.PRINT_MAX_S * head.getUint32(28, true); // bytes per second
  head.setUint32(4, HEAD - 8 + size, true);
  head.setUint32(40, size, true);
  return { blob: new Blob([head.buffer, blob.slice(HEAD, HEAD + size)], { type: blob.type }), seconds: VOICE.PRINT_MAX_S };
}

/** Asks this computer for the print of a sound; null when it has none to give. */
async function printOf(sound: { blob: Blob; seconds: number }): Promise<Print | null> {
  const { blob, seconds } = await firstOf(sound.blob, sound.seconds);
  const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
  const res = await fetch(VOICE_PATH, {
    method: "POST",
    headers: { "X-CM-Token": token, "Content-Type": blob.type.split(";")[0] || "audio/webm", "x-audio-seconds": String(Math.round(seconds * 10) / 10) },
    body: blob,
    signal: AbortSignal.timeout(VOICE.ASK_MAX_MS),
  });
  if (!res.ok) throw new Error(`${VOICE_PATH} answered ${res.status}`);
  // The parser's own message could quote the numbers.
  const out = (await res.json().catch(() => { throw new Error(`${VOICE_PATH}: the answer could not be read`); })) as Partial<Print> | null;
  if (!Array.isArray(out?.print) || typeof out.seconds !== "number") return null;
  return { print: out.print, seconds: out.seconds };
}

/** What one conversation knows. An ended one gets a new object, so its late answers change nothing. */
const fresh = () => ({
  /** The microphone he speaks into, and how many there were: prints of two microphones are not compared. */
  mic: null as string | null,
  mics: 0,
  /** His voice: the average of the turns that were his, by their seconds. */
  sample: null as Print | null,
  /** The manager's own voice, from one reply clip. */
  agent: null as Print | null,
  agentAsked: false,
  otherAt: null as number | null,
  maybeAt: null as number | null,
  warned: false,
});

/** The voice of one turn of his, or of whoever spoke. */
export interface TurnVoice {
  /** Looks at the open recording `m` when that is due, and calls `end` once it is surely not him. `goesOn`: the turn is his whatever it
   *  sounds like, or nothing waits for it any more. */
  look(m: Mic, goesOn: () => boolean, end: () => void): void;
  /** The turn is over and recorded in `clip`; `pressed`: he pressed to speak, so it is no other voice. */
  over(clip: Clip, pressed: boolean): void;
  /** What is known now. */
  who(): Who;
  /** Its words went out, or became an order: his sample grows with it. */
  sent(): void;
  /** Its words wait in the row; the answer runs when he sends them. */
  held(): () => void;
}

export function createVoices() {
  let talk = fresh();

  /** The print of what `sound` gives; null for any fault, told once per conversation. */
  async function ask(t: typeof talk, sound: () => Promise<{ blob: Blob; seconds: number }>): Promise<Print | null> {
    try {
      return await printOf(await sound());
    } catch (err) {
      if (!t.warned) warn("the voice could not be compared, so only the words decide")(err);
      t.warned = true;
      return null;
    }
  }
  const askClip = (t: typeof talk, clip: Clip | Promise<Clip>) => ask(t, async () => cutOf(await clip));

  /** A turn begins; `near`: a reply sounds, or did a moment ago, so it may be the reply itself. */
  function begin(near: boolean): TurnVoice {
    const t = talk, { mics } = t;
    let print: Print | null = null, who: Who = "unsure";
    let pressed = false, sent = false, grown = false, over = false;
    let next: number = VOICE.LOOK_FIRST_MS, looking = false, others = 0;
    let at = 0, maybeBefore: number | null = null;

    const judge = (p: Print): Who => {
      if (!t.sample || t.sample.seconds < VOICE.SAMPLE_MIN_S || mics !== t.mics) return "unsure";
      const n = nearness(p.print, t.sample.print), v = voiceOf(n, p.seconds);
      return near && t.agent && (v === "other" || v === "maybe") && nearness(p.print, t.agent.print) > n ? "agent" : v;
    };

    function known(p: Print): void {
      print = p;
      who = judge(p);
      // An answer that comes late must not take back what was heard after it.
      if (!pressed && who === "other") t.otherAt = Math.max(at, t.otherAt ?? at);
      if (!sent && !pressed && who === "maybe" && at >= (t.maybeAt ?? at)) { maybeBefore = t.maybeAt; t.maybeAt = at; }
      grow();
    }

    function grow(): void {
      if (!sent || !print || grown || mics !== t.mics || (who !== "his" && who !== "unsure")) return;
      const s = t.sample;
      if (s && (s.seconds >= VOICE.SAMPLE_S || s.print.length !== print.print.length)) return;
      grown = true;
      const { print: b, seconds } = print, all = (s?.seconds ?? 0) + seconds;
      t.sample = s ? { print: b.map((y, i) => (s.print[i]! * s.seconds + y * seconds) / all), seconds: all } : print;
    }

    return {
      look(m, goesOn, end) {
        if (looking || over || !t.sample || t.sample.seconds < VOICE.SAMPLE_MIN_S || m.rec.state === "inactive" || next > VOICE.PRINT_MAX_S * 1000 || goesOn()) return;
        const speech = m.vad.segments(), ms = speech.reduce((sum, s) => sum + s.to - s.from, 0);
        if (ms < next) return;
        while (next <= ms) next += VOICE.LOOK_EVERY_MS;
        looking = true;
        void askClip(t, openClip(m, speech, m.vad.heard(), m.vad.clear())).then((p) => {
          looking = false;
          if (over || goesOn()) return;
          const v = p ? judge(p) : "unsure";
          others = v === "other" || v === "agent" ? others + 1 : 0;
          if (others < VOICE.LOOKS) return;
          over = true; // this is the turn's voice: it is not asked for again
          at = Date.now();
          known(p!);
          end();
        });
      },
      over(clip, byPress) {
        pressed = byPress;
        if (over) return;
        over = true;
        at = Date.now();
        void askClip(t, clip).then((p) => { if (p) known(p); });
      },
      who: () => who,
      sent() {
        sent = true;
        // It was his after all: a doubt about it is no other voice.
        if (who === "maybe" && t.maybeAt === at) t.maybeAt = maybeBefore;
        grow();
      },
      held() {
        if (who !== "other") return () => this.sent();
        // He says that voice is his: whoever got into the sample first must not lock him out.
        return () => {
          if (!print || mics !== t.mics) return;
          t.sample = print;
          t.otherAt = t.maybeAt = null;
        };
      },
    };
  }

  return {
    begin,
    /** The microphone that is open now. */
    mic(stream: MediaStream): void {
      const track = stream.getAudioTracks()[0];
      const s = typeof track?.getSettings === "function" ? track.getSettings() : {};
      if (!s.deviceId) return;
      const id = `${s.deviceId} ${s.groupId ?? ""}`; // "default" stays "default" when another device takes its place; the group tells
      if (talk.mic !== null && talk.mic !== id) { talk.sample = null; talk.mics++; }
      talk.mic = id;
    },
    /** A reply clip begins to play: the first one long enough tells the manager's voice. */
    plays(audio: AudioBuffer): void {
      const t = talk;
      if (t.agentAsked || audio.duration < VOICE.AGENT_MIN_S) return;
      t.agentAsked = true;
      void ask(t, async () => {
        const pcm = audio.getChannelData(0).subarray(0, VOICE.PRINT_MAX_S * audio.sampleRate);
        return { blob: wavOf(pcm, audio.sampleRate), seconds: pcm.length / audio.sampleRate };
      }).then((p) => { t.agent = p; });
    },
    /** Another voice was heard a short while ago. */
    nearby: (): boolean => talk.otherAt !== null && Date.now() - talk.otherAt <= VOICE.OTHER_MS,
    /** Ms since a voice was heard that is, or may be, another one; undefined when none was. */
    otherMs(): number | undefined {
      const at = Math.max(talk.otherAt ?? -Infinity, talk.maybeAt ?? -Infinity);
      return at === -Infinity ? undefined : Date.now() - at;
    },
    /** The conversation is over: nothing of it is kept. */
    end(): void { talk = fresh(); },
  };
}

import { getSession, loadSession } from "@/lib/api.write.ts";
import type { Voice } from "@/lib/conversation.gate.ts";
import { cutOf, openClip, type Clip, type Mic } from "@/lib/conversation.mic.ts";
import { wavOf, type Span, type Vad } from "@/lib/conversation.vad.ts";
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
  /** A voice is looked at after this much speech, and again after each further `LOOK_EVERY_MS`: of speech until he is heard, then by the
   *  clock, because a TV softer than he is is only partly found to be speech. */
  LOOK_FIRST_MS: 1_500,
  LOOK_EVERY_MS: 1_000,
  /** A look prints only the last speech, or once he was heard the last of the recording: a print that grows from the start hides who came
   *  in later. */
  LOOK_MS: 3_000,
  /** A look answered later than this says nothing about now, unless it heard him. */
  LOOK_LATE_MS: 2_000,
  /** So many looks in a row must find somebody else, or miss him: one bad look must not chop his sentence. */
  LOOKS: 2,
  /** A look this near heard him. Higher than the bands: they give him the benefit of the doubt, but here a mistake lets the TV pause the
   *  reply once more, or makes its words his. */
  OPEN_NEAR: 0.45,
  /** Below this share of the turn's best look his voice is gone from it. */
  GONE_SHARE: 0.5,
  /** So much speech before the look that first heard him may be his too. */
  LEAD_MS: 5_000,
  /** Another voice was heard "nearby" for this long. */
  OTHER_MS: 60_000,
  /** A shorter reply clip has too little of the manager's voice in it. */
  AGENT_MIN_S: 1.5,
  /** From less speech nobody is taken for the manager: those words would be gone without a trace. */
  AGENT_SURE_S: 2,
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

const lengthOf = (speech: readonly Span[]): number => speech.reduce((sum, s) => sum + s.to - s.from, 0);

/** The last `ms` of `speech`; the pauses in it do not count. */
export function lastOf(speech: readonly Span[], ms: number): Span[] {
  const out: Span[] = [];
  for (const s of [...speech].reverse()) {
    const left = ms - lengthOf(out);
    if (left <= 0) break;
    out.unshift({ from: Math.max(s.from, s.to - left), to: s.to });
  }
  return out;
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

/** A look that heard him: its print, how near it was, where his words may begin, and where the speech it knew of ended. */
export interface Heard { print: Print; near: number; from: number; to: number }

/** The voices of one turn: his, somebody else's, or his with a TV before and after it. */
export interface TurnVoice {
  /** Looks at the open recording `m` when that is `due`, and calls `end` once he was heard and is gone, or once it is surely not him. That
   *  last one not when `spared`: then the turn is his whatever it sounds like, or nothing waits for it. */
  look(m: Mic, due: () => boolean, spared: () => boolean, end: () => void): void;
  /** A look at the bar heard him and opened this turn. */
  hear(h: Heard): void;
  /** He was heard in this turn, so it is his, whoever else is in it. */
  heard(): boolean;
  /** The part of the turn's `speech` that may be his; null when that is all of it. */
  his(speech: readonly Span[]): Span[] | null;
  /** The turn is over and recorded in `clip`; `pressed`: he pressed to speak, so it is no other voice. */
  over(clip: Clip, pressed: boolean): void;
  /** What is known now. */
  who(): Who;
  /** Its words went out, or became an order: his sample grows with it. */
  sent(): void;
  /** He sends its words, which waited in the row. */
  claimed(): void;
}

/** Listens for his voice in a sound that is kept from pausing the reply. */
export interface BarVoice {
  /** Looks at the speech `vad` found in the open recording `m` when that is due, and calls `his` when he is heard in it. */
  look(m: Mic, vad: Vad, his: (h: Heard) => void): void;
  /** A look is on its way. */
  busy(): boolean;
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

  /** Prints the last of an open recording, one look at a time, as often as LOOK_FIRST_MS and LOOK_EVERY_MS say. `seen`: he was heard, and
   *  the speech known to the look before ended then; without more of it there is nothing new to look at. `got` gets the look's time too. */
  function looks(t: typeof talk) {
    let next: number = VOICE.LOOK_FIRST_MS, busy = false, last = Date.now();
    return {
      busy: () => busy,
      look(m: Mic, vad: Vad, seen: number | null, got: (p: Print | null, speech: Span[], now: number) => void): void {
        if (busy || !t.sample || t.sample.seconds < VOICE.SAMPLE_MIN_S || m.rec.state === "inactive") return;
        const speech = vad.segments(), ms = lengthOf(speech), now = Date.now();
        if (seen === null ? ms < next : now - last < VOICE.LOOK_EVERY_MS || (speech.at(-1)?.to ?? 0) <= seen) return;
        while (next <= ms) next += VOICE.LOOK_EVERY_MS;
        last = now;
        busy = true;
        const part = seen === null ? lastOf(speech, VOICE.LOOK_MS) : [{ from: now - VOICE.LOOK_MS, to: now }];
        void askClip(t, openClip(m, part, vad.heard(), vad.clear())).then((p) => { busy = false; got(p, speech, now); });
      },
    };
  }

  /** How near a print from microphone number `mics` is to him; NaN when nobody can tell. */
  function nearHim(t: typeof talk, mics: number, p: Print | null): number {
    if (!p || p.seconds < VOICE.MIN_S || !t.sample || t.sample.seconds < VOICE.SAMPLE_MIN_S || mics !== t.mics) return NaN;
    return nearness(p.print, t.sample.print);
  }

  /** What a look at `speech` heard of him; null when it did not. */
  function heardIn(t: typeof talk, mics: number, p: Print | null, speech: readonly Span[]): Heard | null {
    const near = nearHim(t, mics, p);
    // Nearer to the manager than to him: the reply's own echo.
    if (!p || !(near >= VOICE.OPEN_NEAR) || (t.agent && nearness(p.print, t.agent.print) > near)) return null;
    return { print: p, near, from: lastOf(speech, VOICE.LEAD_MS)[0]!.from, to: speech.at(-1)!.to };
  }

  function atBar(): BarVoice {
    const t = talk, { mics } = t, { look, busy } = looks(t);
    return { busy, look: (m, vad, his) => look(m, vad, null, (p, speech) => { const h = heardIn(t, mics, p, speech); if (h) his(h); }) };
  }

  /** A turn begins; `near`: a reply sounds, or did a moment ago, so it may be the reply itself. `before`: somebody else may have been heard
   *  in it already, as under the bar or by a look before he was heard: then his words begin at `from`, else with the turn. */
  function begin(near: boolean, before = false): TurnVoice {
    const t = talk, { mics } = t;
    let print: Print | null = null, who: Who = "unsure";
    let pressed = false, sent = false, grown = false, over = false;
    const looking = looks(t);
    let others = 0; // looks in a row that found somebody else, or missed him
    let best: Heard | null = null, from = 0, seen = 0; // the nearest look that heard him; where the speech the last look knew of ended
    let missed = Infinity, to = Infinity; // up to where they may go, by the first look that missed him, and once the second did too
    let at = 0, maybeBefore: number | null = null;

    const judge = (p: Print): Who => {
      const n = nearHim(t, mics, p), v = voiceOf(n, p.seconds);
      if (!near || !t.agent || v === "his" || v === "unsure" || p.seconds < VOICE.AGENT_SURE_S) return v;
      // Its words leave no row, so it must sound like the manager itself; to be only nearer to it than to him also goes for half of the friends.
      const a = nearness(p.print, t.agent.print);
      return a > n && voiceOf(a, p.seconds) === "his" ? "agent" : v;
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

    /** From now on the turn is his, and the best look is its print: the whole turn may hold the TV too. */
    function hear(h: Heard): void {
      if (!best && before) from = h.from;
      if (!best || h.near > best.near) { best = h; print = h.print; }
      seen = h.to;
      who = "his";
      others = 0;
    }

    return {
      look(m, due, spared, end) {
        if (over || !due()) return;
        looking.look(m, m.vad, best && seen, (p, speech, now) => {
          if (over || !due()) return;
          const h = heardIn(t, mics, p, speech);
          if (h) return hear(h);
          seen = speech.at(-1)!.to;
          if (Date.now() - now > VOICE.LOOK_LATE_MS) { others = 0; return; } // a miss before it is as old: only two fresh ones count
          const v = p ? judge(p) : "unsure";
          before ||= v !== "his" && v !== "unsure";
          const not = best ? nearHim(t, mics, p) < best.near * VOICE.GONE_SHARE : !spared() && (v === "other" || v === "agent");
          others = not ? others + 1 : 0;
          if (best && others === 1) missed = now - VOICE.LOOK_MS / 2; // most of what it looked at is not him
          if (others < VOICE.LOOKS) return;
          at = Date.now();
          if (best) { to = missed; t.otherAt = at; }
          else { over = true; known(p!); } // this is the turn's voice: it is not asked for again
          end();
        });
      },
      hear,
      heard: () => best !== null,
      his(speech) {
        if (!best) return null;
        const until = (end: number) => speech.map((s) => ({ from: Math.max(s.from, from), to: Math.min(s.to, end) })).filter((s) => s.to > s.from);
        const cut = until(to), him = lengthOf(cut) >= VOICE.MIN_S * 1000 ? cut : until(Infinity); // he was heard, so there is more of him
        return lengthOf(him) < lengthOf(speech) ? him : null;
      },
      over(clip, byPress) {
        pressed = byPress;
        if (over) return;
        over = true;
        at = Date.now();
        if (!best) void askClip(t, clip).then((p) => { if (p) known(p); });
      },
      who: () => who,
      sent() {
        sent = true;
        // It was his after all: a doubt about it is no other voice.
        if (who === "maybe" && t.maybeAt === at) t.maybeAt = maybeBefore;
        grow();
      },
      claimed() {
        if (who !== "other") return this.sent();
        if (!print || mics !== t.mics) return;
        // He says that voice is his: whoever got into the sample first must not lock him out.
        t.sample = print;
        t.otherAt = t.maybeAt = null;
      },
    };
  }

  /** Ms since a voice was heard that is, or may be, another one; undefined when none was. */
  function otherMs(): number | undefined {
    const at = Math.max(talk.otherAt ?? -Infinity, talk.maybeAt ?? -Infinity);
    return at === -Infinity ? undefined : Date.now() - at;
  }

  return {
    begin,
    atBar,
    otherMs,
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
    /** The conversation is over: nothing of it is kept. */
    end(): void { talk = fresh(); },
  };
}

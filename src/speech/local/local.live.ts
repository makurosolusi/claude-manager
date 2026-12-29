// A live session in the recogniser's thread: sound waits here and is read in small steps, so that a recording which is being
// written down gets its next part in between and the live words never wait for the whole of it.
import type { LiveTranscription } from "./local.tinyasr.ts";
import type { LiveListening } from "./local.types.ts";

/** Sound read in one step (a second); what waited longer is read together. */
const STEP = 16_000;

export interface LiveModel {
  /** Begins a turn. */
  start(): LiveTranscription;
  /** True once the model failed inside, here or for somebody else: nothing in it is called again. */
  failed(): boolean;
  /** It failed here. */
  broken(): void;
  /** The session needs the model no more. */
  release(): void;
}

type Job = { sound: Float32Array | null; done: (text: string) => void; fail: (err: unknown) => void };

function together(parts: Float32Array[]): Float32Array {
  if (parts.length === 1) return parts[0]!;
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}

export function createLive(model: LiveModel, onWords: (text: string) => void): LiveListening {
  let jobs: Job[] = [];
  let turn: LiveTranscription | null = null;
  let running = false;
  let over: Error | null = null;

  function end(why: Error): void {
    if (over) return;
    over = why;
    for (const j of jobs.splice(0)) j.fail(why);
    model.release();
  }

  /** The next step: a commit, or as many waiting sounds as fit in one. */
  function next(): Job[] {
    if (!jobs[0]!.sound) return jobs.splice(0, 1);
    let count = 0;
    for (let samples = 0; jobs[count]?.sound; count++) {
      samples += jobs[count]!.sound!.length;
      if (count && samples > STEP) break;
    }
    return jobs.splice(0, count);
  }

  function read(step: Job[]): void {
    if (model.failed()) throw new Error("the listening model failed");
    let text = "";
    if (step[0]!.sound) {
      turn ??= model.start();
      const words = turn.push(together(step.map((j) => j.sound!)));
      if (words !== null) onWords(words);
    } else if (turn) {
      const ending = turn;
      turn = null;
      text = ending.finish();
      ending.free();
    }
    for (const j of step) j.done(text);
  }

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    while (true) {
      await Bun.sleep(0); // a recording's part, and messages, come in between
      if (over || !jobs.length) break;
      const step = next();
      try {
        read(step);
      } catch (err) {
        model.broken();
        for (const j of step) j.fail(err);
        end(err as Error);
      }
    }
    running = false;
  }

  const job = (sound: Float32Array | null) => new Promise<string>((done, fail) => {
    if (over) return fail(over);
    jobs.push({ sound, done, fail });
    void run();
  });

  return {
    push: async (sound) => void (await job(sound)),
    commit: () => job(null),
    close() {
      if (!over && !model.failed()) turn?.free();
      end(new Error("the live session is closed"));
    },
  };
}

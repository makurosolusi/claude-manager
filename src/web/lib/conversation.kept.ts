import { keepStream } from "@/lib/mic.record.ts";
import { bargeStream } from "@/lib/conversation.mic.ts";
import { warn } from "@/lib/conversation.start.ts";

// The one microphone of a conversation (T-2593). Every opening makes the browser start a new echo canceller, which has to learn the room
// again and lets our own reply through until then. So the first turn opens it, every later turn and reply gets the same one, and it closes
// when the conversation ends. Nothing here reads or records it.

/** Who uses the microphone now, and what happens to him when it is gone or silent. */
export interface MicUser { ended: () => void; muted?: () => void }

/** `old`: the microphones changed since it was opened, so the next one who asks gets a new one. `stream`: null while it is being opened.
 *  `inputs`: the microphones there were once it was open. */
interface Kept { stream: MediaStream | null; old: boolean; asked?: Promise<MediaStream>; inputs?: Promise<string | null> }

/** The microphones there are now, as one text to compare; null when the browser can't tell. */
async function inputsNow(): Promise<string | null> {
  if (!navigator.mediaDevices.enumerateDevices) return null;
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return JSON.stringify(all.filter((d) => d.kind === "audioinput").map((d) => [d.deviceId, d.groupId, d.label].join("\n")).sort());
  } catch (err) {
    warn("the list of microphones could not be read")(err);
    return null;
  }
}

export function createKept() {
  let cur: Kept | null = null;
  let user: MicUser | null = null;
  /** Opening a microphone with echo cancellation can itself fire this on macOS, so only another list of microphones makes it old. */
  async function changed(): Promise<void> {
    const mine = cur;
    if (!mine) return;
    const had = await mine.inputs; // one that is still being opened is compared once it is there
    if (had === null || had !== (await inputsNow())) mine.old = true;
  }

  /** Closes it: the browser's sign goes out. One that is still being opened is closed when it comes. */
  function drop(): void {
    const was = cur;
    cur = user = null;
    if (!was) return;
    navigator.mediaDevices.removeEventListener?.("devicechange", changed);
    was.stream?.getTracks().forEach((t) => t.stop());
  }

  async function ask(mine: Kept): Promise<MediaStream> {
    try {
      const stream = await bargeStream();
      if (!keepStream(stream, () => cur !== mine)) return stream; // nobody waits for it any more
      mine.stream = stream;
      for (const t of stream.getAudioTracks()) {
        // It is forgotten first, so whoever asks next opens a new one.
        t.onended = () => { if (cur !== mine) return; const who = user; drop(); who?.ended(); };
        t.onmute = () => { if (cur === mine) user?.muted?.(); };
      }
      return stream;
    } catch (err) {
      if (cur === mine) drop();
      throw err;
    }
  }

  /** A muted one is open but gives only silence, so a new turn or reply must not begin on it. */
  const usable = (k: Kept): boolean => !k.old && !k.stream?.getAudioTracks().some((t) => t.readyState === "ended" || t.muted);

  return {
    /** The microphone, opened when there is none or only an old or a silent one; it fails as getUserMedia does. Who asks checks afterwards whether he
     *  still wants it. */
    open(): Promise<MediaStream> {
      if (cur?.asked && usable(cur)) return cur.asked;
      drop();
      const mine: Kept = { stream: null, old: false };
      cur = mine;
      navigator.mediaDevices.addEventListener?.("devicechange", changed);
      mine.asked = ask(mine);
      mine.inputs = mine.asked.then(inputsNow, () => null); // who asked is told of the failure
      return mine.asked;
    },
    /** This turn or reply uses it now. */
    use(who: MicUser): void { user = who; },
    /** Nobody does: what happens to it then ends no turn. */
    free(): void { user = null; },
    drop,
  };
}

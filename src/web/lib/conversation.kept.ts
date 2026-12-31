import { keepStream } from "@/lib/mic.record.ts";
import { bargeStream } from "@/lib/conversation.mic.ts";

// The one microphone of a conversation (T-2593). Every opening makes the browser start a new echo canceller, which has to learn the room
// again and lets our own reply through until then. So the first turn opens it, every later turn and reply gets the same one, and it closes
// when the conversation ends. Nothing here reads or records it.

/** Who uses the microphone now, and what happens to him when it is gone or silent. */
export interface MicUser { ended: () => void; muted?: () => void }

/** `old`: the devices changed since it was opened, so the next one who asks gets a new one. `stream`: null while it is being opened. */
interface Kept { stream: MediaStream | null; old: boolean; asked?: Promise<MediaStream> }

export function createKept() {
  let cur: Kept | null = null;
  let user: MicUser | null = null;
  const changed = (): void => { if (cur) cur.old = true; };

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

  const usable = (k: Kept): boolean => !k.old && !k.stream?.getAudioTracks().some((t) => t.readyState === "ended");

  return {
    /** The microphone, opened when there is none or only an old one; it fails as getUserMedia does. Who asks checks afterwards whether he
     *  still wants it. */
    open(): Promise<MediaStream> {
      if (cur?.asked && usable(cur)) return cur.asked;
      drop();
      const mine: Kept = { stream: null, old: false };
      cur = mine;
      navigator.mediaDevices.addEventListener?.("devicechange", changed);
      return (mine.asked = ask(mine));
    },
    /** This turn or reply uses it now. */
    use(who: MicUser): void { user = who; },
    /** Nobody does: what happens to it then ends no turn. */
    free(): void { user = null; },
    drop,
  };
}

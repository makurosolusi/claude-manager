// Every xterm the shared connection feeds, by shell: the Terminal card reads the panel's instead of asking for the stream again.
import type { Terminal } from "@xterm/xterm";
import { b64ToBytes } from "./managers.term.ts";
import type { ManagersSocket } from "./managers.socket.ts";

/** ESC c: empties the terminal and its scrollback. */
export const RESET = "\x1bc";

/** Writes a shell's output into an xterm and tells the host once it is drawn. Every piece must come through here, or the host takes this page for a slow one. */
export function feed(socket: Pick<ManagersSocket, "shDrawn">, t: Pick<Terminal, "write">, f: { id: string; data: string }, done?: () => void): void {
  const bytes = b64ToBytes(f.data);
  t.write(bytes, () => {
    socket.shDrawn(f.id, bytes.byteLength);
    done?.();
  });
}

/** One fed xterm. Not `ready` while it is empty or a snapshot is still being drawn: nobody reads its lines then. */
export class Live {
  ready = false;
  private turn = 0;
  constructor(readonly term: Pick<Terminal, "write" | "buffer">) {}
  /** Call right after a snapshot was written. */
  drawing(): void {
    const turn = ++this.turn;
    this.ready = false;
    this.term.write("", () => { this.ready ||= turn === this.turn; });
  }
}

/** The panel's xterms. */
const panel = new Map<string, Live>();

/** The panel draws this shell: what it has is read from now on. Returns what takes it off again. */
export function putLive(id: string, live: Live): () => void {
  panel.set(id, live);
  return () => { if (panel.get(id) === live) panel.delete(id); };
}

export type TailSocket = Pick<ManagersSocket, "on" | "shSubscribe" | "shUnsubscribe" | "shRefresh" | "shDrawn">;
export interface Tail {
  id: string;
  /** The xterm to read now; null while the first picture is on its way. */
  read(): Pick<Terminal, "buffer"> | null;
  /** Gives the shell back. */
  off(): void;
}

const tails = new Map<string, { users: number; read: Tail["read"]; end: () => void }>();

/** Watches one shell without a view of its own. Two cards on one shell share one take and one xterm; neither sends input or a size. */
export function takeTail(socket: TailSocket, id: string, make: () => Terminal): Tail {
  const tail = tails.get(id) ?? startTail(socket, id, make);
  tails.set(id, tail);
  tail.users++;
  let held = true;
  return {
    id,
    read: tail.read,
    off() {
      if (!held) return;
      held = false;
      if (--tail.users > 0) return;
      tails.delete(id);
      tail.end();
    },
  };
}

function startTail(socket: TailSocket, id: string, make: () => Terminal) {
  let own: { live: Live; end: () => void } | null = null;
  const drop = () => { own?.end(); own = null; };
  const start = (coming: boolean) => {
    const t = make();
    const live = new Live(t);
    const size = (f: { cols: number; rows: number }) => { if (f.cols > 0 && f.rows > 0) t.resize(f.cols, f.rows); };
    const offs = [
      socket.on("sh.data", (f: { id: string; data: string }) => { if (f.id === id) feed(socket, t, f); }),
      socket.on("sh.size", (f: { id: string; cols: number; rows: number }) => { if (f.id === id) size(f); }),
      socket.on("sh.snapshot", (f: { id: string; data: string; cols: number; rows: number }) => {
        if (f.id !== id) return;
        t.write(RESET); // queued: t.reset() would run before a snapshot that still waits to be drawn
        size(f);
        feed(socket, t, f);
        live.drawing();
      }),
    ];
    own = { live, end: () => { offs.forEach((off) => off()); t.dispose(); } };
    if (!coming) socket.shRefresh(id, true);
    return live;
  };
  const read = (coming = false) => {
    const theirs = panel.get(id);
    if (theirs?.ready) {
      drop();
      return theirs.term;
    }
    if (theirs && !own) return null; // the panel asked for the picture itself
    const live = own?.live ?? start(coming);
    return live.ready ? live.term : null;
  };
  read(socket.shSubscribe(id)); // now, so the first picture finds its listener
  return { users: 0, read: () => read(), end: () => { drop(); socket.shUnsubscribe(id); } };
}

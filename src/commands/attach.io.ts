/** Everything `attach` touches outside the host socket, so tests can drive it without a terminal. */
export interface AttachIO {
  /** stdin and stdout are terminals: the mode switch can be asked here and raw mode works. */
  canAsk: boolean;
  out(data: string | Uint8Array): void;
  err(text: string): void;
  ask(question: string): Promise<string>;
  size(): { cols: number; rows: number };
  /** Raw mode on stdin; `setRaw(false)` must be safe to call more than once. */
  setRaw(on: boolean): void;
  /** Raw keyboard bytes. */
  onInput(fn: (bytes: Uint8Array) => void): void;
  onResize(fn: () => void): void;
  /** SIGINT, SIGTERM and SIGHUP. */
  onSignal(fn: () => void): void;
  close?(): void;
}

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
/** SIGHUP: the terminal window closed; the keyboard must still be released. */
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Real terminal: raw stdin, bytes on stdout, notes on stderr. */
export function terminalIO(): AttachIO {
  const tty = process.stdin.isTTY === true && process.stdout.isTTY === true;
  const listeners: Array<() => void> = [];
  return {
    canAsk: tty,
    out: (d) => void process.stdout.write(d),
    err: (t) => void process.stderr.write(t),
    ask: (q) =>
      new Promise((resolve) => {
        process.stderr.write(q);
        process.stdin.once("data", (d) => (process.stdin.pause(), resolve(String(d))));
        process.stdin.resume();
      }),
    size: () => ({ cols: process.stdout.columns || DEFAULT_COLS, rows: process.stdout.rows || DEFAULT_ROWS }),
    setRaw: (on) => void (tty && process.stdin.setRawMode(on)),
    onInput(fn) {
      process.stdin.on("data", fn);
      process.stdin.resume();
      listeners.push(() => process.stdin.off("data", fn));
    },
    onResize(fn) {
      process.stdout.on("resize", fn);
      listeners.push(() => process.stdout.off("resize", fn));
    },
    onSignal(fn) {
      for (const s of SIGNALS) process.on(s, fn);
      listeners.push(() => SIGNALS.forEach((s) => process.off(s, fn)));
    },
    close() {
      listeners.splice(0).forEach((off) => off());
      process.stdin.pause(); // releases stdin so the process can exit
    },
  };
}

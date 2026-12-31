import { ChatsFail, logKind, NoAnswer, within, type ChatsClient, type MakeClient } from "./chats.mtcute.ts";
import type { ChatsState } from "./chats.types.ts";
import type { ChatsApp } from "./chats.vault.ts";

// One sign-in at a time: the QR code, the scan, the two-step password. It ends as a signed-in client whose session is saved, or as
// a reason; what comes after either is chats.link.ts.

interface Sign {
  state: ChatsState;
  stop: AbortController;
  /** Settles when the library let go of this sign-in; never rejects. */
  done: Promise<void>;
  client: ChatsClient | null;
  wrong: boolean;
  answer: ((password: string) => void) | null;
  watch: Timer | null;
}
type Timer = ReturnType<typeof setTimeout>;

export interface SignInHost {
  make: MakeClient;
  changed: () => void;
  /** `answerMs`: until a step counts as unanswered. `signIdleMs`: until one nobody looks at is dropped. */
  times: { answerMs: number; signIdleMs: number };
  save(session: string): Promise<void>;
  forget(): Promise<void>;
  /** The client goes on as the connection. */
  signedIn(client: ChatsClient, session: string): void;
  failed(err: unknown): void;
  /** Signed in, but the session could not be saved; it is signed out again by now. */
  notSaved(): void;
}

/** Never keeps the process alive. */
export const later = (fn: () => void, ms: number): Timer => {
  const t = setTimeout(fn, ms);
  t.unref();
  return t;
};
export const quietly = (what: string, p: Promise<unknown>): Promise<void> => p.then(() => undefined, (err) => logKind(what, err));

export function createSignIn(o: SignInHost) {
  const { answerMs, signIdleMs } = o.times;
  let sign: Sign | null = null;
  let lookedAt = 0;
  let idle: Timer | undefined;

  function drop(): void {
    const old = sign;
    clearTimeout(idle);
    if (!old) return;
    sign = null;
    if (old.watch) clearTimeout(old.watch);
    old.stop.abort(new Error("the sign-in was stopped"));
    // Not at once: he may have scanned in this very moment, and then this client still has to sign out.
    void quietly("stop the sign-in", within(old.done, answerMs * 2)).then(() => old.client && quietly("close the sign-in", old.client.destroy()));
  }

  /** Dropped soon when nobody looks: its QR code gives the whole account. */
  function watchIdle(): void {
    clearTimeout(idle);
    idle = later(() => { drop(); o.changed(); }, lookedAt + signIdleMs - Date.now());
  }

  function begin(app: ChatsApp): void {
    drop();
    if (lookedAt + signIdleMs <= Date.now()) return; // tried again, and nobody is there to see it
    const s: Sign = { state: { step: "start" }, stop: new AbortController(), done: Promise.resolve(), client: null, wrong: false, answer: null, watch: null };
    sign = s;
    watchIdle();
    s.done = run(s, app).catch((err) => { if (sign === s) fail(err); });
  }

  function fail(err: unknown): void {
    drop();
    o.failed(err);
  }

  /** Telegram says nothing for a while: the library would wait for ever. */
  function expect(s: Sign, ms: number): void {
    if (s.watch) clearTimeout(s.watch);
    s.watch = later(() => { if (sign === s) fail(new NoAnswer("no answer while signing in")); }, ms);
  }

  /** `ms`: how long this step may take; null: it is his turn. */
  function step(s: Sign, next: ChatsState, ms: number | null): void {
    if (sign !== s) return;
    s.state = next;
    if (ms !== null) expect(s, ms);
    else if (s.watch) clearTimeout(s.watch);
    o.changed();
  }

  async function run(s: Sign, app: ChatsApp): Promise<void> {
    expect(s, answerMs);
    const client = await o.make(app);
    s.client = client;
    if (sign !== s) return;
    let hint: string | null | undefined;
    await client.signIn({
      signal: s.stop.signal,
      onUrl: (url, until) => step(s, { step: "scan", url, until }, Math.max(0, until - Date.now()) + answerMs),
      onScanned: () => step(s, { step: "connecting" }, answerMs),
      onWrong: () => { s.wrong = true; },
      async password() {
        // Only a help: he can type it without.
        hint ??= await within(client.passwordHint(), answerMs / 2).catch((err) => (logKind("read the password's hint", err), null));
        const given = new Promise<string>((resolve, reject) => {
          s.answer = resolve;
          const stopped = () => reject(s.stop.signal.reason);
          if (s.stop.signal.aborted) stopped();
          else s.stop.signal.addEventListener("abort", stopped, { once: true });
        });
        step(s, { step: "password", hint, wrong: s.wrong, busy: false }, null);
        return given;
      },
    });
    await keep(s, client);
  }

  /** From here on Telegram counts this computer as a device of his: whatever goes wrong, it is signed out there again. */
  async function keep(s: Sign, client: ChatsClient): Promise<void> {
    const undo = () => quietly("sign out again", within(client.logOut(), answerMs));
    if (sign !== s) return undo();
    step(s, { step: "connecting" }, answerMs * 2);
    let session: string;
    try {
      session = await within(client.exportSession(), answerMs);
      if (sign !== s) return undo();
      await o.save(session);
    } catch (err) {
      logKind("save the session", err);
      await undo();
      if (sign !== s) return;
      drop();
      return o.notSaved();
    }
    if (sign !== s) {
      await quietly("forget the session", o.forget());
      return undo();
    }
    if (s.watch) clearTimeout(s.watch);
    clearTimeout(idle);
    sign = null;
    o.signedIn(client, session);
  }

  /** Answers at once with `busy`; what Telegram says comes as the next state. The password is kept nowhere. */
  function password(given: unknown): ChatsState {
    if (typeof given !== "string" || !given) throw new ChatsFail("bad-request", "password: expected a text");
    const s = sign;
    if (s?.state.step !== "password") throw new ChatsFail("bad-request", "No password is asked for right now.");
    if (!s.answer) return s.state;
    const { answer } = s;
    s.answer = null;
    s.state = { ...s.state, wrong: false, busy: true };
    expect(s, answerMs * 2);
    answer(given);
    return s.state;
  }

  return {
    begin, drop, password,
    state: (): ChatsState | null => sign?.state ?? null,
    looked(): void {
      lookedAt = Date.now();
      if (sign) watchIdle();
    },
  };
}

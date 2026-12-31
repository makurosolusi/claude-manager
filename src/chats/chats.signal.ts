// "Something in his conversations changed", without saying what: managers.ws.ts turns it into the `chats` frame.
// A module of its own, so the socket never pulls in the Telegram side.

const listeners = new Set<() => void>();

export function chatsChanged(): void {
  for (const cb of listeners) cb();
}

/** Returns the way to stop listening. */
export function onChatsChanged(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** Runs `send` at once, then at most once per `ms`: what comes in between goes out as one at the end. */
export function throttled(send: () => void, ms: number): { hit(): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let again = false;
  const run = () => {
    again = false;
    timer = setTimeout(() => {
      timer = null;
      if (again) run();
    }, ms);
    send();
  };
  return {
    hit: () => (timer ? void (again = true) : run()),
    stop: () => void (timer && clearTimeout(timer)),
  };
}

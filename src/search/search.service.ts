import { ChatIndex, isBusy } from "./search.index.ts";
import { ChatReader } from "./search.reader.ts";

// The one chat index of this dashboard process: opened and kept up to date from its start, read by GET /api/search.

let running: { ix: ChatIndex; reader: ChatReader } | null = null;
const log = (line: string) => console.warn(line);

/** Starts reading the chats in the background; returns the way to stop. A read-only dashboard writes nothing, so it has no index. */
export function startChatSearch(readOnly: boolean): () => void {
  if (readOnly) return () => undefined;
  try {
    const ix = ChatIndex.open(undefined, log);
    const reader = new ChatReader(ix, log);
    running = { ix, reader };
    reader.start();
  } catch (err) {
    log(`chat search is off until the dashboard starts again: ${(err as Error).message}`);
  }
  return () => {
    running?.reader.stop();
    running?.ix.close();
    running = null;
  };
}

/** Asks the index; null while there is none, or when it turned out broken (it then starts over by itself). */
export function askChats<T>(ask: (ix: ChatIndex) => T): T | null {
  if (!running) return null;
  try {
    return ask(running.ix);
  } catch (err) {
    if (!isBusy(err)) running.reader.recover(err as Error);
    return null;
  }
}

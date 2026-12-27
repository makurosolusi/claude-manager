import { afterAll, beforeAll } from "bun:test";
import { CHATS_OPEN_KEY } from "../src/web/lib/workspace.chats.panel.ts";

/** The chats panel starts closed; a file that reads the list inside it calls this once, at its top level. */
export function keepChatsOpen(): void {
  const g = globalThis as unknown as { localStorage?: unknown };
  let saved: unknown;
  beforeAll(() => {
    saved = g.localStorage;
    g.localStorage = { getItem: (k: string) => (k === CHATS_OPEN_KEY ? "open" : null), setItem: () => {}, removeItem: () => {} };
  });
  afterAll(() => { g.localStorage = saved; });
}

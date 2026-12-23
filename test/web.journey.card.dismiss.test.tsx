import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { isDismissed, readDismissed, saveDismissed } from "../src/web/lib/workspace.journey.ts";

// T-622: × hides the journey card for one chat until a new request starts there; the choice is kept in localStorage per chat.
const NOW = Date.now();
const journey = (requestId: number): Journey => ({
  requestId, title: `Request ${requestId}`, asked: "", askedAt: NOW, state: "working",
  steps: [{ title: "Build", state: "now" }], done: 0, total: 1, eta: null, waiting: [], events: [], updatedAt: NOW,
});

const g = globalThis as { localStorage?: unknown };
const saved = g.localStorage;
afterEach(() => { g.localStorage = saved; });
const memory = () => {
  const m = new Map<string, string>();
  return { m, store: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } };
};

describe("journey dismissal", () => {
  test("saved per chat and read back; missing or blocked storage means not dismissed", () => {
    const { m, store } = memory();
    g.localStorage = store;
    expect(readDismissed("chat-a")).toBe(0);
    saveDismissed("chat-a", 7);
    expect([...m]).toEqual([["cm-journey-dismissed:chat-a", "7"]]); // the key already in his browser
    expect(readDismissed("chat-a")).toBe(7);
    expect(readDismissed("chat-b")).toBe(0);
    g.localStorage = { getItem: () => { throw new Error("blocked"); } };
    expect(readDismissed("chat-a")).toBe(0);
  });

  test("stays dismissed until a newer request starts", () => {
    expect(isDismissed([journey(5), journey(7)], 7)).toBe(true);
    expect(isDismissed([journey(8)], 7)).toBe(false);
    expect(isDismissed([journey(5)], 0)).toBe(false);
  });

  test("the card offers × only with a chat id, and draws nothing once dismissed for that chat", () => {
    const { store } = memory();
    g.localStorage = store;
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey(3)]} hidePaths={false} />)).not.toContain("Hide for this chat");
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey(3)]} hidePaths={false} chatId="chat-a" />)).toContain('aria-label="Hide for this chat"');
    saveDismissed("chat-a", 3);
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey(3)]} hidePaths={false} chatId="chat-a" />)).toBe("");
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey(3)]} hidePaths={false} chatId="chat-b" />)).toContain("Request 3");
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey(3), journey(4)]} hidePaths={false} chatId="chat-a" />)).toContain("Request 4");
  });
});

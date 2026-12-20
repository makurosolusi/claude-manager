import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";

// QC12 (T-606): at 390 px the "You asked:" line, holding a long unbroken word or URL, ran past the card and was cut off by overflow-hidden.
const NOW = Date.now();
const journey = (asked: string): Journey => ({
  requestId: 1, title: "Fix login", asked, askedAt: NOW, state: "working",
  steps: [{ title: "Build", state: "now" }], done: 0, total: 1, eta: null, waiting: [], events: [], updatedAt: NOW,
});

describe("qc12 journey card", () => {
  test("the 'You asked' line wraps a long unbroken word instead of overflowing the card", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey("https://example.com/" + "a".repeat(140))]} hidePaths={false} />);
    const p = html.match(/<p class="([^"]*)">You asked:/);
    expect(p).not.toBeNull();
    expect(p![1]).toMatch(/break-words|break-all|\[overflow-wrap:anywhere\]|min-w-0/);
    expect(p![1]).toMatch(/break-words|break-all|\[overflow-wrap:anywhere\]/);
  });
});

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { etaText, minutesText, orderJourneys, stepsText } from "../src/web/lib/workspace.journey.ts";

const NOW = Date.now();
const journey = (over: Partial<Journey> = {}): Journey => ({
  requestId: 1, title: "Add a login page", asked: "Please add login", askedAt: NOW - 600_000, state: "working",
  steps: [
    { title: "Plan the page", state: "done" },
    { title: "Build the form", state: "now", who: "Cody" },
    { title: "Check it", state: "next" },
  ],
  done: 1, total: 3, eta: { minMin: 10, maxMin: 25, partial: false }, waiting: [], updatedAt: NOW,
  events: [{ at: NOW - 120_000, text: "Cody started: Build the form", tone: "info" }, { at: NOW - 300_000, text: "Finished: Plan the page", tone: "success" }],
  ...over,
});

describe("journey view logic", () => {
  test("time left: a range, at least when partial, nothing when not measured", () => {
    expect(etaText({ minMin: 10, maxMin: 25, partial: false })).toBe("About 10–25 min left");
    expect(etaText({ minMin: 10, maxMin: 25, partial: true })).toBe("At least 10–25 min left");
    expect(etaText({ minMin: 5, maxMin: 5, partial: false })).toBe("About 5 min left");
    expect(etaText({ minMin: 50, maxMin: 80, partial: false })).toBe("About 50 min–1 h 20 min left");
    expect(etaText(null)).toBeNull();
    expect(minutesText(120)).toBe("2 h");
  });
  test("step text", () => {
    expect(stepsText({ done: 1, total: 3, state: "working" })).toBe("1 of 3 done");
    expect(stepsText({ done: 0, total: 0, state: "working" })).toBe("Not started");
    expect(stepsText({ done: 3, total: 3, state: "done" })).toBe("All 3 steps done");
  });
  test("the request that waits on the owner comes first; finished ones are dropped", () => {
    const order = orderJourneys([journey({ requestId: 1, state: "done" }), journey({ requestId: 2, state: "working" }), journey({ requestId: 3, state: "waiting" })]);
    expect(order.map((j) => j.requestId)).toEqual([3, 2]);
  });
});

describe("JourneyCard", () => {
  test("nothing to show draws nothing", () => {
    expect(renderToStaticMarkup(<JourneyCard journeys={undefined} hidePaths={false} />)).toBe("");
    expect(renderToStaticMarkup(<JourneyCard journeys={[]} hidePaths={false} />)).toBe("");
  });
  test("opened: title, steps with plain words, time left, timeline; no progress bar", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} hidePaths={false} defaultOpen />);
    expect(html).toContain("Add a login page");
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain(` hidden=""`);
    expect(html).toContain("Build the form");
    expect(html).toContain("In progress");
    expect(html).toContain("Up next");
    expect(html).toContain('aria-current="step"');
    expect(html).not.toContain('role="progressbar"');
    expect(html).toContain("About 10–25 min left");
    expect(html).toContain("What happened so far");
    expect(html).toContain("Finished: Plan the page");
    expect(html).toContain("2m ago");
  });
  test("a step the watchdog stopped says so in plain words", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey({ steps: [{ title: "Build", state: "stuck", why: "stopped by the watchdog" }, { title: "Ship", state: "next" }] })]} hidePaths={false} defaultOpen />);
    expect(html).toContain("claude-manager stopped the helper, which hung or was cut off");
    expect(html).not.toMatch(/>[^<]*watchdog/);
  });
  test("collapsed by default: one slim line with the title, the state word and the count; the body is hidden", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} hidePaths={false} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(` hidden=""`);
    expect(html).toContain("Add a login page");
    expect(html).toContain(">Working<");
    expect(html).toContain("1 of 3 done");
    expect(html).toContain("min-h-9");
    expect(html).not.toContain("max-h-[30vh]");
  });
  test("a finished request draws nothing: never 'Working' with every step done", () => {
    const all = journey({ steps: [{ title: "Build", state: "done" }], done: 1, total: 1 });
    expect(renderToStaticMarkup(<JourneyCard journeys={[all]} hidePaths={false} />)).toBe("");
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey({ state: "done" })]} hidePaths={false} />)).toBe("");
  });
  test("one step count only, and the state word shows on phones too", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} hidePaths={false} />);
    expect(html).not.toContain("1/3");
    expect(html).not.toContain("2 of 3");
    expect(html).toMatch(/<span class="truncate" title="Working">Working<\/span>/);
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey({ state: "stuck" })]} hidePaths={false} />)).toContain(">Stuck<");
  });
  test("waiting on you: the time left pauses until the owner answers", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey({ state: "waiting", waiting: ["Approve"] })]} hidePaths={false} />);
    expect(html).toContain("Paused until you answer");
    expect(html).not.toContain("min left");
    expect(html).toContain(">Waiting on you<");
  });
  test("shorter on phones: the opened card caps at 30vh below sm, 45vh above", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} hidePaths={false} defaultOpen />);
    expect(html).toContain("max-h-[30vh] sm:max-h-[45vh]");
  });
  test("no measured time: no time text; partial reads at least", () => {
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey({ eta: null })]} hidePaths={false} />)).not.toMatch(/(?:About|At least) .* left/);
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey({ eta: { minMin: 3, maxMin: 9, partial: true } })]} hidePaths={false} />)).toContain("At least 3–9 min left");
  });
  test("waiting on you: the item, an answer action and the amber chip", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey({ state: "waiting", waiting: ["Approve the design"] })]} hidePaths={false} onAnswer={() => {}} />);
    expect(html).toContain("Approve the design");
    expect(html).toContain("Answer below");
    expect(html).toContain("text-tone-warning-fg");
  });
  test("privacy: paths in the journey text are masked unless privacy is known to be off", () => {
    const j = journey({ title: "Edit /Users/me/secret/app.ts", asked: "see /Users/me/secret/app.ts" });
    const masked = renderToStaticMarkup(<JourneyCard journeys={[j]} hidePaths />);
    expect(masked).not.toContain("/Users/me/secret");
    expect(masked).toContain("…/app.ts");
    expect(renderToStaticMarkup(<JourneyCard journeys={[j]} hidePaths={undefined} />)).not.toContain("/Users/me/secret");
    expect(renderToStaticMarkup(<JourneyCard journeys={[j]} hidePaths={false} />)).toContain("/Users/me/secret/app.ts");
  });
  test("calm and accessible: 44 px targets below sm, focus ring, motion only under motion-safe", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey({ waiting: ["x"] })]} hidePaths={false} onAnswer={() => {}} />);
    expect(html).toContain("min-h-11");
    expect(html).toContain("max-sm:min-h-11");
    expect(html).toContain("focus-visible:outline-ring");
    expect(html).toContain("motion-safe:animate-spin");
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toMatch(/(?<!motion-safe:)animate-spin/);
  });
  test("other requests switch via chips", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey(), journey({ requestId: 2, title: "Fix the footer", state: "stuck" })]} hidePaths={false} />);
    expect(html).toContain("Fix the footer");
  });
});

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { etaText, minutesText, orderJourneys, progressOf, stepsText } from "../src/web/lib/workspace.journey.ts";
import { focusTopic } from "../src/web/lib/topic.focus.ts";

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
    expect(html).toContain("The app stopped the helper, which hung or was cut off");
    expect(html).not.toMatch(/>[^<]*watchdog/);
  });
  test("collapsed by default: a row with the name, the state word and how far it is; the details are hidden", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} hidePaths={false} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(` hidden=""`);
    expect(html).toContain("Add a login page");
    expect(html).toContain(">Working<");
    expect(html).toContain(">33% · step 2 of 3 · Build the form<");
    expect(html).toContain("width:33%");
    expect(html).not.toContain("max-h-[30vh]");
  });
  test("each request has its own row with its name and colour; three show, then 'N more'", () => {
    const topics = [1, 2, 3, 4, 5].map((id) => ({ id, name: `Name ${id}`, hue: (id % 4) as 0 | 1 | 2 | 3, steps: [], runs: [] }));
    const html = renderToStaticMarkup(<JourneyCard journeys={topics.map((t) => journey({ requestId: t.id }))} topics={topics} hidePaths={false} />);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(3);
    expect(html).toContain('<span class="sr-only">About: </span>Name 1');
    expect(html).toContain("bg-(--bot-teal)");
    expect(html).toContain('aria-label="Details of Name 2"');
    expect(html).not.toContain("Name 4");
    expect(html).toContain("2 more");
  });
  test("a request that is its own only step, or has none yet, has no bar and no percent: only what happens now", () => {
    const own = journey({ steps: [{ title: "Add a login page", state: "now", who: "Builder" }], done: 0, total: 1, events: [] });
    const none = journey({ steps: [], done: 0, total: 0, state: "next", events: [] });
    expect(progressOf(own)).toEqual({ percent: null, text: "Builder" });
    expect(progressOf(none)).toEqual({ percent: null, text: "Not started" });
    const html = renderToStaticMarkup(<JourneyCard journeys={[own]} hidePaths={false} />);
    expect(html).not.toContain("%");
    expect(html).not.toContain("step 1 of");
  });
  test("percent counts finished steps only; without a step under way the state is named", () => {
    const j = journey({ steps: [{ title: "A", state: "done" }, { title: "B", state: "done" }, { title: "C", state: "next" }], done: 2, state: "paused" });
    expect(progressOf(j)).toEqual({ percent: 67, text: "67% · step 3 of 3 · Paused" });
  });
  test("folded: one line with the name and how many more", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey(), journey({ requestId: 2, title: "Fix the footer" })]} hidePaths={false} folded />);
    expect(html).toContain(">+1<");
    expect(html).not.toContain("Fix the footer");
    expect(html).not.toContain("aria-pressed");
  });
  test("the chosen request is pressed", () => {
    focusTopic("chat-row", 1);
    expect(renderToStaticMarkup(<JourneyCard chatId="chat-row" journeys={[journey()]} hidePaths={false} />)).toContain('aria-pressed="true"');
    focusTopic("chat-row", null);
  });
  test("a finished request draws nothing: never 'Working' with every step done", () => {
    const all = journey({ steps: [{ title: "Build", state: "done" }], done: 1, total: 1 });
    expect(renderToStaticMarkup(<JourneyCard journeys={[all]} hidePaths={false} />)).toBe("");
    expect(renderToStaticMarkup(<JourneyCard journeys={[journey({ state: "done" })]} hidePaths={false} />)).toBe("");
  });
  test("the state word shows on phones too", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} hidePaths={false} />);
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
    expect(html).toContain('data-act="think"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain("animate-spin");
  });
  test("other requests have rows of their own", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey(), journey({ requestId: 2, title: "Fix the footer", state: "stuck" })]} hidePaths={false} />);
    expect(html).toContain("Fix the footer");
  });
});

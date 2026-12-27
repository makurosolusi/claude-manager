import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";
import type { Topic } from "../src/board/board.types.ts";
import type { Journey } from "../src/board/journey.types.ts";
import type { WorkView } from "../src/board/work.state.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { SENTENCE } from "../src/web/components/requests.row.tsx";
import { StateBadge } from "../src/web/components/state.badge.tsx";
import { TOPIC_COLOR } from "../src/web/components/topic.tag.tsx";
import type { ToneKey } from "../src/web/lib/color.tokens.ts";
import type { Sentence } from "../src/web/lib/requests.smart.ts";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { etaText, minutesText, orderJourneys, progressOf, revealDelta, saveFolded, stepsText } from "../src/web/lib/workspace.journey.ts";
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
  test("a put-off or kept request says so instead of Paused, once, and stays listed", () => {
    const held = (until: number | null) => renderToStaticMarkup(<JourneyCard journeys={[journey({ state: "paused", held: { until }, title: "Add a login page", steps: [{ title: "Add a login page", state: "next" }], done: 0, total: 1, eta: null })]} hidePaths={false} defaultOpen />);
    const later = held(new Date(2026, 11, 25, 9).getTime());
    expect(later).toContain("Put off until 25 Dec");
    expect(later).toContain("Nobody is working on it.");
    expect(later).not.toContain("Started, waiting its turn to go on");
    expect(held(null)).toContain("Kept for later");
  });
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
  test("opening another row moves the details there", async () => {
    const restore = installTinyDom();
    const box = tinyBox();
    const root = createRoot(box);
    type Node = { childNodes: Node[] };
    const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
    const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { "aria-label"?: string; onClick?: () => void } | undefined;
    const rows = () => markupOf(box).split("<LI ").slice(1);
    try {
      flushSync(() => root.render(createElement(JourneyCard, { journeys: [journey({ updatedAt: NOW + 1 }), journey({ requestId: 2, title: "Fix the footer" })], hidePaths: false })));
      const open = (name: string) => flushSync(() => propsOf(all(box as unknown as Node).find((n) => propsOf(n)?.["aria-label"] === `Details of ${name}`)!)!.onClick!());
      open("Add a login page");
      expect(rows()[0]).toContain("You asked:");
      expect(rows()[1]).not.toContain("You asked:");
      open("Fix the footer");
      expect(rows()[0]).not.toContain("You asked:");
      expect(rows()[1]).toContain("You asked:");
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
      restore();
    }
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
    expect(progressOf(j)).toEqual({ percent: 67, text: "67% · 2 of 3 done" });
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
  test("waiting for you: the time left pauses until the owner answers", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey({ state: "waiting", waiting: ["Approve"] })]} hidePaths={false} />);
    expect(html).toContain("Paused until you answer");
    expect(html).not.toContain("min left");
    expect(html).toContain(">Waiting for you<");
  });
  test("shorter on phones: the opened card caps at 30vh below sm, 45vh above", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} hidePaths={false} defaultOpen />);
    expect(html).toContain("max-h-[45vh] sm:max-h-[60vh]");
  });
  test("details open inside the clicked row, before the next one", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey({ updatedAt: NOW + 1 }), journey({ requestId: 2, title: "Fix the footer" })]} hidePaths={false} defaultOpen />);
    const [first, second] = html.split('<li class="flex min-w-0 flex-col').slice(1);
    expect(first).toContain("Build the form</span>");
    expect(first).toContain("Asked 10m ago");
    expect(second).toContain("Fix the footer");
    expect(second).not.toContain("You asked:");
    expect(html.match(/aria-expanded="true" aria-controls=/g)).toHaveLength(1);
  });
  test("a request without steps says what happens, what he asked and when, and repeats no title", () => {
    const own = (over: Partial<Journey>) => renderToStaticMarkup(<JourneyCard journeys={[journey({ steps: [{ title: "Add a login page", state: "next" }], done: 0, total: 1, eta: null, events: [], state: "next", ...over })]} hidePaths={false} defaultOpen />);
    const html = own({});
    expect(html).toContain("Not started yet: it waits its turn.");
    expect(html).toContain("You asked:");
    expect(html).toContain("Asked 10m ago");
    expect(html).not.toContain("0 of 1 done");
    expect(html).not.toContain('aria-label="Steps"');
    expect(html).not.toContain(">Add a login page</p>");
    expect(own({ state: "paused" })).toContain("Nobody is working on it right now.");
    expect(own({ steps: [], total: 0 })).not.toContain("of 0");
    const long = "Add a login page with a password reset and a remember me box";
    expect(own({ title: long, steps: [{ title: long, state: "next" }] })).toContain(`>${long}</p>`);
    const named = renderToStaticMarkup(<JourneyCard journeys={[journey({ steps: [], total: 0, done: 0 })]} topics={[{ id: 1, name: "Login", hue: 0, steps: [], runs: [] }]} hidePaths={false} defaultOpen />);
    expect(named).toContain(">Add a login page</p>");
  });
  test("what he asked is left out when it only repeats the title", () => {
    const html = (asked: string) => renderToStaticMarkup(<JourneyCard journeys={[journey({ asked })]} hidePaths={false} defaultOpen />);
    expect(html("Add  a login\npage.")).not.toContain("You asked:");
    expect(html("Add a login page with Google")).toContain("You asked:");
  });
  test("the card scrolls the least that shows an opened row, else puts it at the top", () => {
    expect(revealDelta(0, 100, 300)).toBe(0);
    expect(revealDelta(250, 100, 300)).toBe(50);
    expect(revealDelta(250, 400, 300)).toBe(250);
    expect(revealDelta(-20, 100, 300)).toBe(-20);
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
  describe("a row opens with the state of the My requests card", () => {
    const idle = { steps: [], done: 0, total: 0, eta: null };
    const check: WorkView = { state: "paused", reason: "check", since: NOW, workers: 0, asks: 0 };
    const draw = (over: Partial<Journey>, defaultOpen = false) => renderToStaticMarkup(<JourneyCard journeys={[journey({ ...idle, ...over })]} hidePaths={false} defaultOpen={defaultOpen} />);
    const DAY = 86_400_000;
    const old = { updatedAt: NOW - 2 * DAY, askedAt: NOW - 3 * DAY };
    const cases: [string, Partial<Journey>, Sentence, ToneKey, string][] = [
      ["working", { state: "working" }, "working", "info", "Working"],
      ["waiting for him", { state: "working", waiting: ["Which colour?"] }, "waiting", "warning", "Waiting for you"],
      ["failed", { state: "stuck" }, "stuck", "danger", "Stuck"],
      ["waiting its turn", { state: "next" }, "turn", "neutral", "Waiting its turn"],
      ["left lying", { state: "next", ...old }, "still", "danger", "Nobody is on it"],
      ["paused", { state: "paused" }, "paused", "neutral", "Started, waiting its turn to go on"],
      ["paused for days", { state: "paused", ...old }, "paused", "danger", "Started, waiting its turn to go on"],
      ["checked by its manager", { state: "paused", work: check }, "reviewing", "info", "Finished, the manager is checking it"],
      ["ready for him", { state: "paused", work: check, ...old }, "checking", "success", "Finished, for you to check"],
      ["kept", { state: "paused", held: { until: null } }, "kept", "neutral", "Kept for later"],
    ];
    test.each(cases)("%s", (_name, over, kind, tone, word) => {
      const [, Icon, motion] = SENTENCE[kind];
      const badge = renderToStaticMarkup(<StateBadge size="sm" tone={tone} Icon={Icon} motion={motion} />);
      const html = draw(over);
      expect(html).toMatch(/<button type="button" aria-pressed="false"[^>]*><span aria-hidden="true"[^>]*state-badge/);
      expect(html).toContain(badge);
      expect(html).toContain(`>${word}<`);
      // The folded line opens with it too.
      saveFolded(true);
      try { expect(draw(over)).toContain(badge); } finally { saveFolded(false); }
    });
    test("being checked is never called paused or unattended, also opened and in Indonesian", () => {
      const over = { state: "paused" as const, work: check };
      const html = draw(over, true);
      expect(html).not.toContain("Started, waiting its turn to go on");
      expect(html).not.toContain("Nobody is working on it");
      setCurrentLang("id");
      try {
        const id = draw(over, true);
        expect(id).toContain(">Selesai, sedang diperiksa manager<");
        expect(id).not.toContain("Sudah dimulai, menunggu giliran dilanjutkan");
      } finally { setCurrentLang("en"); }
    });
    test("the request's own colour stays on its name", () => {
      const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} topics={[{ id: 1, name: "Login", hue: 2 } as Topic]} hidePaths={false} />);
      expect(html).toContain(TOPIC_COLOR[2]!);
    });
    test("Ask has the card's icon, not on a phone", () => {
      const html = renderToStaticMarkup(<JourneyCard journeys={[journey()]} hidePaths={false} onAsk={() => {}} />);
      expect(html).toMatch(/<svg[^>]*class="[^"]*lucide-message-circle-question[^"]*max-sm:hidden[^"]*"[^>]*>.*?<\/svg>Ask<\/button>/);
    });
  });
  test("other requests have rows of their own", () => {
    const html = renderToStaticMarkup(<JourneyCard journeys={[journey(), journey({ requestId: 2, title: "Fix the footer", state: "stuck" })]} hidePaths={false} />);
    expect(html).toContain("Fix the footer");
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserAdviceList } from "../src/web/components/browser.advice.tsx";
import { BrowserVerdictLine, LoadError } from "../src/web/components/browser.head.tsx";
import { BrowserHistory } from "../src/web/components/browser.history.tsx";
import { RecentCards } from "../src/web/components/browser.recent.cards.tsx";
import { StartBar, typingIn } from "../src/web/components/browser.start.tsx";
import { BrowserGrid } from "../src/web/components/browser.tile.tsx";
import { browserVerdict, startPlaces, type BrowserAdvice, type BrowserFacts, type RecentCard } from "../src/web/lib/browser.judge.ts";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";
import { trashProfiles } from "../src/web/lib/browser.page.data.ts";

const noop = () => {};
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const card: RecentCard = { session: "b-1", profile: "shop", thumb: "1.jpg", name: "example.com/pay", who: "Parrot", when: "6h ago", outcome: "done", outcomeText: "Completed", url: "https://example.com/pay", history: "#/browser?tab=history&open=b-1" };
const advice: BrowserAdvice[] = [
  { kind: "leftovers", id: "leftovers", tone: "info", name: "2 profiles look like leftovers", why: "Not used for 3 days", action: "Move to Trash", names: ["a", "b"], bytes: 0, bytesKnown: false },
  { kind: "failed", id: "failed:b-9", session: "b-9", tone: "warning", name: "Parrot's last browser stopped on an error", why: "Timed out", action: "See what happened" },
];

describe("what is shown is counted", () => {
  const facts: BrowserFacts = { sessions: [], profiles: [], recent: [], history: [], managers: [], cap: 3 };
  test("a watch-only browser is not \"No browser is open\"", () => {
    expect(browserVerdict({ ...facts, seen: 1 }, 0)).toMatchObject({ level: "good", title: "1 browser is open, watch only" });
    expect(browserVerdict({ ...facts, seen: 2 }, 0).title).toBe("2 browsers are open, watch only");
  });
  test("ours and watch-only are added up; a pending permission ask takes the green check away", () => {
    const mine = { id: "b-1", profile: "default", control: "owner", startedBy: "owner", owner: { agent: "owner" } } as BrowserSession;
    expect(browserVerdict({ ...facts, sessions: [mine], seen: 1 }, 0)).toMatchObject({ title: "2 browsers open", line: "You are using it · 1 watch only · room for 1 more" });
    expect(browserVerdict({ ...facts, sessions: [{ ...mine, ask: { origin: "https://example.com", wants: ["camera"] } } as BrowserSession] }, 0).level).toBe("warn");
  });
  test("a lone card lies sideways; two keep the grid", () => {
    const outside = { id: "b-seen-1", kind: "chrome-debug-port" as const, starter: null, firstSeen: 0 };
    const grid = (seen: (typeof outside)[]) => renderToStaticMarkup(<BrowserGrid sessions={[]} seen={seen} loading={false} feed={null} stageId={null} onOpen={noop} onNew={noop} />);
    expect(grid([outside])).toContain("@2xl:grid-cols-[360px_minmax(0,1fr)]");
    const two = grid([outside, { ...outside, id: "b-seen-2" }]);
    expect(two).not.toContain("@2xl:grid-cols-[360px");
    expect(two).toContain("xl:grid-cols-3");
  });
});

describe("small finishes", () => {
  test("chips drop \"www.\"", () => {
    expect(startPlaces(["https://www.bbc.com"], [])[0]!.label).toBe("bbc.com");
  });
  test("an advice reason is muted; only its icon keeps the tone", () => {
    const html = renderToStaticMarkup(<BrowserAdviceList advice={advice} profiles={[]} readOnly={false} busy={false} onTrash={noop} onDismiss={noop} />);
    expect(html).not.toMatch(/<span title="Not used for 3 days" class="[^"]*text-tone-/);
    expect(html).toMatch(/state-badge [^"]*text-tone-info-fg/);
  });
});

describe("header line", () => {
  test("each separator stays with the piece before it", () => {
    const html = renderToStaticMarkup(<BrowserVerdictLine verdict={{ level: "good", title: "No browser is open", line: "You used one · room for 3" }} />);
    expect(html).toContain("No browser is open</span> · You used one · room for 3");
  });
  test("Take over only when an agent waits", () => {
    expect(renderToStaticMarkup(<BrowserVerdictLine verdict={{ level: "warn", title: "Parrot needs you", line: "CAPTCHA", takeOver: "b-1" }} onTakeOver={noop} />)).toContain(">Take over<");
    expect(renderToStaticMarkup(<BrowserVerdictLine verdict={{ level: "good", title: "No browser is open", line: "" }} onTakeOver={noop} />)).not.toContain("Take over");
  });
});

describe("start bar", () => {
  const html = (over: Partial<Parameters<typeof StartBar>[0]> = {}) => renderToStaticMarkup(<StartBar choices={[]} places={[{ url: "https://example.com", label: "example.com" }]} busy={false} error={null} onStart={noop} {...over} />);
  test("one field, one Open, the places; a first use starts on the default profile", () => {
    expect(html()).toContain("Search or type an address");
    expect(html()).toContain("Profile: default");
    expect(html().match(/>Open</g)).toHaveLength(1);
    expect(html()).toContain(">example.com<");
  });
  test("opening, and a refusal under the field with its way out", () => {
    expect(html({ busy: true })).toContain("Opening…");
    const refused = html({ error: "No room for another browser.", wayOut: <button type="button">Close your oldest one</button> });
    expect(refused).toContain("No room for another browser.");
    expect(refused).toContain("Close your oldest one");
  });
  test("\"/\" is left to fields and dialogs", () => {
    expect(typingIn({ tagName: "INPUT" })).toBe(true);
    expect(typingIn({ tagName: "BUTTON", closest: () => ({}) })).toBe(true);
    expect(typingIn({ tagName: "BODY", closest: () => null })).toBe(false);
  });
});

describe("worth doing", () => {
  const html = (readOnly: boolean) => renderToStaticMarkup(<BrowserAdviceList advice={advice} profiles={[]} readOnly={readOnly} busy={false} onTrash={noop} onDismiss={noop} />);
  test("leftovers offer Move to Trash and the list; a failed session links to History", () => {
    expect(html(false)).toContain("Move to Trash");
    expect(html(false)).toContain("Which ones");
    expect(html(false)).toContain('href="#/browser?tab=history&amp;open=b-9"');
    expect(html(true)).not.toContain("Move to Trash");
  });
});

describe("leftovers and undo", () => {
  test("says how many, names each one left with why, and Undo restores that batch", async () => {
    const asked: [string, unknown][] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = String(input);
      if (!path.includes("/profiles/")) return Response.json({ token: "t" });
      asked.push([path, JSON.parse(String(init?.body))]);
      return Response.json(path.endsWith("/trash") ? { batch: "x1", moved: ["a"], bytes: 0, skipped: [{ name: "b", reason: "in use" }] } : { restored: ["a"], renamed: [], kept: [] });
    }) as typeof fetch;
    const moved = await trashProfiles(["a", "b"]);
    expect(moved.text).toBe("Moved 1 profile to the Trash. Left in place: b (in use).");
    expect((await moved.undo!()).text).toBe("Restored 1 profile.");
    expect(asked.map(([p, body]) => [p.split("/").at(-1), body])).toEqual([["trash", { names: ["a", "b"] }], ["restore", { batch: "x1" }]]);
  });
});

test("Undo onto a name in use says where the old one went, and never \"Restored 0\"", async () => {
  let answer = { restored: ["work-restored"], renamed: [{ from: "work", to: "work-restored" }], kept: [] as string[] };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = String(input);
    if (!path.includes("/profiles/")) return Response.json({ token: "t" });
    return Response.json(path.endsWith("/trash") ? { batch: "x1", moved: ["work"], bytes: 0, skipped: [] } : answer);
  }) as typeof fetch;
  const moved = await trashProfiles(["work"], true);
  expect(await moved.undo!()).toEqual({ tone: "success", text: "work is back in use, so the old one came back as work-restored." });
  answer = { restored: [], renamed: [], kept: ["work"] };
  expect(await moved.undo!()).toEqual({ tone: "danger", text: "Still in the Trash: work." });
});

describe("recent cards", () => {
  const html = (cards: Parameters<typeof RecentCards>[0]["cards"], readOnly = false) => renderToStaticMarkup(<RecentCards cards={cards} readOnly={readOnly} busy={false} onOpen={noop} onRetry={noop} />);
  test("a lazy picture, its steps in History and Open again; four first, then Show more", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ ...card, session: `b-${i}` }));
    expect(html(many).match(/loading="lazy"/g)).toHaveLength(4);
    expect(html(many)).toContain("Show more");
    expect(html([card])).toContain("Open again");
    expect(html([card])).toContain('href="#/browser?tab=history&amp;open=b-1"');
    expect(html([{ ...card, url: null }])).not.toContain("Open again");
    expect(html([card], true)).not.toContain("Open again");
  });
  test("no saved picture: a compact row with the site's letter and a shown Open again", () => {
    const row = html([{ ...card, thumb: "" }]);
    expect(row).not.toContain("<img");
    expect(row).toMatch(/aria-hidden="true" class="[^"]*size-10[^"]*bg-role-\d+-bg[^"]*">E</);
    expect(row).toContain(">Open again<");
    expect(row).not.toContain("opacity-0");
    expect(html([card])).toContain("w-18");
  });
  test("Failed is a warning with an icon; Completed says nothing", () => {
    expect(html([card])).not.toContain("Completed");
    expect(html([{ ...card, outcome: "failed", outcomeText: "Failed" }])).toMatch(/text-tone-warning-fg"><svg[^]*?<\/svg>Failed</);
  });
  test("hidden without history; a failed read offers Retry", () => {
    expect(html([])).toBe("");
    expect(html("failed")).toContain("Retry");
    expect(renderToStaticMarkup(<LoadError what="profiles" message="down" onRetry={noop} />)).toContain("Couldn&#x27;t load profiles. down");
  });
});

describe("history links", () => {
  test("a profile in the address is named, with the way back to all", () => {
    const html = renderToStaticMarkup(<BrowserHistory profile="shop" />);
    expect(html).toContain("Only profile shop.");
    expect(html).toContain("Show all");
  });
});

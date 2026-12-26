import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserAdviceList } from "../src/web/components/browser.advice.tsx";
import { LoadError, VerdictLine } from "../src/web/components/browser.head.tsx";
import { BrowserHistory } from "../src/web/components/browser.history.tsx";
import { RecentCards } from "../src/web/components/browser.recent.cards.tsx";
import { StartBar, typingIn } from "../src/web/components/browser.start.tsx";
import type { BrowserAdvice, RecentCard } from "../src/web/lib/browser.judge.ts";
import { trashProfiles } from "../src/web/lib/browser.page.data.ts";

const noop = () => {};
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const card: RecentCard = { session: "b-1", profile: "shop", thumb: "1.jpg", name: "example.com/pay", who: "Parrot", when: "6h ago", outcome: "done", outcomeText: "Completed", url: "https://example.com/pay", history: "#/browser?tab=history&open=b-1" };
const advice: BrowserAdvice[] = [
  { kind: "leftovers", id: "leftovers", tone: "info", name: "2 profiles look like leftovers", why: "Not used for 3 days", action: "Move to Trash", names: ["a", "b"], bytes: 0, bytesKnown: false },
  { kind: "failed", id: "failed:b-9", session: "b-9", tone: "warning", name: "Parrot's last browser stopped on an error", why: "Timed out", action: "See what happened" },
];

describe("header line", () => {
  test("Take over only when an agent waits", () => {
    expect(renderToStaticMarkup(<VerdictLine verdict={{ level: "warn", title: "Parrot needs you", line: "CAPTCHA", takeOver: "b-1" }} onTakeOver={noop} />)).toContain(">Take over<");
    expect(renderToStaticMarkup(<VerdictLine verdict={{ level: "good", title: "No browser is open", line: "" }} onTakeOver={noop} />)).not.toContain("Take over");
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
      return Response.json(path.endsWith("/trash") ? { batch: "x1", moved: ["a"], bytes: 0, skipped: [{ name: "b", reason: "in use" }] } : { restored: ["a"] });
    }) as typeof fetch;
    const moved = await trashProfiles(["a", "b"]);
    expect(moved.text).toBe("Moved 1 profile to the Trash. Left in place: b (in use).");
    expect((await moved.undo!()).text).toBe("Restored 1 profile.");
    expect(asked.map(([p, body]) => [p.split("/").at(-1), body])).toEqual([["trash", { names: ["a", "b"] }], ["restore", { batch: "x1" }]]);
  });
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

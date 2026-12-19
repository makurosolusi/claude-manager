import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserBody, SeenRow, browserMeta, seenStarterText, type BrowserListState } from "../src/web/components/workspace.dock.browser.tsx";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import type { SeenView } from "../src/server/browser.seen.hub.ts";

// test-only fixtures
const seen = (over: Partial<SeenView> = {}): SeenView => ({ id: "b-seen-1", kind: "chrome-debug-port", starter: null, firstSeen: 1000, ...over });
const body = (s: Partial<BrowserListState>) => renderToStaticMarkup(createElement(BrowserBody, { state: { list: null, error: null, reload: async () => {}, ...s } }));

describe("Browser widget", () => {
  test("joins the registry after Running, and an older saved order still loads", () => {
    expect(DOCK_CARD_TITLES.browser).toBe("Browser");
    expect(DOCK_CARD_IDS.indexOf("browser")).toBe(DOCK_CARD_IDS.indexOf("running") + 1);
    expect(orderCards(["files", "work", "team"])).toEqual(["files", "work", "team", "running", "browser", "session", "threads", "contacts"]);
  });
  test("the header counts detected browsers of 5", () => {
    expect(browserMeta([seen(), seen({ id: "b-seen-2" })])).toBe("2 of 5");
    expect(browserMeta([])).toBe("0 of 5");
  });
  test("a detected browser with no starter says Unknown, has Take over disabled and a Stop button", () => {
    const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), now: 61_000, onStopped: () => {} }));
    expect(seenStarterText(seen())).toBe("Unknown");
    expect(out).toContain("Started by Unknown");
    expect(out).toContain("Detected");
    expect(out).toMatch(/<button[^>]*disabled[^>]*aria-label="Take over detected browser \(Unknown\)"|<button[^>]*aria-label="Take over detected browser \(Unknown\)"[^>]*disabled/);
    expect(out).toContain('aria-label="Stop detected browser (Unknown)"');
    expect(out).toContain("max-sm:min-h-11");
  });
  test("a known starter shows its agent and folder", () => {
    expect(seenStarterText(seen({ starter: { agentType: "claude", cwd: "/work/site" } }))).toBe("claude · site");
  });
  test("states: loading, empty, error with Try again, and detected rows without a thumbnail", () => {
    expect(body({})).toContain("Loading…");
    expect(body({ list: { sessions: [], seen: [] } })).toContain("No browsers open. When an agent opens one, it shows here.");
    const err = body({ error: "Couldn't load browsers. Try again." });
    expect(err).toContain('role="alert"');
    expect(err).toContain("Try again</button>");
    const rows = body({ list: { sessions: [], seen: [seen(), seen({ id: "b-seen-2" })] } });
    expect(rows.match(/Detected<\/span>/g)?.length).toBe(2);
    expect(rows).not.toContain("<canvas");
  });
});

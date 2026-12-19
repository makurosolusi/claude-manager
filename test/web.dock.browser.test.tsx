import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserBody, SeenRow, browserMeta, requestStop, seenStarterText, type BrowserListState } from "../src/web/components/workspace.dock.browser.tsx";
import { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";
import { ManagersApiError, type call } from "../src/web/lib/managers.client.ts";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import type { SeenView } from "../src/server/browser.seen.hub.ts";
import { cardPlace, NO_LIVE_VIEW } from "../src/web/components/browser.seen.tile.tsx";

// test-only fixtures
const seen = (over: Partial<SeenView> = {}): SeenView => ({ id: "b-seen-1", kind: "chrome-debug-port", starter: null, firstSeen: 1000, ...over });
const body = (s: Partial<BrowserListState>) => renderToStaticMarkup(createElement(BrowserBody, { state: { list: null, error: null, seenError: null, reload: async () => {}, feed: null, connected: false, ...s } }));
class FakeSock {
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  send() {}
  close() {}
  push(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

describe("Browser widget", () => {
  test("joins the registry after Running, and an older saved order still loads", () => {
    expect(DOCK_CARD_TITLES.browser).toBe("Browser");
    expect(DOCK_CARD_IDS.indexOf("browser")).toBe(DOCK_CARD_IDS.indexOf("running") + 1);
    expect(orderCards(["files", "work", "team"])).toEqual(["files", "work", "team", "reminders", "running", "browser", "session", "notes", "jobs", "learning", "threads", "contacts"]);
  });
  test("the header counts browsers of the server's cap, and drops the 'of' part without one", () => {
    expect(browserMeta(2, 4)).toBe("2 open");
    expect(browserMeta(4, 4)).toBe("4 open (max 4)");
    expect(browserMeta(0, 8)).toBe("");
    expect(browserMeta(3)).toBe("3 open");
  });
  test("a detected browser with no starter says it started outside claude-manager, has Take over disabled and a Stop button", () => {
    const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), now: 61_000, onStopped: () => {} }));
    expect(seenStarterText(seen())).toBe("outside claude-manager");
    expect(out).toContain("Started outside claude-manager");
    expect(out).toContain("Not started here, so it is never closed automatically.");
    expect(out).not.toContain("Unknown");
    expect(out).not.toContain(">Detected<");
    const name = "detected browser \\(outside claude-manager\\)";
    expect(out).toMatch(new RegExp(`<button[^>]*disabled[^>]*aria-label="Take over ${name}"|<button[^>]*aria-label="Take over ${name}"[^>]*disabled`));
    expect(out).toContain('aria-label="Stop detected browser (outside claude-manager)"');
    expect(out).toContain("max-sm:min-h-11");
  });
  test("a detected browser with a 200-character folder keeps its text rows bounded", () => {
    const long = "d".repeat(200);
    const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen({ starter: { agentType: "claude", cwd: `/work/${long}` } }), now: 61_000, onStopped: () => {} }));
    expect(out).toMatch(/<p class="min-w-0 truncate text-muted-foreground"[^>]*>Started by claude · d+/);
    expect(out).toMatch(/<p class="min-w-0 break-words text-muted-foreground">Not started here/);
  });
  test("a known starter shows its agent and folder", () => {
    expect(seenStarterText(seen({ starter: { agentType: "claude", cwd: "/work/site" } }))).toBe("claude · site");
  });
  test("Stop: a 409 refusal shows the server's reason; success answers null; the DELETE goes to the id", async () => {
    const calls: string[] = [];
    const refuse = (async (m: string, p: string) => { calls.push(`${m} ${p}`); throw new ManagersApiError(m, p, 409, "refused: the process is not the browser we recorded"); }) as unknown as typeof call;
    const out = await requestStop("b-seen-1", "detected browser (Unknown)", refuse);
    expect(calls).toEqual(["DELETE /api/browser/sessions/b-seen-1"]);
    expect(out).toBe("Couldn't stop detected browser (Unknown). refused: the process is not the browser we recorded. Try again.");
    expect(await requestStop("b-1", "x", (async () => ({})) as unknown as typeof call)).toBeNull();
  });
  test("the feed hands detected browsers and the scan error from a bevent to the widget", async () => {
    const sock = new FakeSock();
    const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
    await Promise.resolve();
    const got: unknown[] = [];
    feed.on("seen", (p) => got.push(p));
    sock.push({ type: "bevent", sessions: [], seen: [seen()], seenError: "ps failed", cap: 4 });
    sock.push({ type: "bevent", sessions: [], seen: [] });
    sock.push({ type: "bevent", sessions: [] });
    expect(got).toEqual([{ seen: [seen()], error: "ps failed", cap: 4 }, { seen: [], error: null, cap: null }]);
    feed.close();
  });
  test("a scan error shows quietly, not as an alert", () => {
    const out = body({ list: { sessions: [], seen: [] }, seenError: "detected browsers: ps failed" });
    expect(out).toContain("Detected browsers may be out of date. detected browsers: ps failed");
    expect(out).not.toContain('role="alert"');
  });
  test("states: loading, empty, error with Try again, and detected rows without a thumbnail", () => {
    expect(body({})).toContain("Loading…");
    expect(body({ list: { sessions: [], seen: [] } })).toContain("No browsers open. When an agent opens one, it shows here.");
    const err = body({ error: "Couldn't load browsers. Try again." });
    expect(err).toContain('role="alert"');
    expect(err).toContain("Try again</button>");
    const rows = body({ list: { sessions: [], seen: [seen(), seen({ id: "b-seen-2", kind: "chrome-debug-pipe" })] } });
    expect(rows.match(/never closed automatically/g)?.length).toBe(2);
    expect(rows.match(/aria-label="Live view of the page"/g)?.length).toBe(1); // only the one with a port
  });
  test("a detected browser with a debugging port gets a read-only live picture; one without says why in a sentence", () => {
    const live = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), now: 61_000, onStopped: () => {} }));
    expect(live).toContain('aria-label="Live view of the page"');
    expect(live).not.toContain(NO_LIVE_VIEW);
    for (const kind of ["chrome-debug-pipe", "firefox-juggler", "webkit-inspector"] as const) {
      const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen({ kind }), now: 61_000, onStopped: () => {} }));
      expect(out).toContain("Live view isn&#x27;t possible for this browser (it was started without a debugging port)");
      expect(out).not.toContain("Live view of");
      expect(out).not.toContain(">Detected<");
    }
  });
  test("a page on this computer reads 'This computer (port N)', not 'local app'", () => {
    expect(cardPlace("http://127.0.0.1:5981/login")).toBe("This computer (port 5981)/login");
    expect(cardPlace("http://localhost/")).toBe("This computer");
    expect(cardPlace("https://example.com/pay")).toBe("example.com/pay");
    expect(cardPlace("")).toBe("");
  });
});

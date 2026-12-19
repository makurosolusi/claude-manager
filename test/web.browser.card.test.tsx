import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserStage } from "../src/web/components/browser.stage.tsx";
import { BrowserGrid, BrowserTile } from "../src/web/components/browser.tile.tsx";
import { elapsedText, liveDriverId, liveTitle } from "../src/web/lib/browser.card.ts";
import { ownerSession, session } from "./web.browser.view.test.ts";

// test-only values
const NOW = 10_000_000;
const managers = [{ id: "ab12cd34", callName: "parrot", agent: "manager", animal: "parrot", cwd: "/Users/someone/code/shop" }];
const noop = () => {};
const tile = (s = session(), withManagers = true) =>
  renderToStaticMarkup(<BrowserTile session={s} feed={null} staged={false} onOpen={noop} onEnd={noop} now={NOW} managers={withManagers ? managers : []} />);

describe("live card helpers", () => {
  test("elapsed time ticks as m:ss, then h:mm:ss", () => {
    expect(elapsedText(42_000)).toBe("0:42");
    expect(elapsedText(12 * 60_000 + 4_000)).toBe("12:04");
    expect(elapsedText(3_909_000)).toBe("1:05:09");
    expect(elapsedText(-5)).toBe("0:00");
  });

  test("the driver is the opener, else the agent attached to your browser, else nobody", () => {
    expect(liveDriverId(session())).toBe("ab12cd34");
    expect(liveDriverId(ownerSession({ attached: { callerId: "m-9", agent: "coder" } }))).toBe("m-9");
    expect(liveDriverId(ownerSession())).toBeNull();
  });

  test("the headline is the title, else the place, else Blank page", () => {
    expect(liveTitle({ title: "Sign in - Acme", url: "127.0.0.1:5895/login" })).toBe("Sign in - Acme");
    expect(liveTitle({ url: "127.0.0.1:5895/login" })).toBe("This computer (port 5895)/login");
    expect(liveTitle({ title: "  ", url: "" })).toBe("Blank page");
  });
});

describe("live card", () => {
  test("shows the title, the place label, the call name with its animal and project, the task, the state and the elapsed time", () => {
    const html = tile(session({ title: "Sign in - Acme", url: "127.0.0.1:5895/login", createdAt: NOW - 12 * 60_000 - 4_000, owner: { callerId: "ab12cd34", agent: "manager", task: "Check the login flow" } }));
    expect(html).toContain("Sign in - Acme");
    expect(html).toContain("This computer (port 5895)/login");
    expect(html).not.toContain("local app");
    expect(html).not.toContain(">127.0.0.1");
    expect(html).toContain('data-animal="parrot"');
    expect(html).toContain(">parrot</span>");
    expect(html).toContain("· shop");
    expect(html).toContain("“Check the login flow”");
    expect(html).toContain("12:04");
    expect(html).toContain('aria-label="Open for 12:04"');
    expect(html).toContain("Open");
  });

  test("the stage header names the driver by call name too", () => {
    const html = renderToStaticMarkup(<BrowserStage session={session()} feed={null} now={NOW} error={null} onClose={noop} managers={managers} />);
    expect(html).toContain('aria-label="parrot&#x27;s browser"');
    expect(html).toContain("Started by parrot");
    expect(html).not.toContain("Started by coder");
  });

  test("keeps the thumbnail, Take over and the end action", () => {
    const html = tile(session({ attention: "captcha" }));
    expect(html).toContain('aria-label="Open parrot&#x27;s browser"');
    expect(html).toContain("Take over");
    expect(html).toContain('aria-label="End session: parrot&#x27;s browser"');
    expect(html).toContain("Started by parrot");
    expect(html).not.toContain("coder");
  });

  test("an older session without a title or a known manager still reads: the place as headline, the persona name", () => {
    const html = tile(session({ url: "example.com/pay" }), false);
    expect(html).toContain("example.com/pay");
    expect(html).not.toContain("data-animal");
    expect(html).not.toContain("undefined");
  });

  test("your own browser says You", () => {
    expect(tile(ownerSession())).toContain(">You</span>");
  });

  test("before the first answer the grid shows skeleton cards", () => {
    const html = renderToStaticMarkup(<BrowserGrid sessions={[]} loading feed={null} stageId={null} onOpen={noop} onNew={noop} />);
    expect(html).toContain("Loading browser sessions");
    expect(html).toContain('aria-busy="true"');
  });
});

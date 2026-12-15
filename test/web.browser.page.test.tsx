import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserProfiles } from "../src/web/components/browser.profiles.tsx";
import { BrowserStage } from "../src/web/components/browser.stage.tsx";
import { BrowserGrid, BrowserTile } from "../src/web/components/browser.tile.tsx";
import { renderPage } from "../src/web/app.routes.tsx";
import { activeNav, crumbs, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { session } from "./web.browser.view.test.ts";

const noop = () => {};

describe("tile", () => {
  test("shows agent, task, host and path, profile copy badge, status and last action", () => {
    const html = renderToStaticMarkup(<BrowserTile session={session({ clone: "admin-1", attention: "captcha" })} feed={null} staged={false} onOpen={noop} />);
    expect(html).toContain("coder");
    expect(html).toContain("Check the invoice");
    expect(html).toContain("example.com/pay");
    expect(html).toContain("admin (copy)");
    expect(html).toContain("Needs you");
    expect(html).toContain("Last: click #pay");
    expect(html).toContain("Open coder&#x27;s browser");
  });
});

describe("grid", () => {
  test("with no sessions it says how an agent starts one", () => {
    const html = renderToStaticMarkup(<BrowserGrid sessions={[]} loading={false} feed={null} stageId={null} onOpen={noop} />);
    expect(html).toContain("No browsers open");
    expect(html).toContain("claude-manager browser open");
    expect(html).toContain("--profile");
  });
  test("while loading it shows no empty state; with sessions one tile each", () => {
    expect(renderToStaticMarkup(<BrowserGrid sessions={[]} loading feed={null} stageId={null} onOpen={noop} />)).not.toContain("No browsers open");
    const html = renderToStaticMarkup(<BrowserGrid sessions={[session(), session({ id: "b-2" })]} loading={false} feed={null} stageId={null} onOpen={noop} />);
    expect(html.match(/<article/g)).toHaveLength(2);
  });
});

describe("stage", () => {
  const stage = (over = {}, error = null as never) => renderToStaticMarkup(<BrowserStage session={session(over)} feed={null} now={0} error={error} onClose={noop} />);
  test("the agent holds it: Take over, no countdown, watching text", () => {
    const html = stage();
    expect(html).toContain("Take over");
    expect(html).not.toContain("Hand back");
    expect(html).toContain("Close");
    expect(html).toContain("Esc closes");
    expect(html).toContain('role="dialog"');
  });
  test("the owner holds it: Hand back and the countdown", () => {
    const html = stage({ control: "owner", handBackAt: 23_000 });
    expect(html).toContain("Hand back");
    expect(html).not.toContain("Take over");
    expect(html).toContain("Hands back to the agent in 0:23");
    expect(html).toContain("You are driving");
  });
  test("a refusal is shown", () => {
    expect(stage({}, { id: "b1", error: "paired devices cannot take over", status: 403 } as never)).toContain("paired devices cannot take over");
  });
});

describe("profiles panel", () => {
  const p = { name: "admin", note: "", createdAt: "x", lastLoginAt: null, lastUsedAt: null, heldBy: null };
  const render = (sessions = [] as ReturnType<typeof session>[]) => renderToStaticMarkup(<BrowserProfiles profiles={[p]} sessions={sessions} now={0} busy={false} onLogin={noop} onDelete={noop} />);
  test("lists the profile with Log in and Delete", () => {
    const html = render();
    expect(html).toContain("admin");
    expect(html).toContain("Never logged in");
    expect(html).toContain("Log in");
    expect(html).not.toMatch(/Delete[^<]*<\/button>[^]*disabled/);
  });
  test("delete is disabled and the reason shown while a session uses it", () => {
    const html = render([session()]);
    expect(html).toContain("In use by coder");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Delete admin"/);
  });
  test("no profiles: says how to make one", () => {
    expect(renderToStaticMarkup(<BrowserProfiles profiles={[]} sessions={[]} now={0} busy={false} onLogin={noop} onDelete={noop} />)).toContain("No profiles yet");
  });
});

describe("route", () => {
  test("#/browser is a nav item in the Work group and renders the page", () => {
    expect(NAV_GROUPS.find((g) => g.id === "work")!.items.map((i) => i.label)).toContain("Browser");
    expect(activeNav("/browser")).toBe("/browser");
    expect(crumbs("/browser")).toEqual([{ label: "Browser" }]);
    const html = renderToStaticMarkup(renderPage({ path: "/browser", params: new URLSearchParams() }, { since: "", range: "30d", dataVersion: 0 }) as never);
    expect(html).toContain("Browser");
    expect(html).not.toContain("Page not found");
  });
});

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserCanvas } from "../src/web/components/browser.canvas.lazy.tsx";
import { BrowserProfiles,searchProfiles } from "../src/web/components/browser.profiles.tsx";
import { BrowserStage } from "../src/web/components/browser.stage.tsx";
import { BrowserGrid, BrowserTile } from "../src/web/components/browser.tile.tsx";
import { ShowMore, showMoreSlice, SHOW_MORE_PANEL } from "../src/web/components/show.more.tsx";
import { renderPage } from "../src/web/app.routes.tsx";
import { BOXES, showsBanner } from "../src/web/pages/browser.page.tsx";
import { RecentCards } from "../src/web/components/browser.recent.cards.tsx";
import { activeNav, crumbs, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { LoginDialog } from "../src/web/components/browser.new.tsx";
import { ownerSession, session } from "./web.browser.view.test.ts";

const noop = () => {};
await BrowserCanvas.preload();

describe("tile", () => {
  test("shows agent, task, host and path, profile copy badge, status and last action", () => {
    const html = renderToStaticMarkup(<BrowserTile session={session({ clone: "admin-1", attention: "captcha" })} feed={null} staged={false} onOpen={noop} />);
    expect(html).toContain("Otto"); // the persona nickname of agent "coder" when no manager is listed
    expect(html).toContain("Check the invoice");
    expect(html).toContain("example.com/pay");
    expect(html).toContain("admin (copy)");
    expect(html).toContain("Needs you");
    expect(html).toContain("Last: Click #pay");
    expect(html).toContain("Open Otto&#x27;s browser");
  });
});

describe("owner tile", () => {
  test("says the owner started it, draws on a canvas, and names the attached agent", () => {
    const html = renderToStaticMarkup(<BrowserTile session={ownerSession()} feed={null} staged={false} onOpen={noop} />);
    expect(html).toContain("Started by you");
    expect(html).toContain("Open Your browser");
    expect(html).toContain("<canvas");
    expect(html).toContain("Yours");
    expect(html).not.toContain("No task given");
    expect(renderToStaticMarkup(<BrowserTile session={ownerSession({ attached: { callerId: null, agent: "tester" } })} feed={null} staged={false} onOpen={noop} />)).toContain("Theo attached");
  });
  test("an attached agent asks for the owner: Needs you with Hand over, not Take over", () => {
    const html = renderToStaticMarkup(<BrowserTile session={ownerSession({ attached: { callerId: null, agent: "coder" }, attention: "confirm the order" })} feed={null} staged={false} onOpen={noop} />);
    expect(html).toContain("Needs you: confirm the order");
    expect(html).toContain("Hand over");
    expect(html).not.toContain("Take over");
  });
  test("an agent's tile says which agent started it", () => {
    expect(renderToStaticMarkup(<BrowserTile session={session()} feed={null} staged={false} onOpen={noop} />)).toContain("Started by Otto");
  });
});

describe("grid", () => {
  test("with no sessions: a New browser button and no command line", () => {
    const html = renderToStaticMarkup(<BrowserGrid sessions={[]} loading={false} feed={null} stageId={null} onOpen={noop} onNew={noop} />);
    expect(html).toContain("No browsers open");
    expect(html).toContain("New browser");
    expect(html).not.toContain("claude-manager");
    expect(html).not.toContain("`");
  });
  test("while loading it shows no empty state; with sessions one tile each", () => {
    expect(renderToStaticMarkup(<BrowserGrid sessions={[]} loading feed={null} stageId={null} onOpen={noop} onNew={noop} />)).not.toContain("No browsers open");
    const html = renderToStaticMarkup(<BrowserGrid sessions={[session(), session({ id: "b-2" })]} loading={false} feed={null} stageId={null} onOpen={noop} onNew={noop} />);
    expect(html.match(/<article/g)).toHaveLength(2);
  });
  test("browsers started outside claude-manager get a watch-only tile", () => {
    const outside = { id: "b-seen-3", kind: "chrome-debug-port" as const, starter: null, firstSeen: 0 };
    const pipe = { ...outside, id: "b-seen-4", kind: "firefox-juggler" as const, starter: { agentType: "claude", cwd: "/work/site" } };
    const html = renderToStaticMarkup(<BrowserGrid sessions={[session()]} seen={[outside, pipe]} loading={false} feed={null} stageId={null} onOpen={noop} onNew={noop} now={61_000} />);
    expect(html).not.toContain("No browsers open");
    expect(html.match(/<article/g)).toHaveLength(3);
    expect(html).toContain("Started outside claude-manager");
    expect(html).toContain("Started by claude · site");
    expect(html.match(/>Watch only</g)).toHaveLength(2);
    expect(html.match(/Close it where it was opened\./g)).toHaveLength(2);
    expect(html.match(/role="tooltip"[^>]*>Not started here/g)).toHaveLength(2);
    expect(html).toContain("This browser runs without a way to watch it");
    expect(html).toContain("line-clamp-3 min-w-0 break-words text-sm"); // a long starter line cannot overflow the tile
  });
});

describe("log in form", () => {
  test("log in to a profile: fixed profile, Open, a refusal shown", () => {
    const html = renderToStaticMarkup(<LoginDialog profile="admin" busy={false} error="profile admin is in use" onStart={noop} onCancel={noop} />);
    expect(html).toContain("Log in to admin");
    expect(html).toContain("press Done");
    expect(html).not.toContain("<select");
    expect(html).toContain("profile admin is in use");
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
  test("an owner session nobody uses: Close browser only, a canvas and a fullscreen button", () => {
    const html = renderToStaticMarkup(<BrowserStage session={ownerSession()} feed={null} now={0} error={null} onClose={noop} />);
    expect(html).toContain("Close browser");
    expect(html).not.toContain("Hand back");
    expect(html).not.toContain("Take over");
    expect(html).toContain("<canvas");
    expect(html).toContain("Full screen");
    expect(html).toContain("Keyboard input for the page"); // input only for the control holder
    expect(stage()).not.toContain("Keyboard input for the page");
  });
  test("the owner holds control but input was refused (a phone without input rights): watching hint, Esc closes, no input", () => {
    const html = stage({ control: "owner" }, { id: "b-ab12cd34-1", error: "no input rights", status: 403 } as never);
    expect(html).toContain("Esc closes this view");
    expect(html).not.toContain("Keyboard input for the page");
  });
  test("the owner's browser with an attached agent: Hand over, like the tile", () => {
    const html = renderToStaticMarkup(<BrowserStage session={ownerSession({ attached: { callerId: null, agent: "coder" } })} feed={null} now={0} error={null} onClose={noop} />);
    expect(html).toContain(">Hand over<");
    expect(html).not.toContain(">Hand back<");
    expect(html).toContain("Hand over or Close to leave");
    const asked = renderToStaticMarkup(<BrowserStage session={ownerSession({ attached: { callerId: null, agent: "coder" }, attention: "confirm" })} feed={null} now={0} error={null} onClose={noop} />);
    expect(asked).toContain("Needs you: confirm. Hand over when you are done");
    expect(asked).not.toContain("Hand back");
  });
  test("a login session: Done", () => {
    const html = renderToStaticMarkup(<BrowserStage session={ownerSession({ login: true })} feed={null} now={0} error={null} onClose={noop} />);
    expect(html).toContain(">Done<");
    expect(html).not.toContain("Close browser");
  });
});

describe("profiles panel", () => {
  const p = { name: "admin", note: "", createdAt: "x", lastLoginAt: null, lastUsedAt: null, heldBy: null, bytes: null, sessions: 0, lastBy: null, own: false, ownerUsed: false };
  const panel = (profiles = [p], over: { sessions?: ReturnType<typeof session>[]; readOnly?: boolean } = {}) => renderToStaticMarkup(
    <BrowserProfiles profiles={profiles} sessions={over.sessions ?? []} managers={[]} now={0} busy={false} readOnly={over.readOnly ?? false} onOpen={noop} onLogin={noop} onTrash={noop} onNote={noop} />);
  test("a row has Open and a menu with Log in, permissions, note, history and Trash", () => {
    const html = panel();
    for (const text of ["admin", ">Open<", "Log in", "Site permissions", "Edit note", "Move to Trash", "#/browser?tab=history&amp;profile=admin"]) expect(html).toContain(text);
    expect(html).not.toContain("Never logged in");
    expect(html).not.toContain("Search profiles");
  });
  test("Trash is disabled with the reason while a session uses it; the video panel's own has none", () => {
    const html = panel([p], { sessions: [session()] });
    expect(html).toContain("In use by Otto. End that session on the Live tab first.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Move to Trash</);
    expect(panel([{ ...p, own: true }])).not.toContain("Move to Trash");
  });
  test("read-only: no open, log in or Trash", () => {
    const html = panel([p], { readOnly: true });
    expect(html).not.toContain(">Open<");
    expect(html).not.toContain("Move to Trash");
    expect(html).toContain("Show its history");
  });
  test("one profile takes the full width; two or more get two columns in a wide box", () => {
    expect(panel([p])).not.toContain("@5xl:grid-cols-2");
    expect(panel([p, { ...p, name: "shop" }])).toContain("@5xl:grid-cols-2");
  });
  test("search from nine profiles up, by name and note", () => {
    const nine = Array.from({ length: 9 }, (_, i) => ({ ...p, name: `p${i}`, note: i === 3 ? "Shop admin" : "" }));
    expect(panel(nine)).toContain("Search profiles");
    expect(searchProfiles(nine, "shop").map((x) => x.name)).toEqual(["p3"]);
    expect(searchProfiles(nine, "nothing")).toEqual([]);
  });
  test("no profiles: says how to make one, with no command line", () => {
    const html = panel([]);
    expect(html).toContain("No profiles yet");
    expect(html).not.toContain("claude-manager");
    expect(html).not.toContain("`");
  });
});

describe("recent pages and profiles", () => {
  test("a box alone takes the whole row; two share it", () => {
    const beside = (cards: []) => renderToStaticMarkup(
      <div className={BOXES}><RecentCards cards={cards} readOnly={false} busy={false} onOpen={noop} onRetry={noop} /><section>profiles</section></div>);
    // No history: the recent box renders nothing, so Profiles is the only child and spans both columns.
    expect(beside([])).toBe(`<div class="${BOXES.replaceAll("&", "&amp;").replaceAll(">", "&gt;")}"><section>profiles</section></div>`);
    expect(BOXES).toContain("@5xl:grid-cols-2 [&>:only-child]:col-span-full");
  });
});

describe("page banner", () => {
  test("a detected browser's failure never becomes the banner; other refusals still do", () => {
    const fail = (id: string) => ({ id, error: "live view isn't possible", status: 409 });
    expect(showsBanner(fail("b-seen-249"), false, null)).toBe(false);
    expect(showsBanner(fail("b-ab12cd34-1"), false, null)).toBe(true);
    expect(showsBanner(fail("b-ab12cd34-1"), true, null)).toBe(false);
    expect(showsBanner(fail("b-ab12cd34-1"), false, "b-ab12cd34-1")).toBe(false);
    expect(showsBanner(null, false, null)).toBe(false);
  });
});

describe("route", () => {
  test("#/browser is a nav item in the Work group and renders the page", async () => {
    expect(NAV_GROUPS.find((g) => g.id === "work")!.items.map((i) => i.label)).toContain("Browser");
    expect(activeNav("/browser")).toBe("/browser");
    expect(crumbs("/browser")).toEqual([{ label: "Browser" }]);
    const page = () => renderPage({ path: "/browser", params: new URLSearchParams() }, { since: "", range: "30d", dataVersion: 0 });
    await (page() as unknown as { type: { preload(): Promise<void> } }).type.preload();
    const html = renderToStaticMarkup(page() as never);
    expect(html).toContain("Browser");
    expect(html).not.toContain("Page not found");
    // Before the first answer both lists are grey placeholders, not bare text or a false "No profiles yet".
    expect(html).toContain("Loading browser sessions");
    expect(html).toContain("Loading profiles");
    expect(html).not.toContain("No profiles yet");
  });

  test("a list past 20 shows 20 and Show more with the rest counted", () => {
    const all = Array.from({ length: 25 }, (_, i) => i);
    const { visible, left } = showMoreSlice(all, SHOW_MORE_PANEL);
    expect(visible).toHaveLength(20);
    expect(renderToStaticMarkup(<ShowMore left={left} onMore={noop} />)).toContain("Show more (5 left)");
  });
});

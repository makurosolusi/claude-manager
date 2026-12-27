// #377: the phone. What waits comes first (H1), the box folds (H3), latest chats (H4), buttons within reach (H5), swiping (H8), the home screen (H9).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { NeedItem } from "../src/needs/needs.types.ts";
import { handleApi } from "../src/server/dashboard.api.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { NeedsActions } from "../src/web/components/needs.act.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import { ACT_PX, EDGE_PX, offsetOf, swipeOf } from "../src/web/components/needs.swipe.tsx";
import { ComposerFold, staysOpen } from "../src/web/components/workspace.composer.fold.tsx";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { PhoneButtons, PhoneFirst } from "../src/web/components/workspace.phone.tsx";
import { LATEST_MAX, LatestChats, latestChats } from "../src/web/components/workspace.rail.latest.tsx";
import { workspaceHref, WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { showBadge } from "../src/web/lib/app.badge.ts";
import { needRow } from "../src/web/lib/overview.suggest.ts";
import { LATE_MS,showsFirst, startsApp } from "../src/web/lib/phone.first.ts";

const noop = () => {};

describe("H1: what waits comes first on a phone", () => {
  test("only the app's own address starts it; a link into it opens what it names", () => {
    expect(["", "#/", "#/workspace", "#/workspace?range=7d"].map(startsApp)).toEqual([true, true, true, true]);
    expect(["#/workspace?chat=m1", "#/workspace?root=r1&chat=m1", "#/workspace?root=r1", "#/workspace?tasks=1", "#/tasks"].map(startsApp)).toEqual([false, false, false, false, false]);
  });
  test("not with nothing waiting, while he types, on a failed read, or when the answer comes late", () => {
    const facts = { count: 2, error: false, tookMs: 300, typing: false };
    expect(showsFirst(facts)).toBe(true);
    for (const over of [{ count: 0 }, { typing: true }, { error: true }, { tookMs: LATE_MS + 1 }]) expect(showsFirst({ ...facts, ...over })).toBe(false);
  });
  test("a question with options says its words once, whole", () => {
    const words = `Which colour? ${"Think of the old logo. ".repeat(12)}`.trim();
    const item = { key: "approval:q", keys: ["approval:q"], kind: "approval", at: Date.now(), managerId: "m1", taskId: null, title: "Which colour?…", tone: "warning", canSnooze: false } as unknown as NeedItem;
    const approval = { id: "q", managerId: "m1", kind: "question", tool: "AskUserQuestion", status: "pending", input: { questions: [{ question: words, header: "Colour", options: [{ label: "Blue", description: "" }], multiSelect: false }] } } as never;
    const row = needRow(item, { chats: [], approvals: [approval], requests: [], taskHref: () => "#" });
    const actions: NeedsActions = { busy: new Set(), act: noop, answerAll: noop, later: noop, back: noop, undoClosed: noop, said: [] };
    const seen = renderToStaticMarkup(<NeedRowView row={row} now={Date.now()} readOnly={false} actions={actions} requests={[]} />).replace(/<legend class="sr-only">.*?<\/legend>/g, "").replace(/<[^>]*>/g, " ");
    expect(seen.split(words)).toHaveLength(2);
    expect(seen).toContain("Blue");
  });
  test("its heading has the picture of Needs you; one button leads back to the chat, by its name", () => {
    const html = renderToStaticMarkup(<PhoneFirst chat="m1" title="Login page" onClose={noop} />);
    expect(html).toMatch(/<h2 id="phone-first"[^>]*><svg[^>]*lucide-circle-question-mark(?:(?!<\/svg>).)*<\/svg>Needs you/);
    expect(html).toContain("Back to Login page");
  });
});

describe("H3: the message box folds while an answer is wanted", () => {
  const draw = (folded: boolean, text = "") => renderToStaticMarkup(<ComposerFold fold={{ box: { current: null }, folded, text, write: noop, read: noop }}><textarea defaultValue="half a sentence" /></ComposerFold>);
  test("one line with what he wrote; the box stays on the page", () => {
    const html = draw(true, "half a sentence");
    expect(html).toContain('aria-label="Go on writing: half a sentence"');
    expect(html).toMatch(/<div inert=""[^>]*><textarea>half a sentence/);
    expect(draw(false)).not.toMatch(/inert|<button/);
  });
  test("a box he is writing in stays open; one he only left the cursor in does not", () => {
    expect([staysOpen(true, "half"), staysOpen(true, ""), staysOpen(false, "half")]).toEqual([true, false, false]);
  });
});

describe("H4: the drawer opens with the latest chats", () => {
  const roots = [{ id: "/p/shop", name: "shop", path_display: "/p/shop" }, { id: "/p/blog", name: "blog", path_display: "/p/blog" }];
  const row = (id: string, cwd: string, hour: number, over: object = {}) => ({ id, cwd, agent: "manager", status: "suspended", name: `Chat ${id}`, createdAt: "2026-12-01T00:00:00Z", lastEventAt: `2026-12-20T${String(hour).padStart(2, "0")}:00:00Z`, ...over }) as unknown as ManagerRow;
  const all = [...[1, 2, 3, 4, 5, 6].map((h) => row(`s${h}`, "/p/shop", h)), row("b9", "/p/blog/src", 9), row("open", "/p/blog", 10), row("lost", "/elsewhere", 11), row("central", "/p/blog", 12, { central: true })];
  test("five of all projects, newest first, without the open one, Central and folders not listed", () => {
    const got = latestChats(all, roots, "open");
    expect(got.map((c) => c.m.id)).toEqual(["b9", "s6", "s5", "s4", "s3"]);
    expect([got.length, got[0]!.root.name]).toEqual([LATEST_MAX, "blog"]);
  });
  test("each row opens its chat in its own project and names it; none, no list", () => {
    const draw = (chats: ReturnType<typeof latestChats>) => renderToStaticMarkup(<LatestChats chats={chats} titleOf={(m) => m.name!} hrefOf={workspaceHref} onNavigate={noop} />);
    const html = draw(latestChats(all, roots, "open"));
    expect(html).toContain('href="#/workspace?root=%2Fp%2Fblog&amp;chat=b9"');
    expect(html).toMatch(/Chat b9<\/span>.*?blog/);
    expect(draw([])).toBe("");
  });
  test("at the desk every chat stays in the column once", () => {
    expect(renderToStaticMarkup(<WorkspaceRail roots={roots} root={roots[0]} chatId="open" onNavigate={noop} recents={{ live: [], all, past: [], loaded: true, more: false, loadMore: noop }} />)).not.toContain("Latest chats");
  });
});

describe("H5: the main buttons are at the bottom of a phone", () => {
  test("the header is the last thing in the column there, so it costs the chat no height", () => {
    const html = renderToStaticMarkup(<WorkspaceFrame rail={() => null} title="Login page" newChatHref="#/workspace" open={false} setOpen={noop}>chat</WorkspaceFrame>);
    expect(html).toMatch(/<header class="[^"]*max-sm:order-last/);
  });
  test("New chat always, Needs you only when something waits or its list is open", () => {
    const draw = (shown: boolean) => renderToStaticMarkup(<PhoneButtons needs={{ shown, toggle: noop }} newChatHref="#/workspace?root=r1" onNew={noop} />);
    expect(draw(false)).toContain('href="#/workspace?root=r1"');
    expect(draw(false)).not.toContain("Needs you");
    expect(draw(true)).toMatch(/aria-pressed="true"[^>]*aria-label="Needs you: nothing"[^>]*><svg[^>]*lucide-circle-question-mark/);
  });
});

describe("H8: swiping a row that waits", () => {
  const acts = { later: noop, done: noop };
  test("left is Later, right is Done, and only what the row can do", () => {
    expect([swipeOf(200, -40, 5, 390, acts), swipeOf(200, 40, 5, 390, acts), swipeOf(200, 40, 5, 390, { later: noop })]).toEqual(["later", "done", null]);
  });
  test("never from the sides, where the browser's back begins, nor when the finger scrolls", () => {
    expect([swipeOf(EDGE_PX - 1, 90, 0, 390, acts), swipeOf(390 - EDGE_PX + 1, -90, 0, 390, acts), swipeOf(200, -40, 30, 390, acts), swipeOf(200, -6, 0, 390, acts)]).toEqual([null, null, null, null]);
  });
  test("back over its place it does nothing", () => {
    expect([offsetOf("later", ACT_PX), offsetOf("later", -ACT_PX), offsetOf("done", -9)]).toEqual([0, -ACT_PX, 0]);
  });
  test("the row takes the swipe and keeps its buttons; a read-only one takes none", () => {
    const item = { key: "finished:1:2", keys: ["finished:1:2"], kind: "finished", at: Date.now(), managerId: "m1", taskId: 1, title: "Login page", tone: "neutral", canSnooze: true } as unknown as NeedItem;
    const actions: NeedsActions = { busy: new Set(), act: noop, answerAll: noop, later: noop, back: noop, undoClosed: noop, said: [] };
    const draw = (readOnly: boolean) => renderToStaticMarkup(<NeedRowView row={{ item, buttons: [{ label: "Close", act: { kind: "close", ids: [1] } }] }} now={Date.now()} readOnly={readOnly} actions={actions} requests={[]} />);
    const out = draw(false);
    expect(out).toContain('data-swipe=""');
    // The main button stays in sight; what swiping left does is also reachable by click, under "⋯".
    expect(out).toMatch(/<button[^>]*data-size="xs"[^>]*>Close<\/button>/);
    expect(out).toMatch(/aria-label="More actions: [^"]*Login page[^"]*"[\s\S]*role="menu"[\s\S]*>Later<\/p>[\s\S]*<button[^>]*role="menuitem"[^>]*>Tomorrow<\/button>/);
    expect(draw(true)).not.toContain("data-swipe");
  });
});

describe("H9: on the home screen", () => {
  const db = new Database(":memory:");
  const get = (path: string) => handleApi(new Request(`http://127.0.0.1:5757${path}`), db);
  test("the manifest opens the app by itself, at its own address, with an icon that is there", async () => {
    const res = get("/manifest.webmanifest");
    expect(res?.headers.get("content-type")).toBe("application/manifest+json");
    const m = await res!.json() as { start_url: string; display: string; theme_color: string; icons: { src: string; sizes: string; type: string; purpose: string }[] };
    expect([m.start_url, m.display, m.theme_color]).toEqual(["/", "standalone", "#f7f7f7"]);
    expect(m.icons.filter((i) => i.purpose === "any").map((i) => `${i.type} ${i.sizes}`)).toEqual(["image/png 192x192", "image/png 512x512", "image/svg+xml any"]);
    for (const i of m.icons) {
      const res = get(i.src);
      expect(res?.headers.get("content-type")).toBe(i.type);
      if (i.type !== "image/png") continue;
      const png = new DataView(await res!.arrayBuffer());
      expect([png.getUint32(0), `${png.getUint32(16)}x${png.getUint32(20)}`]).toEqual([0x89504e47, i.sizes]); // a PNG, as large as it says
    }
    const svg = await get("/app-icon.svg")!.text();
    expect([svg.match(/<svg/g)!.length, svg.match(/<\/svg>/g)!.length]).toEqual([2, 2]);
  });
  test("the page names the manifest with the pairing cookie, and starts no worker that could keep old pages", async () => {
    const html = await Bun.file(new URL("../src/web/index.html", import.meta.url)).text();
    expect(html).toContain('"/manifest.webmanifest"');
    expect(html).toContain("use-credentials");
    expect(html).toContain("theme-color");
    expect(html).not.toContain("serviceWorker");
  });
  test("the number that waits is on the icon, gone at zero, and no harm where the browser has none", async () => {
    const said: (number | "clear")[] = [];
    const nav = { setAppBadge: async (n: number) => void said.push(n), clearAppBadge: async () => void said.push("clear") };
    await showBadge(3, nav);
    await showBadge(0, nav);
    await showBadge(3, {});
    expect(said).toEqual([3, "clear"]);
  });
});

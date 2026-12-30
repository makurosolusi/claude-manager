// T-2000: the left list gives its height to the projects; chat history takes no room while closed, and nothing he could do is lost.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatHistory } from "../src/web/components/shell.status.bar.tsx";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { installTinyDom, markupOf, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

const noop = () => {};
// test-only fixtures
const project = { id: "/p/portal-tools", name: "portal-tools", path_display: "~/portal-tools", manager: false, openedAt: "2026-12-17T00:00:00Z", kind: "repo" } as never;
const auth = (state: string) => ({ view: { state, login: { state: "idle" } }, err: null }) as never;
const rail = (state = "connection") => <WorkspaceRail roots={[project]} root={project} chatId={undefined} recents={{ live: [], past: [], loaded: true, more: false, loadMore: noop }} onNavigate={noop} onFolder={noop} onSignIn={noop} auth={auth(state)} />;
const count = (html: string, part: string) => html.split(part).length - 1;

const g = globalThis as unknown as { localStorage?: unknown; fetch: typeof fetch };
const real = { localStorage: g.localStorage, fetch: g.fetch };
let restore = noop, unstub = noop;

beforeAll(() => {
  restore = installTinyDom();
  unstub = stubDialog();
  g.localStorage = { getItem: (k: string) => (k === "cm-workspace-chats-open" ? "closed" : null), setItem: noop, removeItem: noop };
  g.fetch = (async (url: string) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/session") return Response.json({ token: "test-only", readOnly: false });
    if (path.endsWith("/cleanup")) return Response.json({ stale: { 7: 2, 30: 0 }, sample: {}, archived: 0 });
    if (path.endsWith("/archive-stale")) return Response.json({ archived: 2, ids: ["a", "b"] });
    return Response.json({ error: "not in this test" }, { status: 404 });
  }) as typeof fetch;
});
afterAll(async () => {
  resetStore(); resetSession();
  await new Promise((r) => setTimeout(r, 100)); // React's last scheduled work still reads `window`
  unstub(); restore(); g.localStorage = real.localStorage; g.fetch = real.fetch;
});

const tick = () => new Promise((r) => setTimeout(r, 40));
async function mount(): Promise<{ box: HTMLElement; root: Root }> {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(rail()));
  await tick();
  return { box, root };
}
const click = async (box: HTMLElement, text: string) => { flushSync(() => press(box, text)); await tick(); };
/** Presses the button whose words hold `part`: a choice of the dialog is its name, count and sample together. */
const clickHolding = async (box: HTMLElement, part: string) => {
  const find = (n: any): any => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onClick?: () => void } | undefined;
    if (props?.onClick && n.textContent.includes(part)) return props.onClick;
    for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
  };
  flushSync(() => find(box)());
  await tick();
};

test("closed, the panel has no header or search, and New chat is there once, on the Projects line", async () => {
  const { box, root } = await mount();
  const html = markupOf(box);
  expect(html).not.toContain("Search chats");
  expect(html).not.toContain("Close chat history");
  expect(count(html, "data-new-chat")).toBe(1);
  expect(html).toContain('href="#/workspace?root=%2Fp%2Fportal-tools"');
  expect(html).not.toContain("Tasks");
  root.unmount();
});

test("\"Archived chats\" opens the closed panel on the archive, and \"Back to chats\" returns to the chats", async () => {
  const { box, root } = await mount();
  await click(box, "Archived chats");
  expect(markupOf(box)).toContain("Close chat history");
  expect(markupOf(box)).toContain("Back to chats");
  await click(box, "Back to chats");
  expect(markupOf(box)).not.toContain("Back to chats");
  expect(markupOf(box)).toContain("Search chats");
  root.unmount();
});

test("\"Archive older chats…\" with the panel closed shows the dialog, then the result and its Undo, without opening it", async () => {
  const { box, root } = await mount();
  await click(box, "Archive older chats…");
  expect(markupOf(box)).toContain("Archive older chats of portal-tools");
  await clickHolding(box, "Not used for 7 days");
  await tick();
  const html = markupOf(box);
  expect(markupOf(document.body)).toContain(">Undo</>"); // the toast floats, outside the list
  expect(html).not.toContain("px-2 pb-2"); // and leaves no empty padded box behind
  expect(html).not.toContain("Search chats");
  root.unmount();
});

// The list is folded to its strip: on its own on a mid-size window, or because he folded it on a wide one.
for (const [when, narrow, collapsed] of [["a mid-size window", true, false], ["folded by him", false, true]] as const) {
  test(`${when}: the status bar's "Chat history" unfolds the list with the history open, then closes it`, async () => {
    const env = globalThis as unknown as { matchMedia: unknown };
    const was = { matchMedia: env.matchMedia, localStorage: g.localStorage };
    env.matchMedia = (q: string) => ({ matches: q.startsWith("(min-width") || narrow, addEventListener: noop, removeEventListener: noop });
    const saved: Record<string, string> = { "cm-workspace-chats-open": "open", "cm-workspace-sidebar": JSON.stringify({ collapsed }) };
    g.localStorage = { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => { saved[k] = v; }, removeItem: noop };
    const box = tinyBox();
    const root = createRoot(box);
    try {
      flushSync(() => root.render(<>{rail()}<ChatHistory /></>));
      await tick();
      const expanded = () => markupOf(box).match(/<button[^>]*data-chats-toggle[^>]*>/i)![0].match(/aria-expanded="(\w+)"/)![1];
      expect(markupOf(box)).toContain("data-rail-collapsed");
      expect(expanded()).toBe("false");
      await click(box, "Chat history");
      expect(markupOf(box)).not.toContain("data-rail-collapsed");
      expect(markupOf(box)).toContain("Search chats");
      expect(expanded()).toBe("true");
      await click(box, "Chat history");
      expect(markupOf(box)).not.toContain("data-rail-collapsed");
      expect(markupOf(box)).not.toContain("Search chats");
      expect(expanded()).toBe("false");
    } finally {
      root.unmount();
      env.matchMedia = was.matchMedia;
      g.localStorage = was.localStorage;
    }
  });
}

test("narrow: one slim line with Menu and Chat history; the sign-in only while it is needed", () => {
  g.localStorage = { getItem: () => "open", setItem: noop }; // the chats panel starts closed
  const signedIn = renderToStaticMarkup(rail("signed-in"));
  expect(signedIn).toContain(">Menu</button>");
  expect(signedIn).toMatch(/data-chats-toggle="" aria-expanded="true"[^>]*>.*?Chat history<\/button>/);
  expect(signedIn).not.toContain("Claude connected");
  expect(signedIn).not.toContain("Signed in");
  expect(renderToStaticMarkup(rail("signed-out"))).toContain("Sign in");
});

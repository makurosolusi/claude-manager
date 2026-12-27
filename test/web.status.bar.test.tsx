import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import { statusBarPx } from "../src/web/components/companion.layer.tsx";
import { StatusBar } from "../src/web/components/shell.status.bar.tsx";
import { SystemCard } from "../src/web/components/shell.system.tsx";
import { chipText } from "../src/web/components/update.card.tsx";
import { WhatsnewLink } from "../src/web/components/whatsnew.entry.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { centralWaiting } from "../src/web/lib/central.ts";
import { TONE_CLASSES } from "../src/web/lib/color.tokens.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { crumbs } from "../src/web/lib/shell.routes.ts";
import { closeManagersSocket, getInbox } from "../src/web/lib/use.managers.ts";
import { CHATS_PANEL_ID } from "../src/web/lib/workspace.chats.panel.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const bar = (path: string) => renderToStaticMarkup(createElement(StatusBar, { path, meta: undefined }));
const realMatchMedia = globalThis.matchMedia;
afterEach(() => { globalThis.matchMedia = realMatchMedia; });
const realLocation = globalThis.location;
beforeAll(() => { globalThis.location = { hostname: "127.0.0.1", port: "5812" } as Location; });
afterAll(() => { globalThis.location = realLocation; });

describe("status bar", () => {
  test("a named landmark with the connection, What's new and the system status", () => {
    const html = bar("/settings");
    expect(html).toContain('aria-label="Status bar"');
    expect(html).toContain("#/whatsnew");
    expect(html).toContain('role="status"'); // the connection is still being read
    expect(html).not.toContain("data-chats-toggle");
  });
  test("the system status popover says the address once", () => {
    expect(bar("/settings").split("Local only · 127.0.0.1:5812").length).toBe(2);
  });
  test("the chat history toggle only on the Workspace, closed until asked", () => {
    const html = bar("/workspace");
    expect(html).toContain(`aria-controls="${CHATS_PANEL_ID}"`);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("data-chats-toggle");
  });
  test("text in what opens from the bar wraps: the bar itself sets no nowrap for its popovers to inherit", () => {
    const classes = bar("/workspace").match(/<section[^>]*class="([^"]*)"/)![1]!;
    expect(classes).toContain("fixed");
    expect(classes).not.toContain("whitespace-nowrap");
  });
  test("takes room only in a wide window", () => {
    const media = (matches: boolean) => (() => ({ matches })) as unknown as typeof matchMedia;
    globalThis.matchMedia = media(true);
    expect(statusBarPx()).toBe(28);
    globalThis.matchMedia = media(false);
    expect(statusBarPx()).toBe(0);
  });
});

describe("the system status in the bar", () => {
  beforeEach(() => void Object.assign(getInbox(), { approvals: [], requests: [], error: null, loaded: true }));
  afterEach(() => { setCurrentLang("en"); Object.assign(getInbox(), { error: null, loaded: false }); closeManagersSocket(); });
  const meta = (ageMs: number, o: Partial<SyncMeta> = {}): SyncMeta => ({ synced_at: new Date(Date.now() - ageMs).toISOString(), changed_at: null, error: null, warnings: [], interval_ms: 5_000, ...o });
  const card = (m: SyncMeta | undefined, place: { bar?: boolean; rail?: boolean } = { bar: true }) => renderToStaticMarkup(createElement(SystemCard, { meta: m, ...place }));
  /** What the button shows, its accessible name and its tooltip. */
  const says = (html: string) => ({
    text: html.match(/<span class="truncate tabular-nums">([^<]*)</)?.[1], name: html.match(/aria-label="(S[iy]stem: [^"]*)"/)?.[1],
    tip: html.match(/role="tooltip"[^>]*>([^<]*)</)?.[1],
  });
  const late = { busy: { step: "engine" as const, since: new Date(Date.now() - 8_000).toISOString() } };

  test("only the status word while the sync is fine or catching up, in both languages", () => {
    for (const m of [meta(13_000), meta(20_000, late)]) expect(says(card(m))).toEqual({ text: "Running", name: "System: Running. Show details", tip: "Running" });
    setCurrentLang("id");
    expect(says(card(meta(13_000)))).toEqual({ text: "Berjalan", name: "Sistem: Berjalan. Lihat rincian", tip: "Berjalan" });
  });
  test("a stalled, failed or connecting sync is named", () => {
    expect(says(card(meta(121_000)))).toEqual({ text: "Degraded · Sync stalled · 2m", name: "System: Degraded. Sync stalled · 2m. Show details", tip: "Degraded · Sync stalled · 2m" });
    expect(says(card(meta(2_000, { error: "disk full" }))).text).toBe("Degraded · Sync failed");
    expect(says(card(undefined)).text).toBe("Starting · Connecting…");
  });
  test("a stopped engine shows its word alone, in its own colour", () => {
    Object.assign(getInbox(), { error: new ManagersApiError("GET", "/api/managers/approvals", 503, "stopped", true) });
    const html = card(meta(2_000));
    expect(says(html).text).toBe("Stopped");
    expect(html).toContain(`size-3.5 flex-none ${TONE_CLASSES.warning.text}`);
  });
  test("the drawer's card and the icon rail keep the sync summary", () => {
    for (const place of [{}, { rail: true }]) {
      const html = card(meta(13_000), place);
      expect(html).toMatch(/aria-label="System: Running\. Synced 1[34]s ago\. Show details"/);
      expect(html).toMatch(/role="tooltip"[^>]*>Running · Synced 1[34]s ago</);
    }
  });
  test("a waiting update keeps its dot and its words in the tooltip and the name", async () => {
    const restore = installTinyDom(), realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      const path = String(url).split("?")[0]!;
      if (path === "/api/session") return Response.json({ token: "test-only", readOnly: false });
      if (path.endsWith("/host/restart")) return Response.json({ state: "idle", at: null, hostRestarting: false, openShells: 1, supervised: true, update: { hostLine: null } });
      return Response.json({ items: [], requests: [] });
    }) as typeof fetch;
    const box = tinyBox(), root = createRoot(box);
    // The card's update hold ticks for as long as a page lives (`startHolding`). Here the page ends with this test: left
    // running, it would throw without a `document` inside a later file's test.
    const realInterval = globalThis.setInterval, intervals: ReturnType<typeof setInterval>[] = [];
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => { const id = realInterval(...args); intervals.push(id); return id; }) as typeof setInterval;
    try {
      flushSync(() => root.render(createElement(SystemCard, { meta: meta(2_000), bar: true })));
      await new Promise((r) => setTimeout(r, 60));
      const html = markupOf(box);
      expect(html).toContain('aria-label="System: Running. Show details. Updates by itself when your terminals are done"');
      expect(html).toMatch(/role="tooltip"[^>]*>Running\. Updates by itself when your terminals are done</);
      expect(html).toContain("size-2 flex-none rounded-full bg-tone-info");
    } finally {
      root.unmount();
      await new Promise((r) => setTimeout(r, 100)); // React's last scheduled work still reads `window`
      intervals.forEach(clearInterval); globalThis.setInterval = realInterval;
      restore(); globalThis.fetch = realFetch; resetSession();
    }
  });
});

test("What's new keeps its English name in Indonesian, in the bar and as the page's name", () => {
  const names = () => [renderToStaticMarkup(createElement(WhatsnewLink, { unread: 0, bar: true })).match(/<span class="truncate">([^<]*)</)![1]!.replace("&#x27;", "'"), crumbs("/whatsnew")[0]!.label];
  expect(names()).toEqual(["What's new", "What's new"]);
  try {
    setCurrentLang("id");
    expect(names()).toEqual(["What's new", "What's new"]);
  } finally {
    setCurrentLang("en");
  }
});

describe("Central's badge", () => {
  test("counts Central's own items, not other managers'", () => {
    const managers = [{ id: "c", central: true }, { id: "m" }] as unknown as Parameters<typeof centralWaiting>[0];
    const items = [{ managerId: "c" }, { managerId: "c" }, { managerId: "m" }, {}];
    expect(centralWaiting(managers, items)).toBe(2);
    expect(centralWaiting(managers, [])).toBe(0);
    expect(centralWaiting([], items)).toBe(0);
  });
});

describe("update in the bar", () => {
  const store = { run: null, watching: false, error: null } as unknown as Parameters<typeof chipText>[1];
  type View = NonNullable<Parameters<typeof chipText>[0]>;
  test("nothing without a newer release", () => {
    expect(chipText(undefined, store)).toBeNull();
    expect(chipText({ newer: false, latest: "1.0.0" } as View, store)).toBeNull();
    expect(chipText({ newer: true, latest: "2.0.0", install: { ok: false } } as View, store)).toBeNull();
  });
  test("names the newer release, or the last request's error", () => {
    expect(chipText({ newer: true, latest: "2.0.0" } as View, store)).toContain("2.0.0");
    expect(chipText(undefined, { ...store, error: "no network" })).toBe("no network");
  });
});

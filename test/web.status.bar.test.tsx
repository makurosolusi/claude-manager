import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { statusBarPx } from "../src/web/components/companion.layer.tsx";
import { StatusBar } from "../src/web/components/shell.status.bar.tsx";
import { chipText } from "../src/web/components/update.card.tsx";
import { centralWaiting } from "../src/web/lib/central.ts";
import { CHATS_PANEL_ID } from "../src/web/lib/workspace.chats.panel.ts";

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

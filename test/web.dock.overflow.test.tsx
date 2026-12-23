import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThreadRows, type ManagerThread } from "../src/web/components/workspace.dock.threads.tsx";
import { ContactRows } from "../src/web/components/workspace.dock.contacts.tsx";
import { OwnedRow } from "../src/web/components/workspace.dock.browser.tsx";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";
import type { PeerContact } from "../src/web/lib/peers.client.ts";

// test-only fixtures: a 200-character title, handle and URL, as another device may send them
const LONG = "T-124: laptop fixes branch + T-122 Tasks UX Phase ".repeat(4).slice(0, 200);
const LONG_URL = `https://example.test/${"a".repeat(180)}`;

/** The opening tag of the first element whose text is exactly `text`. */
const tagOf = (html: string, text: string): string => {
  const m = html.match(new RegExp(`<(?:span|button|p)[^>]*>${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</`));
  if (!m) throw new Error(`no element with text ${text.slice(0, 20)}`);
  return m[0];
};
const classes = (tag: string): string[] => (tag.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/);

describe("long text stays inside the dock cards", () => {
  test("a thread row bounds a 200-character title and pair", () => {
    const t: ManagerThread = { id: "t1", title: LONG, unread: 0, paused: false, scope: "device", pair: LONG } as ManagerThread;
    const html = renderToStaticMarkup(createElement(ThreadRows, { threads: [t], openId: null, onOpen: () => {} }));
    const titles = [...html.matchAll(new RegExp(`<span class="([^"]*)">${LONG.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</span>`, "g"))].map((m) => m[1]!.split(/\s+/));
    expect(titles).toHaveLength(2);
    for (const c of titles) expect(c).toEqual(expect.arrayContaining(["min-w-0", "truncate"]));
    expect(titles.some((c) => c.includes("w-full") || c.includes("basis-full"))).toBe(true);
    const button = html.match(/<button[^>]*class="([^"]*)"/)![1]!.split(/\s+/);
    expect(button).toEqual(expect.arrayContaining(["min-w-0", "max-w-full", "overflow-hidden"]));
  });

  test("a contact row truncates a long name and project", () => {
    const c = {
      deviceId: "d1", tag: "A1B2", name: LONG, trust: "contact", blocked: false, lastSeen: 1, online: true, state: "active", via: null,
      perms: { directory: true, call: false, projects: null }, projects: [{ project: LONG, managers: [] }],
    } as PeerContact;
    const html = renderToStaticMarkup(createElement(ContactRows, { contacts: [c], busy: false, openId: "d1", onOpen: () => {}, onAct: () => {} }));
    expect(classes(tagOf(html, LONG))).toEqual(expect.arrayContaining(["min-w-28", "truncate"]));
    expect(html).toMatch(/<li class="[^"]*min-w-0/);
  });

  test("a browser row ends a long title, place and task in an ellipsis on one line each", () => {
    const s = { id: "b1", url: LONG_URL, title: LONG, startedBy: "agent", owner: { task: LONG_URL }, createdAt: 1 } as unknown as BrowserSession;
    const html = renderToStaticMarkup(createElement(OwnedRow, { session: s, feed: null, connected: false, now: 2000, onStopped: () => {} }));
    expect(html).toMatch(/<li class="[^"]*min-w-0/);
    expect(html).toMatch(/<span class="block truncate min-w-0 flex-1">[^<]*<\/span>/);
    expect(html).toMatch(/<span class="block truncate min-w-0 text-muted-foreground tabular-nums">[^<]*0:01 open<\/span>/);
  });
});

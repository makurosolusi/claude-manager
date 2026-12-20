import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { renderPage } from "../src/web/app.routes.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { actOn, ageLine, loadReview, managerChoices, saveSettings, senderLabel, type ReviewRow } from "../src/web/lib/messages.client.ts";
import type { PeersOverview } from "../src/web/lib/peers.client.ts";
import { activeNav, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { AuditRows } from "../src/web/pages/messages.audit.tsx";
import { SettingsBar } from "../src/web/pages/messages.page.tsx";
import { REVIEW_EMPTY, ReviewList } from "../src/web/pages/messages.review.tsx";

const NOW = Date.UTC(2026, 11, 19, 12, 0);
const DAY = 86_400_000;
const DEV = "A1B2".padEnd(16, "0");
const ME = "7K3Q".padEnd(16, "0");
const noop = () => {};
const row = (over: Partial<ReviewRow> = {}): ReviewRow => ({
  id: `${DEV}:M1`, fromDevice: DEV, msgId: "M1", threadId: "T1", target: `${ME}/kambing`, toHandle: null, state: "waiting",
  at: NOW - 5 * 60_000, expiresAt: NOW + 6 * DAY, decidedAt: null, decidedBy: null, tag: "A1B2", name: "budi-mbp", title: "Deploy help", text: "hello **there**", ...over,
});
const SETTINGS = { talk: true, stopAll: false, expiryDays: 7, managersOff: [] };
const manager = (handle: string, label: string) => ({ handle, address: handle, label, name: null, status: "idle", task: null });
const overview: PeersOverview = {
  me: { deviceId: ME, tag: "7K3Q", name: "air", hidden: [], projects: [{ project: "proj", managers: [manager(`${ME}/kambing`, "kambing"), manager(`${ME}/rusa`, "rusa")] }] },
  contacts: [], invites: [], linking: [],
};
const managers = managerChoices(overview);

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

describe("review queue", () => {
  test("a row shows the From outside chip, sender name and tag, target manager, thread title, age and expiry", () => {
    const html = renderToStaticMarkup(<ReviewList rows={[row()]} now={NOW} managers={managers} busy={false} onAct={noop} />);
    for (const s of ["From outside", "budi-mbp #A1B2", "→ kambing", "Deploy help", "5 min ago · expires in 6 d", "Forward", "Redirect…", "Reject", "Reject and block"]) expect(html).toContain(s);
  });

  test("remote text and title are plain text: no markdown, no HTML", () => {
    const html = renderToStaticMarkup(<ReviewList rows={[row({ text: "<img src=x onerror=alert(1)> **bold**", title: "<b>t</b>", name: "<script>" })]} now={NOW}
      managers={managers} busy={false} onAct={noop} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>t");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<strong>");
    expect(html).toContain("&lt;img");
    expect(html).toContain("**bold**");
  });

  test("empty queue shows the empty state", () => {
    const html = renderToStaticMarkup(<ReviewList rows={[]} now={NOW} managers={managers} busy={false} onAct={noop} />);
    expect(html).toContain(REVIEW_EMPTY);
    expect(html).toContain("Messages from friends&#x27; devices land here first.");
  });

  test("on a phone every action is off and says why", () => {
    const html = renderToStaticMarkup(<ReviewList rows={[row()]} now={NOW} managers={managers} manageHint="phone hint" busy={false} onAct={noop} />);
    expect(html).toContain('title="phone hint"');
    expect(html.match(/<button[^>]*disabled=""/g)?.length).toBe(4);
  });

  test("labels: unknown sender, expired item, redirect choices", () => {
    expect(senderLabel({ name: null, tag: "ZZZZ" })).toBe("Unknown device #ZZZZ");
    expect(ageLine({ at: NOW - 2 * DAY, expiresAt: NOW - 1 }, NOW)).toBe("2 d ago · expired");
    expect(managers.map((m) => m.label)).toEqual(["kambing@proj", "rusa@proj"]);
  });
});

describe("settings and audit", () => {
  test("stopped: a banner with Resume instead of Stop all", () => {
    const html = renderToStaticMarkup(<SettingsBar settings={{ ...SETTINGS, stopAll: true }} busy={false} onSave={noop} />);
    expect(html).toContain("Manager messages are stopped.");
    expect(html).toContain("Resume");
    expect(html).not.toContain("Stop all");
  });

  test("audit rows speak plain words; empty audit has its own state", () => {
    const html = renderToStaticMarkup(<AuditRows entries={[{ seq: 3, at: NOW, actor: "owner", action: "reject-block", device: DEV, thread: "T1", msg: "M1", detail: "block" }]} />);
    expect(html).toContain("You");
    expect(html).toContain("Rejected and blocked");
    expect(html).toContain("#A1B2/M1");
    expect(renderToStaticMarkup(<AuditRows entries={[]} />)).toContain("The audit is empty");
  });
});

describe("api calls", () => {
  test("actions and settings go through the write client with the token and If-Match", async () => {
    const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/session")) return Response.json({ token: "tok" });
      calls.push({ url: String(url), method: init?.method ?? "GET", headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
      return Response.json({ item: row(), delivered: true });
    }) as typeof fetch;
    await actOn("redirect", `${DEV}:M1`, `${ME}/rusa`);
    await saveSettings({ stopAll: true });
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "/api/peers/redirect", { id: `${DEV}:M1`, to: `${ME}/rusa` }],
      ["PATCH", "/api/peers/message-settings", { stopAll: true }],
    ]);
    expect(calls.every((c) => c.headers["X-CM-Token"] === "tok" && c.headers["If-Match"] === "*")).toBe(true);
  });

  test("the list joins each item with its thread title; text and file come with the item, no thread is read", async () => {
    const urls: string[] = [];
    const file = { name: "a.md", type: "text/markdown", size: 3, sha256: "a".repeat(64) };
    globalThis.fetch = (async (url: string) => {
      const u = String(url);
      urls.push(u);
      if (u.includes("/review")) return Response.json({ items: [row({ title: null, text: "hi", file })], settings: SETTINGS });
      if (u.endsWith("/threads")) return Response.json({ threads: [{ id: "T1", title: "Deploy help", members: 2, paused: false, unread: 1 }] });
      return Response.json(overview);
    }) as typeof fetch;
    const r = await loadReview();
    expect(r.rows.map((x) => [x.title, x.text, x.file])).toEqual([["Deploy help", "hi", file]]);
    expect(urls.some((u) => u.includes("/threads/"))).toBe(false);
  });
});

describe("wiring", () => {
  test("#/messages is a sidebar page and renders the Messages page", () => {
    expect(NAV_GROUPS.flatMap((g) => g.items).some((i) => i.path === "/messages" && i.label === "Inbox" && i.tabs![0]!.label === "Messages")).toBe(true);
    expect(activeNav("/messages")).toBe("/messages");
    expect(activeNav("/contacts")).toBe("/messages");
    const page = renderPage({ path: "/messages", params: new URLSearchParams() } as Parameters<typeof renderPage>[0], { dataVersion: 0 } as Parameters<typeof renderPage>[1]);
    expect((page as { type: { name: string } }).type.name).toBe("MessagesPage");
  });
});

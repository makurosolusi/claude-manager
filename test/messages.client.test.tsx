import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AuditRows } from "../src/web/components/settings.messages.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { actOn, loadMessageSettings, managerChoices, saveSettings, senderLabel } from "../src/web/lib/messages.client.ts";
import type { PeersOverview } from "../src/web/lib/peers.client.ts";

const NOW = Date.UTC(2026, 11, 19, 12, 0);
const DEV = "A1B2".padEnd(16, "0");
const ME = "7K3Q".padEnd(16, "0");
const SETTINGS = { talk: true, stopAll: false, expiryDays: 7, managersOff: [] };
const manager = (handle: string, label: string) => ({ handle, address: handle, label, name: null, status: "idle", task: null });
const overview: PeersOverview = {
  me: { deviceId: ME, tag: "7K3Q", name: "air", hidden: [], projects: [{ project: "proj", managers: [manager(`${ME}/kambing`, "kambing"), manager(`${ME}/rusa`, "rusa")] }] },
  contacts: [], invites: [], linking: [],
};

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

test("labels: an unknown sender, and the managers a message can go to instead", () => {
  expect(senderLabel({ name: null, tag: "ZZZZ" })).toBe("Unknown device #ZZZZ");
  expect(managerChoices(overview).map((m) => m.label)).toEqual(["kambing@proj", "rusa@proj"]);
});

test("audit rows speak plain words; empty audit has its own state", () => {
  const html = renderToStaticMarkup(<AuditRows entries={[{ seq: 3, at: NOW, actor: "owner", action: "reject-block", device: DEV, thread: "T1", msg: "M1", detail: "block" }]} />);
  expect(html).toContain("You");
  expect(html).toContain("Rejected and blocked");
  expect(html).toContain("#A1B2/M1");
  expect(renderToStaticMarkup(<AuditRows entries={[]} />)).toContain("The audit is empty");
});

describe("api calls", () => {
  test("actions and settings go through the write client with the token and If-Match", async () => {
    const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/session")) return Response.json({ token: "tok" }); // test-only token
      calls.push({ url: String(url), method: init?.method ?? "GET", headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
      return Response.json({ item: {}, delivered: true });
    }) as typeof fetch;
    await actOn("redirect", `${DEV}:M1`, `${ME}/rusa`);
    await saveSettings({ stopAll: true });
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "/api/peers/redirect", { id: `${DEV}:M1`, to: `${ME}/rusa` }],
      ["PATCH", "/api/peers/message-settings", { stopAll: true }],
    ]);
    expect(calls.every((c) => c.headers["X-CM-Token"] === "tok" && c.headers["If-Match"] === "*")).toBe(true);
  });

  test("Settings › Messages reads the settings and the contacts, and no thread", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      return Response.json(String(url).includes("/review") ? { items: [], settings: SETTINGS } : overview);
    }) as typeof fetch;
    expect(await loadMessageSettings()).toEqual({ settings: SETTINGS, overview });
    expect(urls.some((u) => u.includes("/threads"))).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { leadTitle } from "../src/desktop/desktop.titles.ts";
import { CONSEQUENCES, type DesktopStatus } from "../src/desktop/desktop.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { desktopApiDeps, desktopModule } from "../src/server/desktop.api.ts";
import type { DesktopBroker, DesktopView } from "../src/server/desktop.broker.ts";
import { askTitle } from "../src/server/desktop.say.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

// What he wants to be asked before (the route and config.json), and a question by what the press leads to.

useTempHome();
// test-only values
const TOKEN = "k".repeat(64);
const PORT = 4571;
const BASE = `http://127.0.0.1:${PORT}`;
const SESSION: WriteSession = { token: TOKEN, readOnly: false };
const view: DesktopView = { state: "ready", grants: { ax: true, screen: true }, lost: null, hint: null, user: null, since: null, queue: [], action: null, ask: null, notDone: null, seen: null, halted: null, behind: null, away: null };
const saved = { ...desktopApiDeps };

// From a paired device: there every choice is stored at once. "nothing" on this Mac: desktop.api.test.ts.
beforeEach(() => void Object.assign(desktopApiDeps, { broker: { view: () => view, status: async () => view, dropChoice() {} } as unknown as DesktopBroker, elsewhere: () => true }));
afterEach(() => {
  Object.assign(desktopApiDeps, saved);
  setPrivacy(false);
});

const raw = () => JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;
const write = (config: unknown) => {
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify(config));
};

async function choose(body: unknown, agent = false): Promise<{ status: number; body: DesktopStatus & { error?: string } }> {
  const req = new Request(`${BASE}/api/desktop/choose`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: BASE, "X-CM-Token": TOKEN } });
  if (agent) markActor(req, "manager:m1");
  const res = await desktopModule.write!(req, null as never, "/api/desktop/choose", SESSION, PORT);
  return { status: res!.status, body: (await res!.json()) as never };
}
async function asks(): Promise<unknown> {
  const req = new Request(`${BASE}/api/desktop`, { headers: { Origin: BASE, "X-CM-Token": TOKEN } });
  const res = await desktopModule.read!(null as never, new URL(req.url), req, SESSION);
  return ((await res!.json()) as DesktopStatus).asks;
}

describe("the choice", () => {
  test("is stored beside everything else, and risky is stored as nothing", async () => {
    write({ desktop: { enabled: true }, storePromptText: false });
    expect(await asks()).toBe("risky");
    const before = await loadConfig();
    const r = await choose({ ask: "nothing" });
    expect([r.status, r.body.asks]).toEqual([200, "nothing"]);
    expect(await loadConfig()).toEqual({ ...before, desktop: { enabled: true, ask: "nothing" } });
    expect(raw().storePromptText).toBe(false);
    expect((await choose({ ask: "risky" })).body.asks).toBe("risky");
    expect(raw().desktop).toEqual({ enabled: true });
  });

  test("is kept while the feature is off; risky with the feature off leaves nothing", async () => {
    write({});
    await choose({ ask: "unknown" });
    expect((await loadConfig()).desktop).toEqual({ enabled: false, ask: "unknown" });
    await choose({ ask: "risky" });
    expect("desktop" in raw()).toBe(false);
  });

  test.each(["never", 3, null])("a stored %p reads as risky", async (ask) => {
    write({ desktop: { enabled: true, ask } });
    expect((await loadConfig()).desktop).toEqual({ enabled: true });
    expect(await asks()).toBe("risky");
    write({ desktop: { enabled: false, ask } });
    expect((await loadConfig()).desktop).toBeUndefined();
  });

  test("an unreadable config reads as risky", async () => {
    write({});
    writeFileSync(configPath(), "{half");
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(desktopApiDeps.asks()).toBe("risky");
    } finally {
      error.mockRestore();
    }
  });

  test("is told in privacy mode too", async () => {
    write({ desktop: { enabled: true, ask: "unknown" } });
    setPrivacy(true);
    expect(await asks()).toBe("unknown");
  });

  test("an agent cannot change it, and a bad value changes nothing", async () => {
    write({ desktop: { enabled: true } });
    const before = readFileSync(configPath(), "utf8");
    expect((await choose({ ask: "nothing" }, true)).status).toBe(403);
    for (const body of [{}, { ask: "all" }, null]) expect((await choose(body)).status).toBe(400);
    expect((await choose({ ask: "all" })).body.error).toBe("ask: expected risky, unknown or nothing");
    expect(readFileSync(configPath(), "utf8")).toBe(before);
  });
});

describe("a question by what it leads to", () => {
  test("every consequence but none has its own words in both languages", () => {
    const titles = CONSEQUENCES.map((c) => [leadTitle(c, "", "X", "en"), leadTitle(c, "", "X", "id")]);
    expect(titles).toEqual([
      [null, null],
      ["Send in X?", "Kirim di X?"],
      ["Start a call in X?", "Mulai panggilan di X?"],
      ["Delete in X?", "Hapus di X?"],
      ["Pay or order in X?", "Bayar atau pesan di X?"],
      ["Post in X?", "Terbitkan di X?"],
      ["Leave or end it in X?", "Keluar atau akhiri di X?"],
      ["Agree or give access in X?", "Setujui atau beri akses di X?"],
      ["Run or change something in X?", "Jalankan atau ubah sesuatu di X?"],
    ]);
    for (const unknown of [undefined, "boom", "constructor"]) expect(leadTitle(unknown, "Send", "X", "en")).toBeNull();
  });

  test("the name is added, unless it is empty or only the app's", () => {
    expect(askTitle({ verb: "click", name: "red round button", app: "Zoom", leads: "leave" }, "en")).toBe('Leave or end it in Zoom: "red round button"?');
    for (const name of ["", "  ", "telegram"]) expect(askTitle({ verb: "click", name, app: "Telegram", leads: "send" }, "en")).toBe("Send in Telegram?");
    expect(askTitle({ verb: "click", name: "Send", app: "Mail", leads: "none" }, "en")).toBe('Click "Send" in Mail?');
  });
});

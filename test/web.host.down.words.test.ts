import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { HostDownNotice } from "../src/web/components/host.down.notice.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { listManagers, whyOf } from "../src/web/lib/managers.client.ts";
import { getJsonWithToken, whyFailed } from "../src/web/lib/workspace.files.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const RAW = "claude-manager host is not running (/private/tmp/x/host.sock): ENOENT";
const body = { hostDown: true, error: RAW, action: "start-host" };
const realFetch = globalThis.fetch;
let restore = () => {};
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => { globalThis.fetch = realFetch; setCurrentLang("en"); resetSession(); });

describe("a load refused because the host is stopped", () => {
  test.each([
    ["en", "The app's background service is stopped, so this cannot load."],
    ["id", "Layanan latar aplikasi sedang berhenti, jadi ini belum bisa dimuat."],
  ] as const)("says it in plain words (%s), without path or errno", async (lang, said) => {
    setCurrentLang(lang);
    globalThis.fetch = (async (url: string) => Response.json(url === "/api/session" ? { token: "tok" } : body)) as unknown as typeof fetch;
    const files = await getJsonWithToken("/api/tasks/requests").catch((e: unknown) => e);
    const managers = await listManagers().catch((e: unknown) => e);
    expect([whyFailed(files), (files as Error).message, whyOf(managers), (managers as Error).message]).toEqual([said, said, said, said]);
  });

  test("the button calls the existing start, then the page reads again", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${url}`);
      return Response.json(url === "/api/session" ? { token: "tok" } : {});
    }) as unknown as typeof fetch;
    let reloaded = 0;
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(createElement(HostDownNotice, { canStart: true, onStarted: () => { reloaded++; } })));
    press(box, "Start it");
    await Bun.sleep(20);
    expect(asked).toContain("POST /api/managers/host");
    expect(reloaded).toBe(1);
    root.unmount();
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ServiceCardView } from "../src/web/components/service.card.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { POLL_FOR_MS, STOP_CONFIRM, TCC_NOTICE, getService, pollService, runService, serviceError, serviceView, settled, type ServiceStatus } from "../src/web/lib/service.client.ts";

const base: ServiceStatus = { supported: true, platform: "darwin", installed: true, running: true, pid: 4242, logPath: "/tmp/cm.log" };
const noop = () => {};
const html = (status: ServiceStatus | null, o: { readOnly?: boolean; pending?: "restart" | null; error?: string | null } = {}) =>
  renderToStaticMarkup(createElement(ServiceCardView, { status, readOnly: false, pending: null, error: null, confirming: false, onRun: noop, onAskStop: noop, onConfirmStop: noop, onCancelStop: noop, onCloseError: noop, ...o }));

describe("state to copy and buttons", () => {
  test("unsupported: plain sentence, no buttons", () => {
    const v = serviceView({ ...base, supported: false, platform: "win32", installed: false, running: false }, false);
    expect(v.text).toBe("Not available on win32 yet.");
    expect(v.buttons).toEqual([]);
  });
  test("not installed: one primary install button", () => {
    expect(serviceView({ ...base, installed: false, running: false }, false).buttons).toEqual(["install"]);
  });
  test("running: restart then stop, with since when known", () => {
    expect(serviceView(base, false).buttons).toEqual(["restart", "uninstall"]);
    expect(serviceView(base, false).text).toBe("Running");
    expect(serviceView({ ...base, since: "2026-11-29T10:00:00Z" }, false).text).toStartWith("Running · since ");
  });
  test("installed but stopped: amber with Restart only", () => {
    const v = serviceView({ ...base, running: false }, false);
    expect(v.tone).toBe("warning");
    expect(v.buttons).toEqual(["restart"]);
  });
  test("tccBlocked adds the Full Disk Access notice and the server message", () => {
    expect(serviceView({ ...base, tccBlocked: true }, false).notice).toBe(TCC_NOTICE);
    expect(serviceView({ ...base, tccBlocked: true, message: "EPERM" }, false).notice).toBe(`${TCC_NOTICE} EPERM`);
    expect(serviceView(base, false).notice).toBeNull();
  });
});

describe("rendered card", () => {
  test("not installed shows the primary button and subtitle", () => {
    const h = html({ ...base, installed: false, running: false });
    expect(h).toContain("Keep the dashboard running after you close the terminal");
    expect(h).toContain(">Run in the background</button>");
    expect(h).not.toContain("Restart");
  });
  test("running shows pid, log path, copy button, Restart and destructive stop", () => {
    const h = html(base);
    expect(h).toContain("Process 4242");
    expect(h).toContain("/tmp/cm.log");
    expect(h).toContain("Copy log path");
    expect(h.indexOf("Restart")).toBeLessThan(h.indexOf("Stop running in the background"));
    expect(h).toContain('aria-live="polite"');
    expect(h).toContain("bg-tone-danger-bg");
  });
  test("read-only hides controls and shows one chip", () => {
    const h = html(base, { readOnly: true });
    expect(h).not.toContain("ml-auto");
    expect(h).not.toContain(">Restart<");
    expect(h.split("Read-only").length - 1).toBe(1);
  });
  test("pending shows Restarting… and error shows the notice", () => {
    expect(html(base, { pending: "restart" })).toContain("Restarting…");
    expect(html(base, { error: "Restart failed. boom." })).toContain("Restart failed. boom.");
  });
  test("the stop confirm text matches the spec", () => {
    expect(STOP_CONFIRM).toBe("Stop running in the background? The dashboard stops when you close this page's server.");
  });
});

describe("client calls with a fake fetch", () => {
  const real = globalThis.fetch;
  afterEach(() => { globalThis.fetch = real; resetSession(); });
  const fake = (reply: (url: string, init?: RequestInit) => Response) => {
    const calls: { url: string; method: string }[] = [];
    globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
      const url = String(u);
      calls.push({ url, method: init?.method ?? "GET" });
      return url === "/api/session" ? Response.json({ write: true, token: "t" }) : reply(url, init);
    }) as typeof fetch;
    return calls;
  };
  test("getService GETs /api/service", async () => {
    const calls = fake(() => Response.json(base));
    expect(await getService()).toEqual(base);
    expect(calls[0]).toEqual({ url: "/api/service", method: "GET" });
  });
  test("runService POSTs each action", async () => {
    const calls = fake(() => Response.json(base));
    for (const a of ["install", "uninstall", "restart"] as const) await runService(a);
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/service/install", "/api/service/uninstall", "/api/service/restart"]);
  });
  test("403 becomes a read-only fix message", async () => {
    fake(() => Response.json({ error: "read-only" }, { status: 403 }));
    const err = await runService("restart").catch((e: unknown) => e);
    expect(serviceError("restart", err)).toBe("Couldn't restart. read-only. The dashboard is read-only. Start it with write access, then try again.");
  });
  test("500 says what failed and how to fix it", async () => {
    fake(() => Response.json({ error: "launchctl failed" }, { status: 500 }));
    const err = await runService("install").catch((e: unknown) => e);
    expect(serviceError("install", err)).toBe("Couldn't set up background running. launchctl failed. Check the log file, then try again.");
  });
});

describe("pollService", () => {
  const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };
  test("polls every 2 s and stops when done", async () => {
    const c = clock();
    let n = 0;
    const got = await pollService(settled.restart, { ...c, get: async () => ({ ...base, running: ++n >= 3 }) });
    expect(got?.running).toBe(true);
    expect(n).toBe(3);
    expect(c.now()).toBe(6000);
  });
  test("keeps going through fetch errors while the server restarts", async () => {
    let n = 0;
    const got = await pollService(settled.uninstall, { ...clock(), get: async () => { if (++n < 3) throw new Error("down"); return { ...base, installed: false, running: false }; } });
    expect(got?.installed).toBe(false);
  });
  test("gives up after 30 s with the last status, or null", async () => {
    const c = clock();
    let n = 0;
    expect(await pollService(settled.install, { ...c, get: async () => (n++, { ...base, running: false }) })).toMatchObject({ running: false });
    expect(n).toBe(POLL_FOR_MS / 2000);
    expect(await pollService(settled.install, { ...clock(), get: async () => { throw new Error("down"); } })).toBeNull();
  });
});

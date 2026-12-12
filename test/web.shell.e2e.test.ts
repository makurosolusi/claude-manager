import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { makeShellsModule } from "../src/server/shells.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { stopShell } from "../src/web/lib/shells.client.ts";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import type { ShellInfo } from "../src/host/shells.types.ts";

// Found by the shell-drawer browser check (feature/shell-drawer): the Stop click is refused by the server, and the shell
// chip and the worker chip differ in cursor.

const PORT = 5761; // test-only: nothing is sent
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const realFetch = globalThis.fetch;

afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

describe("Stop from the drawer", () => {
  test("the request the web client sends is accepted by the shells API write guard", async () => {
    resetSession();
    let sent: { path: string; init: RequestInit } | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/session") return Response.json({ token: TOKEN, readOnly: false });
      sent = { path, init: init ?? {} };
      return Response.json({ taskId: "bsh1", stopped: true });
    }) as typeof fetch;
    await stopShell(MID, "bsh1");
    expect(sent).not.toBeNull();
    const { path, init } = sent!;
    const headers = new Headers(init.headers);
    headers.set("origin", BASE); // the browser adds the Origin of its page
    const mod = makeShellsModule(async () => ({ taskId: "bsh1", stopped: true }));
    const res = await mod.write(new Request(`${BASE}${path}`, { method: init.method, headers, body: init.body as BodyInit | null }), undefined as never, path, RW, PORT);
    // Fails today: sendJson(..., undefined, "*") sends no Content-Type, so the guard answers 415 and the owner's Stop does nothing.
    expect(res.status).toBe(200);
  });
});

describe("chips", () => {
  test("a shell chip and a worker chip, both clickable, share one cursor", () => {
    const info: ShellInfo = { taskId: "b1", cmd: "bun test", cwd: "/w", startedBy: "manager", managerId: "m1", startedAt: 0, state: "ok" };
    const html = renderToStaticMarkup(createElement(ActivityStrip, {
      speaker: { name: "max", nickname: "Max" } as never, live: true, mood: "planning", label: "Working",
      bots: [{ taskId: "w1", name: "wkr-coder-01", nickname: "Cody", step: "Editing files", since: new Date(0).toISOString() }],
      shells: [{ taskId: "b1", label: "running bun test", since: 0 }], shellInfos: [info], onOpenShell: () => {}, onOpenWorker: () => {},
    }));
    const button = (needle: string) => html.match(new RegExp(`<button[^>]*${needle}[^>]*>`))?.[0] ?? "";
    const worker = button("Open its live view");
    const shell = button("Background command");
    expect(worker).not.toBe("");
    expect(shell).not.toBe("");
    // Fails today: the shell chip has cursor-pointer, the worker chip keeps the default arrow.
    expect(shell.includes("cursor-pointer")).toBe(worker.includes("cursor-pointer"));
  });
});

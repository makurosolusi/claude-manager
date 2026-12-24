// The installable app: what each browser is offered, one address, the window's title and colours, the offline line, the manifest.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MANIFEST_PATH, webappResponse } from "../src/server/webapp.ts";
import { InstallHow, OFFLINE_COMMAND, OfflineLine } from "../src/web/components/install.app.tsx";
import { ApiRequestError } from "../src/web/lib/api.client.ts";
import { inMenu, installKind, isOffline, isOwnPage, launchHash, oneAddress, windowTitle, type InstallEnv } from "../src/web/lib/install.app.ts";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { pickRoot } from "../src/web/lib/workspace.restore.ts";

const UA = {
  chrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0",
  safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.2 Safari/605.1.15",
  oldSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.2 Mobile/15E148 Safari/604.1",
};
const env = (over: Partial<InstallEnv> = {}): InstallEnv => ({ hostname: "127.0.0.1", ua: UA.chrome, own: true, standalone: false, native: false, prompt: false, ...over });

describe("what is offered", () => {
  test("the browser's own question when it has one; else its words", () => {
    expect(installKind(env({ prompt: true }))).toBe("prompt");
    expect([installKind(env()), installKind(env({ ua: UA.edge }))]).toEqual(["chrome", "edge"]);
    expect(installKind(env({ ua: UA.safari }))).toBe("safari");
    expect([installKind(env({ ua: UA.oldSafari })), installKind(env({ ua: UA.firefox }))]).toEqual(["unsupported", "unsupported"]);
  });
  test("nothing in the app itself, nor in the macOS app", () => {
    expect(installKind(env({ standalone: true }))).toBeNull();
    expect(installKind(env({ native: true, ua: UA.oldSafari }))).toBeNull();
  });
  test("one address: a page opened as localhost is sent to it, also when the browser would install from there", () => {
    for (const hostname of ["localhost", "[::1]"]) expect(installKind(env({ hostname, prompt: true }))).toBe("address");
    expect(oneAddress({ port: "5757", hash: "#/settings" })).toBe("http://127.0.0.1:5757/#/settings");
  });
  test("a phone, another device or another computer's page through a tunnel is offered nothing, not even the browser's question", () => {
    for (const hostname of ["127.0.0.1", "localhost", "192.168.1.9", "office.localhost", "cm.example.com"]) {
      for (const ua of Object.values(UA)) for (const prompt of [true, false]) expect(installKind(env({ hostname, ua, prompt, own: false }))).toBeNull();
    }
  });
  test("this computer's own page: the server says so, and it is on the saved port", () => {
    expect(isOwnPage(true, 5757, { port: "5757" })).toBe(true);
    expect(isOwnPage(true, 80, { port: "" })).toBe(true);
    expect([isOwnPage(false, 5757, { port: "5757" }), isOwnPage(null, 5757, { port: "5757" }), isOwnPage(true, 5757, { port: "5891" }), isOwnPage(true, undefined, { port: "5757" })]).toEqual([false, false, false, false]);
  });
  test("the More menu keeps quiet where the browser asks nothing: there it is most likely installed already", () => {
    expect((["prompt", "address", "safari", "unsupported", "chrome", "edge", null] as const).map(inMenu)).toEqual([true, true, true, true, false, false, false]);
  });
});

describe("how it is said", () => {
  const html = (kind: Parameters<typeof InstallHow>[0]["kind"]) => renderToStaticMarkup(createElement(InstallHow, { kind, href: "http://127.0.0.1:5757/#/settings", onInstall: () => {} }));
  test("one button, the right menu names, or the command", () => {
    expect(html("prompt")).toMatch(/<button[^>]*>Install<\/button>/);
    expect(html("safari")).toContain("File › Add to Dock…");
    expect(html("chrome")).toContain("Cast, save and share › Install page as app…");
    expect(html("edge")).toContain("More tools › Apps");
    expect(html("address")).toContain('href="http://127.0.0.1:5757/#/settings"');
    expect(html("unsupported")).toContain("claude-manager open --app");
    for (const kind of ["prompt", "safari", "chrome", "edge", "address"] as const) expect(html(kind)).not.toContain("claude-manager open --app");
  });
});

describe("the app's window", () => {
  test("is named after the chat on screen, else after the app", () => {
    const rows = [{ id: "m1", name: "Login page", cwd: "/w/site", createdAt: "2026-12-23T00:00:00Z" }];
    expect(windowTitle(parseHash("#/workspace?root=%2Fw&chat=m1"), rows, "claude-manager")).toBe("Login page");
    expect(windowTitle(parseHash("#/central?chat=m1"), rows, "claude-manager")).toBe("Login page");
    for (const hash of ["#/workspace?chat=gone","#/notes", "#/notes?chat=m1"]) expect(windowTitle(parseHash(hash), rows, "claude-manager")).toBe("claude-manager");
  });
  test("a second start only moves it when a place was asked for", () => {
    expect(launchHash("http://127.0.0.1:5757/")).toBeNull();
    expect(launchHash("http://127.0.0.1:5757/#/notes")).toBe("#/notes");
    expect(launchHash(undefined)).toBeNull();
  });
  test("offline means no answer at all, not an answer that is an error", () => {
    expect(isOffline(new Error("GET /api/meta failed", { cause: new Error("network error", { cause: new TypeError("Failed to fetch") }) }))).toBe(true);
    expect(isOffline(new Error("GET /api/meta failed", { cause: new TypeError("Failed to fetch") }))).toBe(true);
    expect(isOffline(new ApiRequestError("/api/meta", 500, "x"))).toBe(false);
    expect(isOffline(undefined)).toBe(false);
  });
  test("the line says what happened, how to start it and that nothing else is needed; no command away from the computer", () => {
    const line = (here: boolean) => renderToStaticMarkup(createElement(OfflineLine, { here, onClose: () => {} }));
    expect(line(true)).toContain("claude-manager is not running");
    expect(line(true)).toContain(OFFLINE_COMMAND);
    expect(line(false)).not.toContain(OFFLINE_COMMAND);
  });
});

describe("the manifest", () => {
  const manifest = async () => (await webappResponse(MANIFEST_PATH)!.json()) as { id: string; start_url: string; scope: string; display: string; launch_handler: unknown; shortcuts: { name: string; url: string }[] };
  test("one app at one address, in its own window, and a second start uses the open one", async () => {
    expect(await manifest()).toMatchObject({ id: "/", start_url: "/", scope: "/", display: "standalone", launch_handler: { client_mode: "focus-existing" } });
  });
  test("the icon's menu: New chat, Needs you, Notes", async () => {
    const { shortcuts } = await manifest();
    expect(shortcuts.map((s) => s.name)).toEqual(["New chat", "Needs you", "Notes"]);
    expect(shortcuts.map((s) => parseHash(s.url.slice(1)).path)).toEqual(["/workspace", "/managers/needs-you", "/notes"]);
    // A project is named so the page does not go back to the last chat; the name is nobody's, so the last project is used.
    const linked = parseHash(shortcuts[0]!.url.slice(1)).params.get("root");
    expect(pickRoot([{ id: "/a" }, { id: "/b" }], linked, "/b")).toEqual({ id: "/b" });
    expect(linked).toBeTruthy();
  });
  test("tells nothing about this computer", async () => {
    const text = await webappResponse(MANIFEST_PATH)!.text();
    for (const secret of [process.env.HOME!, process.env.USER ?? "\0", "token"]) expect(text).not.toContain(secret);
  });
});

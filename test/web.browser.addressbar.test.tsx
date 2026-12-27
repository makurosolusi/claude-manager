import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AddressBarView, TAKE_OVER_FIRST, type AddressBarViewProps } from "../src/web/components/browser.addressbar.tsx";
import { buttonOf, navShortcut } from "../src/web/lib/browser.keys.ts";
import { addressOf, mouseInput, NAV_REFUSED } from "../src/web/lib/browser.view.ts";
import { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";

class Sock {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() {}
}

async function readyFeed() {
  const sock = new Sock();
  const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
  await Promise.resolve();
  sock.onopen?.({});
  sock.onmessage?.({ data: JSON.stringify({ type: "ready" }) });
  sock.sent.length = 0;
  return { sock, feed };
}

const noop = () => {};
const view = (o: Partial<AddressBarViewProps> = {}) =>
  renderToStaticMarkup(<AddressBarView url="https://example.com/a" loading={false} enabled draft={null} error={null} onNav={noop} onDraft={noop} onSubmit={noop} {...o} />);

describe("address input", () => {
  test("a bare host or host/path gets https://", () => {
    expect(addressOf("example.com")).toEqual({ url: "https://example.com" });
    expect(addressOf(" example.com/path?q=1 ")).toEqual({ url: "https://example.com/path?q=1" });
    expect(addressOf("localhost:3000/x")).toEqual({ url: "http://localhost:3000/x" });
  });

  test("http and https pass as typed", () => {
    expect(addressOf("http://example.com")).toEqual({ url: "http://example.com" });
    expect(addressOf("HTTPS://example.com/a")).toEqual({ url: "HTTPS://example.com/a" });
  });

  test("other schemes and an empty field are refused", () => {
    expect(addressOf("javascript:alert(1)")).toEqual({ error: NAV_REFUSED });
    expect(addressOf("file:///etc/passwd")).toEqual({ error: NAV_REFUSED });
    expect(addressOf("data:text/html,hi")).toEqual({ error: NAV_REFUSED });
    expect("error" in addressOf("   ")).toBe(true);
  });
});

describe("bnav on the wire", () => {
  test("goto, back, forward and reload go out as exact bnav messages", async () => {
    const { sock, feed } = await readyFeed();
    const a = addressOf("example.com");
    if ("error" in a) throw new Error("expected an address");
    expect(feed.nav("b1", "goto", a.url)).toBe(true);
    for (const action of ["back", "forward", "reload"] as const) feed.nav("b1", action);
    expect(sock.sent).toEqual([
      { type: "bnav", id: "b1", action: "goto", url: "https://example.com" },
      { type: "bnav", id: "b1", action: "back" },
      { type: "bnav", id: "b1", action: "forward" },
      { type: "bnav", id: "b1", action: "reload" },
    ]);
    feed.close();
  });

  test("a bnavres is passed on to listeners; a closed socket reports false", async () => {
    const { sock, feed } = await readyFeed();
    const got: unknown[] = [];
    feed.on("navres", (r) => got.push(r));
    sock.onmessage?.({ data: JSON.stringify({ type: "bnavres", id: "b1", ok: false, error: "No such page" }) });
    expect(got).toEqual([{ type: "bnavres", id: "b1", ok: false, error: "No such page" }]);
    sock.readyState = 3;
    expect(feed.nav("b1", "reload")).toBe(false);
    feed.close();
  });
});

describe("address bar view", () => {
  test("shows the current url and enabled buttons while holding input", () => {
    const html = view();
    expect(html).toContain('value="https://example.com/a"');
    expect(html).toContain('aria-label="Back"');
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain(TAKE_OVER_FIRST);
  });

  test("without control Back, Forward and Reload are left out, the field is read-only and the tooltip says take over first", () => {
    const html = view({ enabled: false });
    expect(html).not.toContain('aria-label="Back"');
    expect(html).not.toContain('aria-label="Forward"');
    expect(html).not.toContain('aria-label="Reload"');
    expect(html).not.toContain('disabled=""');
    expect(html).toContain("readOnly");
    expect(html).toContain(`title="${TAKE_OVER_FIRST}"`);
  });

  test("the bar follows the theme; only the black stage asks for white", () => {
    expect(view()).toContain("text-foreground");
    expect(view()).not.toContain("text-white");
    expect(view({ onDark: true })).toContain("text-white");
  });

  test("while editing it shows the draft instead of the url", () => {
    expect(view({ draft: "exam" })).toContain('value="exam"');
  });

  test("loading shows a spinner and a status; idle shows neither", () => {
    expect(view({ loading: true })).toContain('data-loading="true"');
    expect(view({ loading: true })).toContain("Loading");
    expect(view()).not.toContain('data-loading="true"');
    expect(view({ loading: true })).toContain('data-act="web"');
    expect(view()).not.toContain("data-act=");
  });

  test("an error shows under the bar as an alert", () => {
    const html = view({ error: "No such page" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("No such page");
    expect(view()).not.toContain('role="alert"');
  });
});

describe("right click and shortcuts", () => {
  test("a right press and release reach the page with button right", () => {
    const button = buttonOf(2, {}, false);
    expect(button).toBe("right");
    const p = { x: 5, y: 6 };
    expect(mouseInput("mousePressed", p, button, 1)).toMatchObject({ type: "input_mouse", eventType: "mousePressed", button: "right" });
    expect(mouseInput("mouseReleased", p, button, 1)).toMatchObject({ type: "input_mouse", eventType: "mouseReleased", button: "right" });
  });

  test("Alt+arrows, Cmd/Ctrl+R and Cmd/Ctrl+L map to nav actions", () => {
    expect(navShortcut({ key: "ArrowLeft", altKey: true }, false)).toBe("back");
    expect(navShortcut({ key: "ArrowRight", altKey: true }, true)).toBe("forward");
    expect(navShortcut({ key: "r", metaKey: true }, true)).toBe("reload");
    expect(navShortcut({ key: "r", ctrlKey: true }, false)).toBe("reload");
    expect(navShortcut({ key: "l", metaKey: true }, true)).toBe("address");
    expect(navShortcut({ key: "L", ctrlKey: true }, false)).toBe("address");
  });

  test("other keys, and the wrong modifier for the platform, are not shortcuts", () => {
    expect(navShortcut({ key: "r" }, false)).toBeNull();
    expect(navShortcut({ key: "r", ctrlKey: true }, true)).toBeNull();
    expect(navShortcut({ key: "ArrowLeft" }, false)).toBeNull();
    expect(navShortcut({ key: "ArrowLeft", metaKey: true }, true)).toBeNull();
    expect(navShortcut({ key: "a", ctrlKey: true }, false)).toBeNull();
  });
});

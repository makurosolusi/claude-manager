import { describe, expect, test } from "bun:test";
import type { ProfileInfo } from "../src/browser/browser.profiles.ts";
import { deleteBlock, handBackText, keyInput, lastLoginText, mouseInput, pasteInput, profileLabel, profilesOf, scalePoint, sessionsOf, statusOf, wheelInput, type BrowserSession } from "../src/web/lib/browser.view.ts";
import { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";
import type { SocketLike } from "../src/web/lib/managers.socket.ts";

export const session = (over: Partial<BrowserSession> = {}): BrowserSession => ({
  id: "b-ab12cd34-1", owner: { callerId: "ab12cd34", agent: "coder", task: "Check the invoice" }, profile: "admin", clone: null, streamPort: 9222, daemonPid: 1,
  createdAt: 1, lastBeat: 2, lastAction: "click #pay", url: "example.com/pay", control: "agent", attention: null, headed: false, ...over,
});
const profile = (over: Partial<ProfileInfo> = {}): ProfileInfo => ({ name: "admin", note: "", createdAt: "2026-01-01T00:00:00Z", lastLoginAt: null, lastUsedAt: null, heldBy: null, ...over });

describe("tile text", () => {
  test("status: login window beats paused beats needs you beats working", () => {
    expect(statusOf(session()).label).toBe("Working");
    expect(statusOf(session({ attention: "captcha" })).label).toBe("Needs you");
    expect(statusOf(session({ attention: "captcha", control: "owner" })).label).toBe("Paused");
    expect(statusOf(session({ control: "owner", headed: true })).label).toBe("Login window");
  });
  test("a copy says so in the profile badge", () => {
    expect(profileLabel(session())).toBe("admin");
    expect(profileLabel(session({ clone: "admin-1" }))).toBe("admin (copy)");
  });
  test("hand-back countdown counts down to 0:00 and is absent without a deadline", () => {
    expect(handBackText(null, 0)).toBeNull();
    expect(handBackText(undefined, 0)).toBeNull();
    expect(handBackText(30_000, 0)).toBe("0:30");
    expect(handBackText(125_000, 0)).toBe("2:05");
    expect(handBackText(1000, 5000)).toBe("0:00");
  });
  test("list endpoints may answer an array or a wrapped list", () => {
    expect(sessionsOf([session()])).toHaveLength(1);
    expect(sessionsOf({ sessions: [session()] })).toHaveLength(1);
    expect(sessionsOf({})).toEqual([]);
    expect(profilesOf({ profiles: [profile()] })).toHaveLength(1);
    expect(profilesOf(null)).toEqual([]);
  });
});

describe("profiles", () => {
  test("delete is refused while a session or a hold uses the profile, with the reason", () => {
    expect(deleteBlock(profile(), [])).toBeNull();
    expect(deleteBlock(profile(), [session()])).toContain("In use by coder (b-ab12cd34-1)");
    expect(deleteBlock(profile({ heldBy: "ab12cd34" }), [])).toContain("In use by ab12cd34");
    expect(deleteBlock(profile({ name: "other" }), [session()])).toBeNull();
  });
  test("last login text", () => {
    const now = Date.parse("2026-01-01T01:00:00Z");
    expect(lastLoginText(profile(), now)).toBe("Never logged in");
    expect(lastLoginText(profile({ lastLoginAt: "2026-01-01T00:00:00Z" }), now)).toMatch(/^Last login /);
  });
});

describe("stage input", () => {
  const rect = { left: 100, top: 50, width: 720, height: 450 };
  test("clicks scale from the shown image to the frame size and stay inside it", () => {
    expect(scalePoint({ x: 460, y: 275 }, rect, { w: 1440, h: 900 })).toEqual({ x: 720, y: 450 });
    expect(scalePoint({ x: 100, y: 50 }, rect, { w: 1440, h: 900 })).toEqual({ x: 0, y: 0 });
    expect(scalePoint({ x: 5000, y: 5000 }, rect, { w: 1440, h: 900 })).toEqual({ x: 1439, y: 899 });
    expect(scalePoint({ x: 1, y: 1 }, { ...rect, width: 0 }, { w: 1440, h: 900 })).toEqual({ x: 0, y: 0 });
  });
  test("mouse, wheel, key and paste events have the stream's shape", () => {
    expect(mouseInput("mousePressed", { x: 3, y: 4 }, 2, 2)).toEqual({ type: "input_mouse", eventType: "mousePressed", x: 3, y: 4, button: "right", clickCount: 2 });
    expect(mouseInput("mouseMoved", { x: 1, y: 1 }, 0, 0)).toMatchObject({ button: "left", clickCount: 1 });
    expect(wheelInput({ x: 5, y: 6 }, 0, 120)).toEqual({ type: "input_mouse", eventType: "mouseWheel", x: 5, y: 6, deltaX: 0, deltaY: 120 });
    expect(keyInput("keyDown", { key: "z" })).toEqual({ type: "input_keyboard", eventType: "keyDown", key: "z", text: "z" });
    expect(keyInput("keyDown", { key: "Enter" })).toEqual({ type: "input_keyboard", eventType: "keyDown", key: "Enter" });
    expect(keyInput("keyDown", { key: "c", metaKey: true })).toEqual({ type: "input_keyboard", eventType: "keyDown", key: "c" });
    expect(keyInput("keyDown", { key: "Escape" })).toBeNull();
    expect(pasteInput("héllo")).toEqual({ type: "input_text", text: "héllo" });
    expect(pasteInput("")).toBeNull();
  });
});

/** A socket the test drives: records what is sent, lets the test push frames. */
class FakeSocket implements SocketLike {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; }
  push(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}
const connect = async () => {
  const sock = new FakeSocket();
  const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock, getToken: async () => "tok" });
  await Promise.resolve();
  sock.onopen?.({});
  return { sock, feed };
};

describe("feed", () => {
  test("says hello, then subscribes, relays input and control, and unsubscribes", async () => {
    const { sock, feed } = await connect();
    expect(sock.sent[0]).toEqual({ type: "hello", token: "tok" });
    expect(feed.subscribe("b1", "thumb")).toBeUndefined();
    expect(sock.sent).toHaveLength(1); // not ready yet: nothing is queued
    sock.push({ type: "ready" });
    expect(sock.sent[1]).toEqual({ type: "bsub", id: "b1", mode: "thumb" }); // the wanted set is sent on ready
    feed.subscribe("b1", "thumb");
    expect(sock.sent).toHaveLength(2);
    feed.subscribe("b1", "stage");
    expect(sock.sent[2]).toEqual({ type: "bsub", id: "b1", mode: "stage" });
    expect(feed.input("b1", { type: "input_text", text: "x" })).toBe(true);
    expect(sock.sent[3]).toEqual({ type: "binput", id: "b1", event: { type: "input_text", text: "x" } });
    feed.control("b1", true);
    expect(sock.sent[4]).toEqual({ type: "bcontrol", id: "b1", take: true });
    feed.unsubscribe("b1");
    expect(sock.sent[5]).toEqual({ type: "bunsub", id: "b1" });
    feed.close();
    expect(sock.closed).toBe(true);
  });

  test("pushes frames, sessions and refusals to listeners", async () => {
    const { sock, feed } = await connect();
    const got: unknown[] = [];
    feed.on("frame", (f) => got.push(["frame", f.id, f.w]));
    feed.on("sessions", (s) => got.push(["sessions", s.length]));
    feed.on("error", (e) => got.push(["error", e.status]));
    sock.push({ type: "ready" });
    sock.push({ type: "bframe", id: "b1", data: "AAAA", w: 1440, h: 900 });
    sock.push({ type: "bevent", sessions: [session()] });
    sock.push({ type: "berror", id: "b1", error: "paired devices cannot type", status: 403 });
    expect(got).toEqual([["frame", "b1", 1440], ["sessions", 1], ["error", 403]]);
    feed.close();
  });

  test("input is dropped, not queued, while the socket is down", async () => {
    const { feed } = await connect();
    expect(feed.input("b1", { type: "input_text", text: "x" })).toBe(false);
    feed.close();
  });
});

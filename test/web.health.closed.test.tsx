// The owner closes a warning: it stays closed for that chat and code until the warning itself has gone away.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { ActiveStrips } from "../src/web/components/workspace.active.strips.tsx";
import { isClosable } from "../src/web/lib/health.closed.ts";
import { standStill } from "../src/web/lib/stand.still.ts";
import type { HealthItem } from "../src/server/managers.types.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const stored = new Map<string, string>();
let blocked = false;
const storage = {
  getItem: (k: string) => { if (blocked) throw new Error("blocked"); return stored.get(k) ?? null; },
  setItem: (k: string, v: string) => { if (blocked) throw new Error("blocked"); stored.set(k, v); },
};
const hadStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const roots: Root[] = [];
let restore = () => {};

beforeAll(() => { restore = installTinyDom(); });
beforeEach(() => { stored.clear(); blocked = false; Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true }); });
const leave = () => flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
afterEach(leave);
afterAll(async () => {
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  restore();
  if (hadStorage) Object.defineProperty(globalThis, "localStorage", hadStorage);
  else delete (globalThis as Record<string, unknown>).localStorage;
});

const item = (code: string, severity: HealthItem["severity"] = "warn", message = `${code} text`): HealthItem => ({ code, severity, message, primaryAction: { label: "Act", verb: "none", args: {} } });
const FAILING = item("brain-failing");

function open(chat: string, health: HealthItem[], readOnly = false) {
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  const show = (next: HealthItem[]) => {
    const { stand, rest } = standStill({ health: next, chat: { status: "idle", exit: null }, startup: false, budget: false, sending: false, words: false, unsent: false, hostDown: false });
    flushSync(() => root.render(<ActiveStrips chat={chat} stand={stand} rest={rest} readOnly={readOnly} act={{ busy: null, error: null, actions: {} } as never} onStand={() => {}} comingUp={false} why={null} modeNote={null} wentOn={null} usage={null} modeError={null} onDismissModeError={() => {}} />));
    flushSync(() => {});
  };
  show(health);
  const text = () => box.textContent ?? "";
  const close = () => flushSync(() => press(box, "Dismiss"));
  return { show, text, close };
}

describe("closing a warning", () => {
  test("hides it, survives a reload and a changed text, and returns after it went away and came back", async () => {
    const page = open("c1", [FAILING]);
    page.close();
    expect(page.text()).not.toContain("brain-failing text");
    expect([...stored.values()].join()).toContain("c1 brain-failing");
    leave();
    const again = open("c1", [item("brain-failing", "warn", "another count")]);
    expect(again.text()).not.toContain("another count");
    again.show([]);
    await Bun.sleep(5);
    again.show([FAILING]);
    expect(again.text()).toContain("brain-failing text");
  });

  test("a new episode shows again, even when the page never saw it go; the cause is under Details", () => {
    const episode = (since: string): HealthItem => ({ ...FAILING, facts: { why: "exit 1", since } });
    open("c8", [episode("2026-11-25T08:00:00Z")]).close();
    leave();
    expect(open("c8", [episode("2026-11-25T08:00:00Z")]).text()).toBe("");
    const next = open("c8", [episode("2026-11-25T12:00:00Z")]);
    expect(next.text()).toContain("Details");
    expect(next.text()).toContain("exit 1");
  });

  test("is per chat, and works when the page is read-only or storage is blocked", () => {
    const one = open("c2", [FAILING], true);
    one.close();
    expect(one.text()).toBe("");
    expect(open("c3", [FAILING]).text()).toContain("brain-failing text");
    blocked = true;
    const two = open("c4", [FAILING]);
    two.close();
    expect(two.text()).toBe("");
  });

  test("a closed item takes no visible place and is not counted in Show more", () => {
    const beside = [item("brain-failing"), item("managed-blocking"), item("claude-child-old", "info")];
    const page = open("c5", [item("crash-loop", "error"), ...beside]);
    expect(page.text()).toContain("2 left");
    page.close();
    expect(page.text()).toContain("managed-blocking text");
    expect(page.text()).toContain("1 left");
    page.close();
    expect(page.text()).toContain("claude-child-old text");
    expect(page.text()).not.toContain("left");
  });

  test("what the chat stands on, and every error, has no close control", () => {
    for (const code of ["message-unsent", "crash-loop", "crash-unsafe", "crash-resuming", "crashed", "startup-failed", "host-restart", "bg-session", "missing-transcript", "session-missing", "connection-waiting", "connection-failed-terminal", "budget-paused"]) {
      expect([code, isClosable(item(code))]).toEqual([code, false]);
    }
    expect(isClosable(item("claude-outdated", "error"))).toBe(false);
    expect(() => open("c6", [item("crash-loop", "error")]).close()).toThrow("nothing to press");
    expect(() => open("c7", [item("message-unsent")]).close()).toThrow("nothing to press");
  });
});

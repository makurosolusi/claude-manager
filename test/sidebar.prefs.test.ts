import { afterEach, expect, test } from "bun:test";
import { readSidebar, SIDEBAR_KEY, writeSidebar } from "../src/web/lib/sidebar.prefs.ts";
import { hostState } from "../src/web/components/shell.status.tsx";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";

const g = globalThis as { localStorage?: unknown };
const original = Object.getOwnPropertyDescriptor(g, "localStorage");
afterEach(() => {
  if (original) Object.defineProperty(g, "localStorage", original);
  else delete g.localStorage;
});

const stub = (store: Record<string, string>) =>
  Object.defineProperty(g, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
  });

test("the preference round-trips and defaults to expanded", () => {
  const store: Record<string, string> = {};
  stub(store);
  expect(readSidebar()).toBe("expanded");
  writeSidebar("collapsed");
  expect(store[SIDEBAR_KEY]).toBe("collapsed");
  expect(readSidebar()).toBe("collapsed");
  store[SIDEBAR_KEY] = "garbage";
  expect(readSidebar()).toBe("expanded");
});

test("blocked storage neither throws nor changes the default", () => {
  Object.defineProperty(g, "localStorage", {
    configurable: true,
    get() { throw new DOMException("denied", "SecurityError"); },
  });
  expect(readSidebar()).toBe("expanded");
  expect(() => writeSidebar("collapsed")).not.toThrow();
});

test("host state separates down, stopped by the owner, other errors and healthy", () => {
  expect(hostState(new ManagersApiError("GET", "/x", 503, "no host", true), false)).toBe("down");
  expect(hostState(new ManagersApiError("GET", "/x", 503, "stopped", true, true), false)).toBe("stopped");
  expect(hostState(new Error("boom"), true)).toBe("error");
  expect(hostState(null, true)).toBe("up");
  expect(hostState(null, false)).toBe("checking");
});

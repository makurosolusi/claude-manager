import { afterEach, expect, test } from "bun:test";
import { INSIGHTS_KEY, loadInsightsOpen, saveInsightsOpen } from "../src/web/lib/tasks.insights.ts";

const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const use = (value: unknown) => Object.defineProperty(globalThis, "localStorage", { value, configurable: true });
afterEach(() => {
  if (before) Object.defineProperty(globalThis, "localStorage", before);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

test("insights are closed until opened, and the choice is remembered", () => {
  const kept = new Map<string, string>();
  use({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  expect(loadInsightsOpen()).toBe(false);
  saveInsightsOpen(true);
  expect(kept.get(INSIGHTS_KEY)).toBe("open");
  expect(loadInsightsOpen()).toBe(true);
  saveInsightsOpen(false);
  expect(loadInsightsOpen()).toBe(false);
});

test("blocked storage leaves them closed", () => {
  use({ getItem: () => { throw new Error("blocked"); } });
  expect(loadInsightsOpen()).toBe(false);
});

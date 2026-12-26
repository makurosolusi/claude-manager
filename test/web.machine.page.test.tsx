// The assembled Machine page: every block with data, read-only, and one source that fails.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { MachinePage } from "../src/web/pages/machine.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// Invented data only.
const GB = 1024 ** 3;
const answers: Record<string, unknown> = {
  "/api/machine/system": { platform: "darwin", cpus: 8, load: [1, 1, 1], sampledAt: "x", errors: [], mem: { totalBytes: 8 * GB, availableBytes: 3 * GB, pressure: "normal", swapUsedBytes: 0, swapTotalBytes: 0 }, disks: [{ mount: "/", roots: ["home"], totalBytes: 200 * GB, freeBytes: 80 * GB }] },
  "/api/machine/processes": { supported: true, procs: [] },
  "/api/machine/apps": { supported: true, availableBytes: 3 * GB, cap: 4, activitySince: "x", metric: "footprint", apps: [] },
  "/api/machine/usage": { status: "idle", scannedAt: "2026-12-26T00:00:00Z", tookMs: 1, totalBytes: GB, error: null, partialReason: null, projects: [],
    rows: [{ id: "debug-logs", group: "claude", label: "Debug logs", path_display: "~/.claude/debug", bytes: GB, files: 3, partial: false, cleanup: "debug-logs", note: null, reclaimBytes: GB, reclaimCount: 3 }] },
  "/api/machine/trash": { retentionDays: 7, totalBytes: 0, batches: [] },
  "/api/machine/history": { points: [], tidied: null },
};

const names = ["fetch", "location", "localStorage", "matchMedia"] as const;
let real: (readonly [string, PropertyDescriptor | undefined])[] = [];
let restore = (): void => undefined;
let root: Root | null = null;
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

beforeAll(() => {
  real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
  restore = installTinyDom();
  put("location", { protocol: "http:", host: "localhost", hostname: "localhost", hash: "#/machine" });
  // The route reads these from `window`, which is the tiny page's own object and shared with other files.
  Object.assign(window, { history: { state: null, replaceState: () => undefined } });
  put("localStorage",{ getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  put("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  delete (window as unknown as Record<string, unknown>).history;
  restore();
  for (const [name, d] of real) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
});

/** Draws the page against a fake server and returns its text. A path not in `served` answers 500. */
async function draw(write: boolean, served: Record<string, unknown>): Promise<string> {
  put("fetch", async (url: string) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/session") return Response.json({ write, token: write ? "t" : null }); // test-only token
    return path in served ? Response.json(served[path]) : Response.json({ error: "boom" }, { status: 500 });
  });
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<MachinePage />));
  await Bun.sleep(100);
  return box.textContent ?? "";
}

test("every block stands with its data and the main button is offered", async () => {
  const text = await draw(true, answers);
  for (const part of ["Worth doing", "Tidy up · 1.0 GB", "About 5.0 GB of 8.0 GB in use", "Everything else · 120.0 GB"]) expect(text).toContain(part);
});

test("read-only keeps the blocks and offers no tidy-up button", async () => {
  const text = await draw(false, answers);
  expect(text).toContain("Worth doing");
  expect(text).not.toContain("Tidy up · 1.0 GB");
});

test("one failed source says so in its own block and the others still show", async () => {
  const { "/api/machine/trash": _gone, ...rest } = answers;
  const text = await draw(true, rest);
  expect(text).toContain("Could not read the Trash");
  expect(text).toContain("About 5.0 GB of 8.0 GB in use");
  expect(text).toContain("Worth doing");
});

import { expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { UpdateDialog } from "../src/web/components/update.dialog.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetUpdateStore } from "../src/web/lib/update.client.ts";
import { AWAY_MS, writeLater } from "../src/web/lib/update.dialog.ts";
import { installTinyDom, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

test("Later pressed in another tab keeps this one closed until he has been away", async () => {
  const uninstall = [installTinyDom(), stubDialog()];
  const realNow = Date.now;
  const realFetch = globalThis.fetch;
  let skipped = 0;
  Date.now = () => realNow() + skipped;
  const kept = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes("/api/session")) return Response.json({ write: true, local: true, token: "t", version: "3.35.0" }); // test-only token
    if (String(url).includes("/api/update/run")) return Response.json({ run: null, supervised: true, openShells: 0 });
    return Response.json({ current: "3.35.0", latest: "3.36.0", newer: true, install: { ok: true } });
  }) as unknown as typeof fetch;
  let seen = () => {};
  const addListener = document.addEventListener;
  document.addEventListener = ((type: string, fn: () => void) => { if (type === "visibilitychange") seen = fn; }) as typeof document.addEventListener;
  const page = document as unknown as { visibilityState: string };
  const box = tinyBox();
  const root = createRoot(box);
  const shown = () => Array.from(box.childNodes).some((n) => n.nodeName === "DIALOG");
  const look = async (ms: number) => { await Bun.sleep(ms); flushSync(() => {}); };
  try {
    resetSession();
    resetUpdateStore();
    flushSync(() => root.render(<UpdateDialog />));
    writeLater("3.36.0", Date.now()); // the other tab, before this one's dialog was due
    await look(1300);
    skipped += 31 * 60_000;
    await look(1100);
    expect(shown()).toBe(false);

    page.visibilityState = "hidden";
    seen();
    skipped += AWAY_MS;
    page.visibilityState = "visible";
    seen();
    await look(1100);
    expect(shown()).toBe(true);
  } finally {
    flushSync(() => root.unmount());
    await Bun.sleep(20); // React's last scheduled work still needs the tiny page
    document.addEventListener = addListener;
    Date.now = realNow;
    globalThis.fetch = realFetch;
    resetSession();
    resetUpdateStore();
    delete (globalThis as { localStorage?: unknown }).localStorage;
    for (const u of uninstall.reverse()) u();
  }
}, 10_000);

import { StrictMode } from "react";
import { App } from "@/app.tsx";
import { preloadAt } from "@/app.routes.tsx";
import { gatedFetch } from "@/lib/device.gate.ts";
import { fill, firstDraw } from "@/lib/first.draw.ts";
import { startInstallApp } from "@/lib/install.app.ts";
import { startLang } from "@/lib/lang.use.ts";
import { holdingFetch, line } from "@/lib/line.ts";
import { createQueue, MAX_LOW_READS, MAX_READS } from "@/lib/net.queue.ts";
import { keepScroll } from "@/lib/scroll.keep.ts";
import { keepingFetch, readBoot, restoreView } from "@/lib/view.store.ts";
import { readTab, writeTab } from "@/lib/view.tab.ts";

/** The longest the first paint waits for the kept view. */
const RESTORE_MAX_MS = 100;
/** The longest it waits for the code of the page in the address. */
const CODE_MAX_MS = 1500;

// Every API call goes through window.fetch, so one wrapper sees the moment this device is removed. "/" with only a new hash would not reload, hence reload().
const queued = createQueue(window.fetch.bind(window), { max: MAX_READS, maxLow: MAX_LOW_READS });
// Outside the queue, so a read that waits for a lost line takes no turn.
const held = holdingFetch(queued, line);
const gated = gatedFetch(held, () => location.hash, (url) => (url === "/" ? location.reload() : location.replace(url)));
window.fetch = Object.assign(keepingFetch(gated), { preconnect: () => undefined });

startInstallApp();
startLang();

/** Until then only the plain background shows: never a page that empties and fills again. */
async function start(): Promise<void> {
  const code = preloadAt(location.hash).catch((err: unknown) => console.warn(`first draw: ${String(err)}`)); // the page itself says so and tries again
  const boot = readBoot();
  const copy = boot ? readTab(boot) : [];
  const view = boot ? restoreView(boot, RESTORE_MAX_MS) : [];
  fill(copy.length ? copy : await view);
  await firstDraw({ box: document.getElementById("root")!, page: <StrictMode><App /></StrictMode>, code, maxMs: CODE_MAX_MS, copied: copy.length > 0 });
}

window.addEventListener("pagehide", () => { writeTab(); keepScroll(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") writeTab(); });
void start();

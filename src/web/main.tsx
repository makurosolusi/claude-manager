import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app.tsx";
import { preloadAt } from "@/app.routes.tsx";
import { resetStore, seed, type Entry } from "@/lib/api.store.ts";
import { seedManagers } from "@/lib/managers.list.shared.ts";
import { seedSidebar } from "@/lib/workspace.sidebar.use.ts";
import { gatedFetch } from "@/lib/device.gate.ts";
import { startInstallApp } from "@/lib/install.app.ts";
import { startLang } from "@/lib/lang.use.ts";
import { createQueue, MAX_LOW_READS, MAX_READS } from "@/lib/net.queue.ts";
import { keepScroll } from "@/lib/scroll.keep.ts";
import { keepingFetch, readBoot, restoreView } from "@/lib/view.store.ts";
import { discardTab, readTab, writeTab } from "@/lib/view.tab.ts";

/** The longest the first paint waits for the kept view. */
const RESTORE_MAX_MS = 100;
/** The longest it waits for the code of the page in the address. */
const CODE_MAX_MS = 1500;

// Every API call goes through window.fetch, so one wrapper sees the moment this device is removed. "/" with only a new hash would not reload, hence reload().
const queued = createQueue(window.fetch.bind(window), { max: MAX_READS, maxLow: MAX_LOW_READS });
const gated = gatedFetch(queued,() => location.hash, (url) => (url === "/" ? location.reload() : location.replace(url)));
window.fetch = Object.assign(keepingFetch(gated), { preconnect: () => undefined });

startInstallApp();
startLang();

const fill = (entries: Entry[]) => seed(seedManagers(seedSidebar(entries)));

/** Until then only the plain background shows: never a page that empties and fills again. */
async function start(): Promise<void> {
  const code = preloadAt(location.hash).catch((err: unknown) => console.warn(`first draw: ${String(err)}`)); // the page itself says so and tries again
  const boot = readBoot();
  const copy = boot ? readTab(boot) : [];
  const view = boot ? restoreView(boot, RESTORE_MAX_MS) : [];
  fill(copy.length ? copy : await view);
  await Promise.race([code, new Promise((resolve) => setTimeout(resolve, CODE_MAX_MS))]);

  // A copy that breaks the page is thrown away and the page drawn once more without it; nothing else would end the crash.
  let mayRetry = copy.length > 0;
  const root = createRoot(document.getElementById("root")!, {
    onUncaughtError: (err) => {
      reportError(err);
      if (!mayRetry) return;
      mayRetry = false;
      discardTab();
      resetStore();
      fill([]);
      setTimeout(render, 0);
    },
  });
  const render = () => root.render(<StrictMode><App /></StrictMode>);
  render();
}

window.addEventListener("pagehide", () => { writeTab(); keepScroll(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") writeTab(); });
void start();

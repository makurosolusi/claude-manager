import { StrictMode } from "react";
import { App } from "@/app.tsx";
import { preloadAt } from "@/app.routes.tsx";
import { startFetch } from "@/lib/fetch.start.ts";
import { fill, firstDraw } from "@/lib/first.draw.ts";
import { startInstallApp } from "@/lib/install.app.ts";
import { startLang } from "@/lib/lang.use.ts";
import { keepScroll } from "@/lib/scroll.keep.ts";
import { keepingFetch, readBoot, restoreView } from "@/lib/view.store.ts";
import { readTab, writeTab } from "@/lib/view.tab.ts";

// The dashboard itself; main.tsx loads it for every address but a terminal's own window.

/** The longest the first paint waits for the kept view. */
const RESTORE_MAX_MS = 100;
/** The longest it waits for the code of the page in the address. */
const CODE_MAX_MS = 1500;

startFetch(keepingFetch);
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

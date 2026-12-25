import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app.tsx";
import { seed } from "@/lib/api.store.ts";
import { seedManagers } from "@/lib/managers.list.shared.ts";
import { seedSidebar } from "@/lib/workspace.sidebar.use.ts";
import { gatedFetch } from "@/lib/device.gate.ts";
import { startInstallApp } from "@/lib/install.app.ts";
import { startLang } from "@/lib/lang.use.ts";
import { createQueue, MAX_LOW_READS, MAX_READS } from "@/lib/net.queue.ts";
import { keepingFetch, readBoot, restoreView } from "@/lib/view.store.ts";

/** The longest the first paint waits for the kept view. */
const RESTORE_MAX_MS = 100;

// Every API call goes through window.fetch, so one wrapper sees the moment this device is removed. "/" with only a new hash would not reload, hence reload().
const queued = createQueue(window.fetch.bind(window), { max: MAX_READS, maxLow: MAX_LOW_READS });
const gated = gatedFetch(queued,() => location.hash, (url) => (url === "/" ? location.reload() : location.replace(url)));
window.fetch = Object.assign(keepingFetch(gated), { preconnect: () => undefined });

startInstallApp();
startLang();

const render = () =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

const boot = readBoot();
if (boot) void restoreView(boot, RESTORE_MAX_MS).then(seedSidebar).then(seedManagers).then(seed).finally(render);
else render();

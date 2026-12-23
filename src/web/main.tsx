import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app.tsx";
import { gatedFetch } from "@/lib/device.gate.ts";
import { startInstallApp } from "@/lib/install.app.ts";
import { startLang } from "@/lib/lang.use.ts";

// Every API call goes through window.fetch, so one wrapper sees the moment this device is removed. "/" with only a new hash would not reload, hence reload().
window.fetch = Object.assign(gatedFetch(window.fetch.bind(window), () => location.hash, (url) => (url === "/" ? location.reload() : location.replace(url))), { preconnect: () => undefined });

startInstallApp();
startLang();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

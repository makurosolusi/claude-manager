import { isTerminalWindow } from "@/lib/terminal.window.address.ts";

// Only chooses what the address shows, so a terminal's own window never loads the dashboard, nor the dashboard that window.
const terminal = isTerminalWindow(location.hash);

(terminal ? import("@/components/terminal.window.start.tsx") : import("@/app.start.tsx")).catch((err: unknown) => {
  console.error(`load the page: ${String(err)}`);
  // As if this script itself had not arrived: index.html says so and reloads.
  document.querySelector('script[type="module"]')?.dispatchEvent(new Event("error"));
});

// Another address typed into the same tab changes only the hash, and neither page can draw the other.
window.addEventListener("hashchange", () => { if (terminal || isTerminalWindow(location.hash)) location.reload(); });

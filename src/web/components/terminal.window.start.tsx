import { createRoot } from "react-dom/client";
import { TerminalWindow } from "@/components/terminal.window.tsx";
import { applyTheme, readTheme, THEME_STORAGE_KEY } from "@/components/theme.toggle.tsx";
import { startFetch } from "@/lib/fetch.start.ts";
import { LANG_KEY, LANG_PREVIEW_KEY, serverLang, startLang } from "@/lib/lang.use.ts";
import { readTerminalAddress } from "@/lib/terminal.window.address.ts";
import { holdTerminal, TERMINAL_CHANNEL } from "@/lib/terminal.window.ts";
import { apiJson } from "@/lib/workspace.files.ts";
import type { Lang } from "../../lang/lang.ts";

// The page of a terminal's own browser window. main.tsx starts it instead of the app, so nothing of the app runs here: no voice, no
// notices, no kept view, no install offer.

startFetch();
startLang();
// Another window of this browser wrote the theme or the language; `null`: it cleared everything.
window.addEventListener("storage", ({ key }) => {
  if (key === THEME_STORAGE_KEY || key === null) applyTheme(readTheme());
  if (key === LANG_KEY || key === LANG_PREVIEW_KEY || key === null) startLang();
});
// This browser may never have shown the dashboard, and then it knows no language yet.
apiJson<{ lang?: Lang }>("GET", "/api/meta").then((meta) => serverLang(meta.lang), (err: unknown) => console.warn(`terminal window: read the language: ${String(err)}`));

const address = readTerminalAddress(location.hash);
const held = address && holdTerminal(address, { locks: navigator.locks, channel: new BroadcastChannel(TERMINAL_CHANNEL), close: () => window.close(), front: () => window.focus() });
// No StrictMode: it would open the terminal twice.
createRoot(document.getElementById("root")!).render(<TerminalWindow of={address && held && { address, held }} />);

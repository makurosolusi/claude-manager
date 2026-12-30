import type * as Monaco from "@/components/workspace.monaco.ts";
import { words } from "../../lang/lang.ts";

/** The Monaco bundle served by src/server/monaco.assets.ts (MONACO_PREFIX); it is kept out of the dashboard bundle on purpose. */
const MONACO_JS = "/assets/monaco/workspace.monaco.js";
const MONACO_CSS = "/assets/monaco/workspace.monaco.css";
/** Where the browser has no `requestIdleCallback`, the warm-up waits this long instead. */
const WARM_DELAY_MS = 200;

const SAY = words(
  { failed: "The editor could not be loaded. Check your connection and try again." },
  { failed: "Editor gagal dimuat. Periksa koneksi Anda, lalu coba lagi." },
);

let loading: Promise<typeof Monaco> | null = null;
let failures = 0;
let loaded: typeof Monaco | null = null;

/** Resolves when the editor's stylesheet applies; one that fails is taken out, so that the next try asks for it again. */
function loadStyle(): Promise<void> {
  const found = document.querySelector<HTMLLinkElement>(`link[href="${MONACO_CSS}"]`);
  if (found?.sheet) return Promise.resolve();
  const link = found ?? Object.assign(document.createElement("link"), { rel: "stylesheet", href: MONACO_CSS });
  return new Promise((resolve, reject) => {
    link.addEventListener("load", () => resolve());
    link.addEventListener("error", () => { link.remove(); reject(new Error(`stylesheet ${MONACO_CSS} did not load`)); });
    if (!found) document.head.append(link);
  });
}

/** Loads the editor module and its stylesheet once; a failed load can be retried by calling again. */
export function loadMonaco(): Promise<typeof Monaco> {
  if (!loading) {
    // A variable URL: the bundler leaves it alone, and the browser fetches it from the server at run time.
    // A browser may keep a failed import() for the same address, so each try after a failure has its own.
    const url: string = failures ? `${MONACO_JS}?try=${failures + 1}` : MONACO_JS;
    loading = Promise.all([import(/* @vite-ignore */ url) as Promise<typeof Monaco>, loadStyle()]).then(([monaco]) => (loaded = monaco), (e: unknown) => {
      loading = null;
      failures++;
      throw new Error(SAY().failed, { cause: e });
    });
  }
  return loading;
}

/** The editor when it can be shown at once; null until then. */
export function loadedMonaco(): typeof Monaco | null {
  return loaded;
}

/** Fetches the editor ahead of the first file, when the page is idle; not on a connection that asks to save data. */
export function warmMonaco(): void {
  if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  // A failure is not the user's concern here: opening a file loads again and says so.
  const run = () => void loadMonaco().catch((e: unknown) => console.debug("editor warm-up failed", e));
  if (window.requestIdleCallback) window.requestIdleCallback(run);
  else setTimeout(run, WARM_DELAY_MS);
}

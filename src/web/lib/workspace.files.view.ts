import { words } from "../../lang/lang.ts";
import { hostOpen } from "./chat.paths.lookup.ts";
import { absolutePathOf, browserTypeOf } from "./workspace.files.menu.ts";
import { fetchRaw, whyFailed, type TreeItem } from "./workspace.files.ts";

const SAY = words(
  {
    notShowable: (name: string) => `${name} can't be shown in a browser tab.`,
    blocked: "The browser blocked the new tab. Allow pop-ups for this page and try again.",
    notOpened: (name: string, why: string) => `Could not open ${name}: ${why}`,
  },
  {
    notShowable: (name) => `${name} tidak bisa ditampilkan di tab browser.`,
    blocked: "Browser memblokir tab baru. Izinkan pop-up untuk halaman ini, lalu coba lagi.",
    notOpened: (name, why) => `Gagal membuka ${name}: ${why}`,
  },
);

/** Shows a file in a new browser tab (images, PDF) through the token-guarded raw route; resolves to a reason when it could not. The tab is opened
 *  first, inside the click, so the popup blocker lets it through while the bytes are still loading. */
export async function openInBrowser(root: string, item: Pick<TreeItem, "path" | "name">): Promise<string | null> {
  const type = browserTypeOf(item.name);
  if (!type) return SAY().notShowable(item.name);
  const tab = window.open("", "_blank");
  if (!tab) return SAY().blocked;
  try {
    const raw = await fetchRaw(root, item.path);
    // The raw route labels a PDF as a download; the tab needs its real type. Images keep the type the server sniffed.
    const blob = type === "pdf" ? new Blob([raw], { type: "application/pdf" }) : raw;
    tab.opener = null;
    tab.location.href = URL.createObjectURL(blob);
    return null;
  } catch (e) {
    tab.close();
    return SAY().notOpened(item.name, whyFailed(e));
  }
}

/** Reveals (file manager) or opens (default app) a project item on this computer; resolves to a reason when it did not. */
export const hostOpenItem = (root: string, item: Pick<TreeItem, "path">, action: "reveal" | "open"): Promise<string | null> => hostOpen(absolutePathOf(root, item.path), action);

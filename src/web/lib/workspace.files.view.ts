import { hostOpen } from "./chat.paths.lookup.ts";
import { absolutePathOf, browserTypeOf } from "./workspace.files.menu.ts";
import { fetchRaw, whyFailed, type TreeItem } from "./workspace.files.ts";

/** Shows a file in a new browser tab (images, PDF) through the token-guarded raw route; resolves to a reason when it could not. The tab is opened
 *  first, inside the click, so the popup blocker lets it through while the bytes are still loading. */
export async function openInBrowser(root: string, item: Pick<TreeItem, "path" | "name">): Promise<string | null> {
  const type = browserTypeOf(item.name);
  if (!type) return `${item.name} can't be shown in a browser tab.`;
  const tab = window.open("", "_blank");
  if (!tab) return "The browser blocked the new tab. Allow pop-ups for this page and try again.";
  try {
    const raw = await fetchRaw(root, item.path);
    // The raw route labels a PDF as a download; the tab needs its real type. Images keep the type the server sniffed.
    const blob = type === "pdf" ? new Blob([raw], { type: "application/pdf" }) : raw;
    tab.opener = null;
    tab.location.href = URL.createObjectURL(blob);
    return null;
  } catch (e) {
    tab.close();
    return `Could not open ${item.name}: ${whyFailed(e)}`;
  }
}

/** Reveals (file manager) or opens (default app) a project item on this computer; resolves to a reason when it did not. */
export const hostOpenItem = (root: string, item: Pick<TreeItem, "path">, action: "reveal" | "open"): Promise<string | null> => hostOpen(absolutePathOf(root, item.path), action);

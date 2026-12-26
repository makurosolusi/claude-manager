import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { resetStore, seed, type Entry } from "./api.store.ts";
import { seedManagers } from "./managers.list.shared.ts";
import { discardTab } from "./view.tab.ts";
import { seedSidebar } from "./workspace.sidebar.use.ts";

/** Puts what was kept where the page looks for it; an empty list takes it away again. */
export const fill = (entries: Entry[]): void => seed(seedManagers(seedSidebar(entries)));

interface First {
  box: HTMLElement;
  page: ReactNode;
  /** The code of the page in the address, waited for at most `maxMs`: without it the page would first draw empty. */
  code: Promise<unknown>;
  maxMs: number;
  /** The page starts from the copy of this tab. */
  copied: boolean;
}

/** Draws the page for the first time. A copy that breaks it is thrown away and the page drawn once more without it; nothing else would end the crash. */
export async function firstDraw({ box, page, code, maxMs, copied }: First): Promise<Root> {
  await Promise.race([code, new Promise((resolve) => setTimeout(resolve, maxMs))]);
  let mayRetry = copied;
  const root = createRoot(box, {
    onUncaughtError: (err) => {
      reportError(err);
      if (!mayRetry) return;
      mayRetry = false;
      discardTab();
      resetStore();
      fill([]);
      setTimeout(() => root.render(page), 0);
    },
  });
  root.render(page);
  return root;
}

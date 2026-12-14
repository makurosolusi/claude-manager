import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/** Renders `children` at the end of `document.body`, so a fixed panel never sits inside a page's stacking context; in place when server-rendered. */
export function Portal({ children }: { children: ReactNode }) {
  return typeof document === "undefined" ? <>{children}</> : createPortal(children, document.body);
}

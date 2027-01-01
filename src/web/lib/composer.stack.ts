import { onScreen } from "@/components/keep.tsx";

// Where the chat's bottom block stands: the companion avatar and its balloon keep off it.

/** The chat's whole bottom block (workspace.active.foot.tsx; the new chat's hint strip to composer, workspace.new.tsx): banners, strips, cards and the composer. The companion must not cover any of it. */
export const COMPOSER_STACK_SELECTOR = "[data-composer-stack]";
/** A note that hangs over the message box (VOICE_NOTE): placed absolutely, so the block's own rectangle leaves it out. */
export const ABOVE_BOX_SELECTOR = "[data-above-box]";

export interface StackBox { x: number; y: number; w: number; h: number }

/** The block in front and the notes over it, as one rectangle; a hidden chat page comes first in the document and would win a plain query. */
export function stackBox(): StackBox | null {
  const stack = [...document.querySelectorAll(COMPOSER_STACK_SELECTOR)].find(onScreen);
  const own = stack?.getBoundingClientRect();
  if (!stack || !own || !(own.width > 0)) return null;
  const all = [own, ...[...stack.querySelectorAll(ABOVE_BOX_SELECTOR)].map((n) => n.getBoundingClientRect()).filter((r) => r.width > 0)];
  const x = Math.min(...all.map((r) => r.left)), y = Math.min(...all.map((r) => r.top));
  return { x, y, w: Math.max(...all.map((r) => r.left + r.width)) - x, h: Math.max(...all.map((r) => r.top + r.height)) - y };
}

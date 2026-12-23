import type { ReactNode } from "react";
import { Portal } from "@/components/ui/portal.tsx";
import { Z } from "@/lib/layers.ts";

/**
 * Where a view opened from a chat (a helper's live view, the Work board) stands, so the message box stays in reach: `side` = its own
 * column beside the chat, `sheet` = over the conversation, above the message box (a phone, a narrow chat). Left out = over the page,
 * for a view without a message box (the terminal). It is not modal: the page around it stays usable.
 */
export type ViewPlace = "side" | "sheet";

const BOX = "flex flex-col bg-background";
const PLACED: Record<ViewPlace, string> = {
  side: `${BOX} min-h-0 w-[min(400px,45%)] shrink-0 border-l`,
  sheet: `${BOX} absolute inset-0 ${Z.raised} border-b`,
};

export function SideView({ place, id, label, overlayWidth, children }: { place?: ViewPlace; id?: string; label: string; /** Width class over the page. */ overlayWidth: string; children: ReactNode }) {
  if (place) return <aside data-overlay data-place={place} id={id} aria-label={label} className={PLACED[place]}>{children}</aside>;
  return <Portal><aside data-overlay id={id} aria-label={label} className={`fixed inset-y-0 right-0 ${Z.overlay} ${BOX} ${overlayWidth} border-l shadow-xl`}>{children}</aside></Portal>;
}

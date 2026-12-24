import { X } from "lucide-react";
import type { NoteNotice } from "@/lib/notes.actions.use.ts";
import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words({ open: "Open", dismiss: "Dismiss" }, { open: "Buka", dismiss: "Tutup" });

/** The result of the last note action: a line, a link to what it made, and a close button. Announced to screen readers. */
export function NoteNoticeBar({ notice, onClose }: { notice: Pick<NoteNotice, "tone" | "text" | "href" | "linkText"> | null; onClose: () => void }) {
  if (!notice) return null;
  const danger = notice.tone === "danger";
  return (
    <div role={danger ? "alert" : "status"} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${danger ? "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg" : "border-tone-success-border bg-tone-success-bg text-tone-success-fg"}`}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{notice.text}{notice.href && <> <a href={notice.href} className="font-medium underline underline-offset-4">{notice.linkText ?? SAY().open}</a></>}</span>
      <Button size="icon-sm" variant="ghost" aria-label={SAY().dismiss}onClick={onClose}><X aria-hidden /></Button>
    </div>
  );
}

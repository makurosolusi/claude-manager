import { createPortal } from "react-dom";
import { BellRing } from "lucide-react";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { FloatPanel, HeaderBadge } from "@/components/workspace.float.shell.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { REMINDERS_FLOAT_SAY } from "@/lib/reminders.float.words.ts";
import { remindersMark, remindersWords } from "@/lib/workspace.floats.ts";
import { useFloatOpen } from "@/lib/workspace.floats.use.ts";

const TRIGGER_ID = "reminders-float-toggle";
const PANEL_ID = "reminders-float";

interface PanelProps { id: string; tick: number; changed: () => void; close: () => void }
/** The window's code comes when it is first opened; until then, and when the download fails, its frame says so. */
const RemindersPanel = lazyPage<PanelProps>("RemindersPanel", () => import("@/components/reminders.float.panel.tsx").then((m) => m.RemindersPanel), {
  fallback: ({ id, close }, problem) => {
    const t = REMINDERS_FLOAT_SAY();
    return (
      <FloatPanel id={id} icon={BellRing} label={t.title} fullHref={hashHref("/reminders")} close={close}>
        {problem ?? <p role="status" className="px-1 text-sm text-muted-foreground">{t.loading}</p>}
      </FloatPanel>
    );
  },
});

/** Header button plus the floating Reminders panel;the badge counts open reminders, amber when any is due. */
export function RemindersFloat({ badge, tick, refresh }: { badge: { open: number; due: number }; tick: number; refresh: () => void }) {
  const { open, toggle, close } = useFloatOpen("reminders", "R", TRIGGER_ID);
  return (
    <>
      <IconButton id={TRIGGER_ID} label={remindersWords(badge)} keyId="reminders" pressed={open} aria-expanded={open} aria-controls={PANEL_ID} onClick={toggle} className="relative max-sm:hidden">
        <BellRing aria-hidden className="size-4" /><HeaderBadge mark={remindersMark(badge)} />
      </IconButton>
      {open && createPortal(<RemindersPanel id={PANEL_ID} tick={tick} changed={refresh} close={close} />, document.body)}
    </>
  );
}

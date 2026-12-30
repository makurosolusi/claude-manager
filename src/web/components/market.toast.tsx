import type { Hired } from "@/components/market.hire.flow.tsx";
import { Toast } from "@/components/toaster.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { agentHref } from "@/lib/roles.view.ts";
import { SAY } from "@/lib/market.hire.words.ts";

/** Time a hire toast stays: long enough to reach its two links. */
const HIRED_TOAST_MS = 12_000;

/** Floating success toast after a hire, with "Open agent" and "Add to a division". */
export function HiredToast({ hired, onClose }: { hired: Hired | null; onClose: () => void }) {
  if (!hired) return null;
  const open = agentHref(hired.name);
  return (
    <Toast tone="success" onClose={onClose} autoDismissMs={HIRED_TOAST_MS}>
        <p className="font-medium">{SAY().hiredFrom(hired.name, hired.market)}</p>
        {hired.divisions.length > 0 && <p className="text-xs">{SAY().addedTo(hired.divisions.join(", "))}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {open && <a className={buttonVariants({ size: "xs", variant: "outline" })} href={open}>{SAY().openAgent}</a>}
          <a className={buttonVariants({ size: "xs", variant: "outline" })} href={hashHref("/divisions")}>{SAY().addToDivision}</a>
        </div>
    </Toast>
  );
}

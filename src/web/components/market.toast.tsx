import { CircleCheck } from "lucide-react";
import type { Hired } from "@/components/market.hire.flow.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { AGENT_LIVE_NOTE } from "@/lib/agent.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { agentHref } from "@/lib/roles.view.ts";

/** Time a hire toast stays: long enough to reach its two links. */
const HIRED_TOAST_MS = 12_000;
const LINK = "inline-flex min-h-9 items-center underline underline-offset-2 max-sm:min-h-11";

/** Floating success toast after a hire, with "Open agent" and "Add to a division". */
export function HiredToast({ hired, onClose }: { hired: Hired | null; onClose: () => void }) {
  if (!hired) return null;
  const open = agentHref(hired.name);
  return (
    <div className="fixed inset-x-4 bottom-4 z-50 sm:left-auto sm:w-96 [&>div]:bg-card [&>div]:shadow-lg">
      <NoticeBar tone="success" onClose={onClose} autoDismissMs={HIRED_TOAST_MS}>
        <p className="flex items-center gap-1.5 font-medium"><CircleCheck aria-hidden className="size-4" />Hired {hired.name} from {hired.market}</p>
        {hired.divisions.length > 0 && <p className="text-xs">Added to {hired.divisions.join(", ")}.</p>}
        <p className="text-xs opacity-80">{AGENT_LIVE_NOTE}</p>
        <p className="mt-1 flex flex-wrap gap-x-4">
          {open && <a className={LINK} href={open}>Open agent</a>}
          <a className={LINK} href={hashHref("/divisions")}>Add to a division</a>
        </p>
      </NoticeBar>
    </div>
  );
}

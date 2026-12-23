import { FOCUS } from "@/components/workspace.header.tsx";
import { plural } from "@/lib/format.ts";

const BTN = `inline-flex h-7 items-center rounded px-2 text-xs font-medium hover:bg-accent max-sm:h-11 ${FOCUS}`;

/** The offer made once a month (lib/workspace.sidebar.others.ts): take the leftover projects off the list. Nothing on disk changes. */
export function TidyOffer({ count, onHide, onLater }: { count: number; onHide: () => void; onLater: () => void }) {
  return (
    <div role="region" aria-label="Leftover projects" className="mx-1 mt-2 rounded-md border bg-card px-2 py-1.5 text-xs">
      <p>{plural(count, "temporary or removed project")} left over. Take them off the list? Their folders stay as they are.</p>
      <div className="mt-1 flex gap-1">
        <button type="button" onClick={onHide} className={`${BTN} text-primary`}>Take off the list</button>
        <button type="button" onClick={onLater} className={`${BTN} text-muted-foreground`}>Not now</button>
      </div>
    </div>
  );
}

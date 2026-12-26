import { FOCUS } from "@/components/workspace.header.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { region: "Leftover projects", offer: (n: number) => `${plural(n, "temporary or removed project")} left over. Take them off the list? Their folders stay as they are.`, take: "Take off the list", later: "Not now" },
  { region: "Proyek sisa", offer: (n) => `${fmtInt(n)} proyek sementara atau dikeluarkan masih tersisa. Keluarkan dari list? Foldernya tidak diubah.`, take: "Keluarkan", later: "Nanti" },
);

const BTN = `inline-flex h-7 items-center rounded px-2 text-xs font-medium hover:bg-accent max-sm:h-11 ${FOCUS}`;

/** The offer made once a month (lib/workspace.sidebar.others.ts): take the leftover projects off the list. Nothing on disk changes. */
export function TidyOffer({ count, onHide, onLater }: { count: number; onHide: () => void; onLater: () => void }) {
  return (
    <div role="region" aria-label={SAY().region} className="mx-1 mt-2 rounded-md bg-foreground/[0.05] px-2 py-1.5 text-xs">
      <p>{SAY().offer(count)}</p>
      <div className="mt-1 flex gap-1">
        <button type="button" onClick={onHide} className={`${BTN} text-primary`}>{SAY().take}</button>
        <button type="button" onClick={onLater} className={`${BTN} text-muted-foreground`}>{SAY().later}</button>
      </div>
    </div>
  );
}

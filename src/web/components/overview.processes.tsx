import { TriangleAlert } from "lucide-react";
import { useApi } from "@/lib/api.client.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { fmtMb } from "@/lib/machine.ts";
import type { MachineResponse } from "../../server/machine.api.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { line: (n: number, mem: string) => `${plural(n, "leftover process", "leftover processes")} still running, using ${mem}.`, review: "Review on Machine" },
  { line: (n, mem) => `${fmtInt(n)} proses sisa masih berjalan, memakai ${mem}.`, review: "Periksa di Machine" },
);

/** The banner's sentence, or null when there is nothing left over (other dashboards alone are not a warning). */
export function leftoverLine(data: Pick<MachineResponse, "supported" | "privacy" | "orphans" | "totals"> | undefined): string | null {
  if (!data?.supported || data.privacy) return null;
  const n = data.orphans.filter((o) => o.status === "leftover").length;
  return n ? SAY().line(n, fmtMb(data.totals.orphanRssMb)) : null;
}

/** One-line warning on Usage when processes were left behind; the list and the Stop buttons live on Machine. Renders nothing otherwise. */
export function ProcessesCard({ tick }: { tick: number }) {
  const { data } = useApi<MachineResponse>("/api/machine/processes", {}, tick);
  const line = leftoverLine(data);
  if (!line) return null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg">
      <TriangleAlert aria-hidden className="size-4 shrink-0" />
      <span className="flex-1">{line}</span>
      <a href="#/machine" className="inline-flex items-center rounded-sm font-medium underline underline-offset-2 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">{SAY().review}</a>
    </p>
  );
}

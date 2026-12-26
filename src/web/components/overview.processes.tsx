import { NoticeBar } from "@/components/notice.bar.tsx";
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
    <NoticeBar tone="warning" action={{ label: SAY().review, href: "#/machine" }}>{line}</NoticeBar>
  );
}

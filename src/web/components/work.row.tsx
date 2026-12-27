import { Activity, CircleAlert, CircleCheck, CircleHelp } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { WorkItem } from "../../work/work.types.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { plainSession, purposeWords, whyWords } from "@/lib/activity.sentence.ts";
import { fmtUsd } from "@/lib/format.ts";
import { FAMILY_LABEL, modelFamily } from "@/lib/model.tier.ts";
import { countsLine, type WorkRowItem } from "@/lib/work.client.ts";

const SAY = words(
  {
    helper: "Helper", manager: "Manager", chat: "Chat", lastActive: "Last active", failed: (n: number) => `${n} failed`, steps: "See steps",
    state: { running: "Running", ok: "Done", failed: "Failed", unknown: "Result unknown" }, times: (n: number) => `Happened ${n} times`, note: "Technical note",
    where: { dashboard: "Something in the dashboard did not work as it should.", host: "Something in the background app did not work as it should." },
  },
  {
    helper: "Helper", manager: "Manager", chat: "Chat", lastActive: "Terakhir aktif", failed: (n) => `${n} gagal`, steps: "Lihat langkah",
    state: { running: "Berjalan", ok: "Selesai", failed: "Gagal", unknown: "Hasil tidak diketahui" }, times: (n) => `Terjadi ${n} kali`, note: "Catatan teknis",
    where: { dashboard: "Ada yang tidak berjalan semestinya di dashboard.", host: "Ada yang tidak berjalan semestinya di aplikasi latar." },
  },
);

const STATE_ICON = { running: Activity, ok: CircleCheck, failed: CircleAlert, unknown: CircleHelp } as const;

const FACTS = "flex flex-wrap gap-x-3 text-xs text-muted-foreground [overflow-wrap:anywhere]";

/** Everything about one Work entry: a helper's or manager's day (with its steps), a background AI call, or a small problem. */
export function WorkDetails({ item, onOpen }: { item: WorkItem; onOpen: (row: WorkRowItem) => void }) {
  const t = SAY();
  if (item.kind === "problem") {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <span className="break-words">{t.where[item.where]}</span>
        {item.times > 1 && <span className="text-xs text-muted-foreground">{t.times(item.times)}</span>}
        <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t.note}: {item.text}</span>
      </div>
    );
  }
  const cost = item.costUsd === null ? null : <span className="tabular-nums">{fmtUsd(item.costUsd)}</span>;
  if (item.kind === "model") {
    return (
      <div className="flex flex-col items-start gap-1 text-sm">
        <ToneBadge icon={STATE_ICON[item.state]}>{t.state[item.state]}</ToneBadge>
        <span className="break-words">{purposeWords(item.purpose)}</span>
        <span className={FACTS}>
          {item.model && <span>{FAMILY_LABEL[modelFamily(item.model)]}</span>}
          {item.why && <span>{whyWords(item.why)}</span>}
          {cost}
        </span>
      </div>
    );
  }
  const role = item.agentId ? t.helper : plainSession(item) || !item.managerId ? t.chat : t.manager;
  return (
    <div className="flex flex-col items-start gap-1 text-sm">
      {item.title && <span className="[overflow-wrap:anywhere]">{item.title}</span>}
      <span className={FACTS}>
        <span>{role}</span>
        {item.task && <span>{item.task}</span>}
        {item.project && <span>{item.project}</span>}
        <span>{countsLine(item.counts)}</span>
        {!!item.failed && <span>{t.failed(item.failed)}</span>}
        {cost}
        <span>{t.lastActive} <RelativeTime iso={item.at} clock /></span>
      </span>
      <Button size="sm" variant="outline" className="max-sm:min-h-11" aria-label={`${t.steps}: ${item.title || role}`} onClick={() => onOpen(item)}>{t.steps}</Button>
    </div>
  );
}

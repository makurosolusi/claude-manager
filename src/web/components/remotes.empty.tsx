import { Server } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

/** The first-run screen: what a remote is and the three steps to add one, folded away once there are hosts to pick. */
export function RemotesEmpty({ onAdd, hasHosts = false }: { onAdd: () => void; hasHosts?: boolean }) {
  const t = REMOTES_SAY();
  const steps = <ol className="mx-auto flex max-w-xl list-decimal flex-col gap-1.5 py-2 pr-4 pl-10 text-sm text-muted-foreground">{t.steps.map((s) => <li key={s}>{s}</li>)}</ol>;
  return (
    <div className="flex flex-col gap-3">
      <EmptyState icon={Server} title={t.emptyTitle} line={t.emptyLine} action={{ label: t.emptyAdd, onClick: onAdd }} />
      {hasHosts ? <Fold title={t.needs} className="rounded-lg border bg-card">{steps}</Fold> : steps}
    </div>
  );
}

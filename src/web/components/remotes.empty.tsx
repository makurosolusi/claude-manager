import { Server } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

/** The first-run screen: what a remote is and the three steps to add one. */
export function RemotesEmpty({ onAdd }: { onAdd: () => void }) {
  const t = REMOTES_SAY();
  return (
    <div className="flex flex-col gap-3">
      <EmptyState icon={Server} title={t.emptyTitle} line={t.emptyLine} action={{ label: t.emptyAdd, onClick: onAdd }} />
      <ol className="mx-auto flex max-w-xl list-decimal flex-col gap-1.5 pl-6 text-sm text-muted-foreground">{t.steps.map((s) => <li key={s}>{s}</li>)}</ol>
    </div>
  );
}

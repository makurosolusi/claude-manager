// The pictures shared of a piece of work, kept with it: one section for a task's and a request's details.
import { ClipboardCheck } from "lucide-react";
import { Pager, usePager } from "@/components/pager.tsx";
import { ProofCard } from "@/components/proof.card.tsx";
import { Stamp } from "@/components/stamp.tsx";
import { cn } from "@/lib/cn.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";
import type { ProofList } from "../../proofs/proofs.types.ts";

const SAY = words(
  { proof: "Proof", none: "No picture was shared for this work.", step: (title: string) => `From the step: ${title}`, shared: "Shared", newest: (shown: number, total: number) => `The newest ${shown} of ${total} are here.` },
  { proof: "Bukti", shared: "Dibagikan", none: "Tidak ada gambar yang dibagikan untuk pekerjaan ini.", step: (title) => `Dari langkah: ${title}`, newest: (shown, total) => `Di sini ${shown} terbaru dari ${total}.` },
);

/** Proofs on one page: the newest and the one before it, to compare. */
const PAGE = 2;

/** `proofs` absent means the host does not say, so nothing does; `finished` (done or in review) is when an empty list is worth a line. */
export function ProofSection({ proofs, finished, hidePaths, className }: { proofs: ProofList | undefined; finished: boolean; hidePaths: boolean | undefined; className?: string }) {
  const { visible, pager } = usePager(proofs?.items ?? [], PAGE);
  if (!proofs) return null;
  const t = SAY();
  if (!proofs.items.length) return finished ? <p className={cn("text-sm text-muted-foreground", className)}>{t.none}</p> : null;
  return (
    <section aria-label={t.proof} className={cn("flex min-w-0 flex-col gap-2", className)}>
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><ClipboardCheck aria-hidden className="size-3.5 shrink-0" />{t.proof}</h3>
      <ul className="flex flex-col gap-3">
        {visible.map((p) => (
          <li key={p.cmProof} className="flex min-w-0 flex-col gap-1">
            <p className="text-xs break-words text-muted-foreground">
              {t.shared} <Stamp at={new Date(p.at).toISOString()} />
              {p.step && <> · {t.step(taskText(p.step, hidePaths))}</>}
            </p>
            <ProofCard proof={p} />
          </li>
        ))}
      </ul>
      <Pager {...pager} label={t.proof} />
      {proofs.total > proofs.items.length && <p className="text-xs text-muted-foreground">{t.newest(proofs.items.length, proofs.total)}</p>}
    </section>
  );
}

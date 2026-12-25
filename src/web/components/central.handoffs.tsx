import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { handoffState, type HandoffState } from "@/lib/central.overview.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { fmtRelative } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { STATUS_LABEL, STATUS_TONE } from "@/lib/tasks.view.ts";
import type { CentralHandoff } from "../../host/host.types.ts";
import { words } from "../../lang/lang.ts";

// The work Central handed out (#490), newest first as the answer gives it; a row opens that project's manager.

const SAY = words(
  {
    handed: "Handed out", none: "Nothing handed out yet. Ask Central to pass work to a project.", lastReport: "last report",
    state: { reported: "Reported", sent: "Sent", held: "Waiting to be sent" },
  },
  {
    handed: "Diserahkan", none: "Belum ada yang diserahkan. Minta Central meneruskan pekerjaan ke sebuah proyek.", lastReport: "laporan terakhir",
    state: { reported: "Sudah melapor", sent: "Terkirim", held: "Menunggu dikirim" },
  },
);

const OWN_TONE = { reported: "success", sent: "info", held: "neutral" } as const satisfies Record<string, ToneKey>;

function pillOf(state: HandoffState): { label: string; tone: ToneKey } {
  if (state === "reported" || state === "sent" || state === "held") return { label: SAY().state[state], tone: OWN_TONE[state] };
  return { label: STATUS_LABEL()[state], tone: STATUS_TONE[state] };
}

export function CentralHandoffs({ handoffs, now, onNavigate }: { handoffs: readonly CentralHandoff[]; now: number; onNavigate: () => void }) {
  const t = SAY();
  const { visible, pager } = usePager(handoffs, SHOW_MORE_WIDGET);
  const ago = (at: number) => fmtRelative(new Date(at).toISOString(), now);
  return (
    <section aria-label={t.handed} className="flex min-w-0 flex-col gap-1">
      <h2 className="px-2 text-sm font-semibold">{t.handed}</h2>
      {handoffs.length === 0 && <p className="px-2 text-xs text-muted-foreground">{t.none}</p>}
      <ul className="flex min-w-0 flex-col divide-y">
        {visible.map((h) => (
          <li key={h.id} className="min-w-0">
            <a href={hashHref("/workspace", { chat: h.managerId })} onClick={onNavigate} className="flex min-h-11 min-w-0 flex-col items-start gap-1 rounded-md px-2 py-2 focus-ring hover:bg-surface-hover">
              <span className="line-clamp-2 max-w-full text-sm [overflow-wrap:anywhere]">{h.text}</span>
              <span className="max-w-full truncate text-xs text-muted-foreground">{h.project} · {ago(h.at)}</span>
              <StatusPill status={{ key: "idle", act: null, ...pillOf(handoffState(h)) }} />
              {h.report && <span className="line-clamp-2 max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]">{t.lastReport}: {h.report.title} · {ago(h.report.at)}</span>}
            </a>
          </li>
        ))}
      </ul>
      <Pager {...pager} label={t.handed} className="px-2" />
    </section>
  );
}

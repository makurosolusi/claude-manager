import type { ReactElement } from "react";
import { Send, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { Act } from "@/lib/act.ts";
import { handoffState, type HandoffState } from "@/lib/central.overview.ts";
import { TASK_STATUS_ICON } from "@/lib/icon.map.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { STATUS_LABEL, STATUS_TONE } from "@/lib/tasks.view.ts";
import type { CentralHandoff } from "../../host/host.types.ts";
import { words } from "../../lang/lang.ts";

// The work Central handed out (#490), newest first as the answer gives it; a row opens that project's manager.

const SAY = words(
  {
    handed: "Handed out", lastReport: "last report",
    state: { reported: "Reported", sent: "Sent", held: "Waiting to be sent" },
  },
  {
    handed: "Diserahkan", lastReport: "laporan terakhir",
    state: { reported: "Sudah melapor", sent: "Terkirim", held: "Menunggu dikirim" },
  },
);

const OWN_TONE = { reported: "success", sent: "info", held: "neutral" } as const satisfies Record<string, ToneKey>;

/** Central's own states, at rest: `sent` waits for somebody else's answer. */
const OWN_ACT = { reported: "done", sent: "helpers", held: "paused" } as const satisfies Record<string, Act>;

function pillOf(state: HandoffState): { label: string; tone: ToneKey; mark: { icon: LucideIcon } | { lead: ReactElement } } {
  if (state === "reported" || state === "sent" || state === "held") return { label: SAY().state[state], tone: OWN_TONE[state], mark: { lead: <ActMark act={OWN_ACT[state]} size={12} still /> } };
  const task = { label: STATUS_LABEL()[state], tone: STATUS_TONE[state] };
  return { ...task, mark: state === "in_progress" ? { lead: <ActMark act="think" size={12} /> } : { icon: TASK_STATUS_ICON[state] } };
}

export function CentralHandoffs({ handoffs, onNavigate }: { handoffs: readonly CentralHandoff[]; onNavigate: () => void }) {
  const t = SAY();
  const { visible, pager } = usePager(handoffs, SHOW_MORE_WIDGET);
  if (!handoffs.length) return null;
  return (
    <section aria-label={t.handed} className="flex min-w-0 flex-col gap-1">
      <h2 className="flex items-center gap-1.5 px-2 text-sm font-semibold"><Send aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.handed}</h2>
      <ul className="flex min-w-0 flex-col gap-1">
        {visible.map((h) => {
          const pill = pillOf(handoffState(h));
          return (
          <li key={h.id} className="min-w-0">
            <a href={hashHref("/workspace", { chat: h.managerId })} onClick={onNavigate} className="flex min-h-11 min-w-0 flex-col items-start gap-1 rounded-md px-2 py-2 focus-ring hover:bg-surface-hover">
              <span className="line-clamp-2 max-w-full text-sm [overflow-wrap:anywhere]">{h.text}</span>
              <span className="flex max-w-full items-baseline gap-1 text-xs text-muted-foreground"><ProjectName name={h.project} /><span className="shrink-0">· <RelativeTime iso={new Date(h.at).toISOString()} clock /></span></span>
              <ToneBadge tone={pill.tone} {...pill.mark}>{pill.label}</ToneBadge>
              {h.report && <span className="line-clamp-2 max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]">{t.lastReport}: {h.report.title}{" · "}<RelativeTime iso={new Date(h.report.at).toISOString()} clock /></span>}
            </a>
          </li>
          );
        })}
      </ul>
      <Pager {...pager} label={t.handed} className="px-2" />
    </section>
  );
}

import { useEffect, useState } from "react";
import { ChevronRight, MapPin } from "lucide-react";
import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { words } from "../../lang/lang.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { TemporaryLine } from "@/components/policy.request.card.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import { DetailList } from "@/components/detail.list.tsx";
import { PaginatedList } from "@/components/paginated.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { type AnswerRow, answerLabels, answerRows, answerText, notRecorded } from "@/lib/answer.detail.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { listApprovalHistory } from "@/lib/managers.client.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { usePolicy } from "@/lib/policy.use.ts";
import { useManagerName } from "@/lib/use.manager.name.ts";

const FOCUS = "focus-ring-inset";
const LINK = `inline-flex items-center rounded-sm text-sm underline underline-offset-4 max-sm:min-h-11 ${FOCUS}`;

const SAY = words(
  {
    openChat: "Open chat", copy: "Copy details", notYours: "not one of your agents", inEffect: "In effect", notInEffect: "Not in effect",
    failed: (why: string) => `Couldn't load answered approvals. ${why}`, none: "No answered items yet. Replies you send show here.", yours: "Your answers", noun: "answers",
  },
  {
    openChat: "Buka chat", copy: "Salin rincian", notYours: "bukan salah satu agent Anda", inEffect: "Berlaku", notInEffect: "Tidak berlaku",
    failed: (why) => `Tidak bisa memuat persetujuan yang sudah dijawab. ${why}`, none: "Belum ada yang dijawab. Balasan yang Anda kirim muncul di sini.", yours: "Jawaban Anda", noun: "jawaban",
  },
);

/** Your answer, where it applies and whether it still does. */
function Badges({ r }: { r: AnswerRow }) {
  return (
    <>
      <ToneBadge tone={r.answerTone}>{r.answer}</ToneBadge>
      <ToneBadge icon={MapPin}>{r.scope}</ToneBadge>
      {typeof r.effect.active === "boolean" && <ToneBadge tone={r.effect.active ? "success" : "neutral"}>{r.effect.active ? SAY().inEffect : SAY().notInEffect}</ToneBadge>}
    </>
  );
}

/**
 * The expanded part; mounted only when open, so a manager's name is fetched for the rows the owner looks at.
 * `full` = the row above does not show the request and the answer, so they are said here.
 */
export function AnswerDetails({ r, full = false }: { r: AnswerRow; full?: boolean }) {
  const chat = useManagerName(r.managerId);
  const readOnly = useWriteMode() === false;
  const labels = answerLabels();
  return (
    <div className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3 text-sm">
      {full && (
        <>
          <p className="break-words">{r.what}</p>
          <span className="flex flex-wrap items-center gap-1.5">
            <Badges r={r} />
            {r.who.why && <span className="text-xs text-muted-foreground">{SAY().notYours}</span>}
          </span>
        </>
      )}
      {r.partial && <p className="text-muted-foreground">{notRecorded()}</p>}
      <DetailList fields={[...r.fields, ...(chat ? [[labels.chat, chat] as const] : []), [labels.status, r.effect.text] as const]} mono={labels.mono} />
      {r.temporary && r.effect.active && <TemporaryLine temporary={r.temporary} readOnly={readOnly} />}
      <div className="flex flex-wrap items-center gap-3">
        {r.managerId && <a href={hashHref(`/managers/${encodeURIComponent(r.managerId)}`, {})} className={LINK}>{SAY().openChat}</a>}
        {r.effect.href && <a href={r.effect.href} className={LINK}>{r.effect.linkText}</a>}
        <CopyButton text={answerText(r)} label={SAY().copy} withLabel />
      </div>
    </div>
  );
}

/** One answer: who asked, what for, your answer, where it applies and whether it still does; expands to every field. */
export function AnswerItem({ r }: { r: AnswerRow }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <details className="group/row" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className={`flex cursor-pointer list-none flex-wrap items-start gap-x-3 gap-y-1 rounded-sm py-2.5 text-sm [&::-webkit-details-marker]:hidden ${FOCUS}`}>
          <ChevronRight aria-hidden className="mt-1.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-open/row:rotate-90" />
          <AgentAvatar role={r.who.face} size={28} decorative />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-baseline gap-x-1.5">
              <span className="font-medium">{r.who.name}</span>
              {r.who.why && <span className="text-xs text-muted-foreground">{SAY().notYours}</span>}
              {r.decidedBy && <span className="text-xs text-muted-foreground">{r.decidedBy}</span>}
            </span>
            <span className="break-words">{r.what}</span>
            <span className="flex flex-wrap items-center gap-1.5 pt-0.5"><Badges r={r} /></span>
          </span>
          <span className="shrink-0 pt-0.5 text-xs text-muted-foreground"><RelativeTime iso={r.at ?? null} /></span>
        </summary>
        {open && <div className="mb-3 ml-6 sm:ml-[3.25rem]"><AnswerDetails r={r} /></div>}
      </details>
    </li>
  );
}

/** Answers shown before Show more. */
const ANSWERS_PAGE = 20;

/** The answered rows (answered approvals plus answered policy requests), newest first; `error` is set when approvals fail to load. */
export function useAnswerRows(requests: readonly RequestView[], names: Record<string, string>, tick: number): { rows: AnswerRow[]; error: string | null } {
  const [approvals, setApprovals] = useState<Approval[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const policy = usePolicy(tick).data;
  useEffect(() => {
    listApprovalHistory().then((r) => setApprovals(r.items), (e: unknown) => setError((e as Error).message));
  }, [tick]);
  return { rows: answerRows(approvals ?? [], requests, names, policy), error: error === null ? null : SAY().failed(error) };
}

/** Logs › Your answers: the host's answered approvals and the answered policy requests, in plain words. */
export function AnswersLog({ requests, names, tick }: { requests: readonly RequestView[]; names: Record<string, string>; tick: number }) {
  const { rows, error } = useAnswerRows(requests, names, tick);
  return (
    <>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {!rows.length && !error && <p className="text-sm text-muted-foreground">{SAY().none}</p>}
      <ul aria-label={SAY().yours} className="flex flex-col divide-y">
        <PaginatedList items={rows} pageSize={ANSWERS_PAGE} noun={SAY().noun}inList render={(r) => <AnswerItem key={`${r.kind}:${r.id}`} r={r} />} />
      </ul>
    </>
  );
}

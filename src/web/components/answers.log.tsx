import { useEffect, useState } from "react";
import { Ban, Check, CircleAlert, CircleCheck, CircleHelp, CircleSlash, MapPin } from "lucide-react";
import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { words } from "../../lang/lang.ts";
import { TemporaryLine } from "@/components/policy.request.card.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import { DetailList } from "@/components/detail.list.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { type AnswerRow, answerLabels, answerRows, answerText, notRecorded } from "@/lib/answer.detail.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { isHostDownText } from "@/lib/host.down.ts";
import { listApprovalHistory } from "@/lib/managers.client.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { usePolicy } from "@/lib/policy.use.ts";
import { useManagerName } from "@/lib/use.manager.name.ts";

const ANSWER_ICON = { success: CircleCheck, danger: Ban, warning: CircleAlert, neutral: CircleHelp } as const;

const LINK = "focus-ring-inset inline-flex items-center rounded-sm text-sm underline underline-offset-4 max-sm:min-h-11";

const SAY = words(
  {
    openChat: "Open chat", copy: "Copy details", notYours: "not one of your agents", inEffect: "In effect", notInEffect: "Not in effect",
    failed: (why: string) => `Couldn't load answered approvals. ${why}`,
  },
  {
    openChat: "Buka chat", copy: "Salin rincian", notYours: "bukan salah satu agent Anda", inEffect: "Berlaku", notInEffect: "Tidak berlaku",
    failed: (why) => `Tidak bisa memuat persetujuan yang sudah dijawab. ${why}`,
  },
);

/** Your answer, where it applies and whether it still does. */
function Badges({ r }: { r: AnswerRow }) {
  return (
    <>
      <ToneBadge tone={r.answerTone} icon={ANSWER_ICON[r.answerTone]}>{r.answer}</ToneBadge>
      <ToneBadge icon={MapPin}>{r.scope}</ToneBadge>
      {typeof r.effect.active === "boolean" && <ToneBadge tone={r.effect.active ? "success" : "neutral"} icon={r.effect.active ? Check : CircleSlash}>{r.effect.active ? SAY().inEffect : SAY().notInEffect}</ToneBadge>}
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
    <div className="flex flex-col gap-3 rounded-md bg-foreground/[0.04] p-3 text-sm">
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

/** The answered rows (answered approvals plus answered policy requests), newest first; `error` is set when approvals fail to load, `loading` until they first answer. */
export function useAnswerRows(requests: readonly RequestView[], names: Record<string, string>, tick: number): { rows: AnswerRow[]; error: string | null; hostDown: boolean; loading: boolean } {
  const [approvals, setApprovals] = useState<Approval[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const policy = usePolicy(tick).data;
  useEffect(() => {
    listApprovalHistory().then((r) => { setApprovals(r.items); setError(null); }, (e: unknown) => setError((e as Error).message));
  }, [tick]);
  return { rows: answerRows(approvals ?? [], requests, names, policy), error: error === null ? null : SAY().failed(error), hostDown: isHostDownText(error), loading: approvals === null && error === null };
}

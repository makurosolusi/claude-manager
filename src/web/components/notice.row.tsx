import { Ban, CircleAlert, CircleCheck, Scale } from "lucide-react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { DetailList } from "@/components/detail.list.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { chatHref, detailFields, detailsText, type NoticeGroup, noticeWords, outcomeOf, ruleOf, whoOf } from "@/lib/notice.detail.ts";

const LINK = "focus-ring-inset inline-flex items-center rounded-sm text-sm underline underline-offset-4 max-sm:min-h-11";

/** The outcome, the rule behind it and how often in a row. */
function Badges({ group }: { group: NoticeGroup }) {
  const out = outcomeOf(group.row);
  return (
    <>
      <ToneBadge tone={out.tone} icon={out.tone === "success" ? CircleCheck : out.tone === "danger" ? Ban : CircleAlert}>{out.label}</ToneBadge>
      <ToneBadge icon={Scale}>{ruleOf(group.row.rule).chip}</ToneBadge>
      {group.count > 1 && <ToneBadge tone="info" icon={null}>{`×${group.count}`}</ToneBadge>}
    </>
  );
}

/** Everything recorded about one entry. `full` = the row above does not show the outcome and role, so they are said here. */
export function NoticeDetails({ group, full = false }: { group: NoticeGroup; full?: boolean }) {
  const r = group.row;
  const chat = chatHref(r);
  const t = noticeWords();
  const f = t.field;
  const role = whoOf(r).role;
  return (
    <div className="flex flex-col gap-3 rounded-md bg-foreground/[0.04] p-3 text-sm">
      {full && (
        <span className="flex flex-wrap items-center gap-1.5">
          <Badges group={group} />
          {role && <span className="text-xs text-muted-foreground">{role}</span>}
        </span>
      )}
      {!r.detail && <p className="text-muted-foreground">{t.notRecorded}</p>}
      <DetailList fields={[...detailFields(r), ...(group.count > 1 ? [[f.repeated, t.times(group.count)] as const] : [])]} mono={[f.target, f.command, f.chat, f.manager]} />
      <div className="flex flex-wrap items-center gap-3">
        {chat && <a href={chat} className={LINK}>{t.openChat}</a>}
        <CopyButton text={detailsText(r)} label={t.copy} withLabel />
      </div>
    </div>
  );
}

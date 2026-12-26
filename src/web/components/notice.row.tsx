import { ChevronRight, Scale } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { botIcon } from "@/lib/bot.persona.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { DetailList } from "@/components/detail.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { actionOf, chatHref, detailFields, detailsText, type NoticeGroup, noticeWords, outcomeOf, ruleOf, whoOf } from "@/lib/notice.detail.ts";

const FOCUS = "focus-ring-inset";
const LINK = `inline-flex items-center rounded-sm text-sm underline underline-offset-4 max-sm:min-h-11 ${FOCUS}`;

/** The outcome, the rule behind it and how often in a row. */
function Badges({ group }: { group: NoticeGroup }) {
  const out = outcomeOf(group.row);
  return (
    <>
      <ToneBadge tone={out.tone}>{out.label}</ToneBadge>
      <ToneBadge icon={Scale}>{ruleOf(group.row.rule).chip}</ToneBadge>
      {group.count > 1 && <ToneBadge tone="info">{`×${group.count}`}</ToneBadge>}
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
    <div className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3 text-sm">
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

/** One "What happened" row (or a run of identical ones, "×3"): who, the action, the outcome with its rule, and when; expands to every recorded field. */
export function NoticeRow({ group }: { group: NoticeGroup }) {
  const r = group.row;
  const who = whoOf(r);
  const a = actionOf(r);
  const t = noticeWords();
  return (
    <li>
      <details className="group/row">
        <summary className={`flex cursor-pointer list-none flex-wrap items-start gap-x-3 gap-y-1 rounded-sm py-2.5 text-sm [&::-webkit-details-marker]:hidden ${FOCUS}`}>
          <ChevronRight aria-hidden className="mt-1.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-open/row:rotate-90" />
          <AgentAvatar role={who.face} icon={botIcon(who.face)} manager={who.face === "manager"} size={28} decorative />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-baseline gap-x-1.5">
              <span className="font-medium">{who.name}</span>
              {who.role && <span className="text-xs text-muted-foreground">{who.role}</span>}
            </span>
            <span className="break-words">
              {a.verb}
              {a.object && <> <code className="rounded-sm bg-muted px-1 font-mono text-xs break-all">{a.object}</code></>}
              {a.project && <> {t.inProject} <span className="font-medium">{a.project}</span></>}
            </span>
            <span className="flex flex-wrap items-center gap-1.5 pt-0.5"><Badges group={group} /></span>
          </span>
          <span className="shrink-0 pt-0.5 text-xs text-muted-foreground"><RelativeTime iso={r.ts} /></span>
        </summary>
        <div className="mb-3 ml-6 sm:ml-[3.25rem]"><NoticeDetails group={group} /></div>
      </details>
    </li>
  );
}

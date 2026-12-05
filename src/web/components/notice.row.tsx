import { ChevronRight, Scale } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { botIcon } from "@/lib/bot.persona.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { DetailList } from "@/components/detail.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { actionOf, chatHref, detailFields, detailsText, NOT_RECORDED, type NoticeGroup, outcomeOf, ruleOf, whoOf } from "@/lib/notice.detail.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const LINK = `inline-flex items-center rounded-sm text-sm underline underline-offset-4 max-sm:min-h-11 ${FOCUS}`;

/** One "What happened" row (or a run of identical ones, "×3"): who, the action, the outcome with its rule, and when; expands to every recorded field. */
export function NoticeRow({ group }: { group: NoticeGroup }) {
  const r = group.row;
  const who = whoOf(r);
  const a = actionOf(r);
  const out = outcomeOf(r);
  const rule = ruleOf(r.rule);
  const chat = chatHref(r);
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
              {a.project && <> in <span className="font-medium">{a.project}</span></>}
            </span>
            <span className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <ToneBadge tone={out.tone}>{out.label}</ToneBadge>
              <ToneBadge icon={Scale}>{rule.chip}</ToneBadge>
              {group.count > 1 && <ToneBadge tone="info">{`×${group.count}`}</ToneBadge>}
            </span>
          </span>
          <span className="shrink-0 pt-0.5 text-xs text-muted-foreground"><RelativeTime iso={r.ts} /></span>
        </summary>
        <div className="mb-3 ml-6 flex flex-col gap-3 rounded-md border bg-muted/30 p-3 text-sm sm:ml-[3.25rem]">
          {!r.detail && <p className="text-muted-foreground">{NOT_RECORDED}</p>}
          <DetailList fields={[...detailFields(r), ...(group.count > 1 ? [["Repeated", `${group.count} times in a row`] as const] : [])]} mono={["Target", "Command", "Chat", "Manager"]} />
          <div className="flex flex-wrap items-center gap-3">
            {chat && <a href={chat} className={LINK}>Open chat</a>}
            <CopyButton text={detailsText(r)} label="Copy details" withLabel />
          </div>
        </div>
      </details>
    </li>
  );
}

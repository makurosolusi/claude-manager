import { useState, type ReactNode } from "react";
import { Ban, Check, Compass, Copy, Hand, History, ShieldCheck, Users, Wrench, type LucideIcon } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { NewMark, ReachChips } from "@/components/tools.chips.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import type { ToolCall, ToolRow, ToolUse } from "../../tools/tools.types.ts";
import { botName } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { copyText } from "@/lib/copy.text.ts";
import { fmtInt, fmtProject, fmtTime } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { isSkill, purposeOf, useLine, whoName, type UseMap } from "@/lib/tools.view.ts";
import { TOOLS_SAY } from "@/lib/tools.words.ts";

export interface ToolDetailProps {
  row: ToolRow;
  use: UseMap;
  useFailed: boolean;
  /** The last uses; undefined while they load. */
  calls: ToolCall[] | undefined;
  callsFailed: boolean;
  onRetryCalls: () => void;
  /** Privacy mode (or not known yet): project names stay hidden. */
  hideProjects: boolean;
  now: number;
}

export const Block = ({ title, icon: Icon, children }: { title: string; icon?: LucideIcon; children: ReactNode }) => (
  <section className="flex flex-col gap-2">
    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase">{Icon && <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}{title}</h3>
    {children}
  </section>
);

export function ExactName({ name }: { name: string }) {
  const say = TOOLS_SAY();
  const [said, setSaid] = useState("");
  const copy = () => copyText(name).then(() => setSaid(say.copied), (err: Error) => {
    console.warn(`copy tool name ${name}: ${err.message}`);
    setSaid(say.copyFailed(err.message));
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">{say.exactName}</span>
      <code className="min-w-0 rounded-md bg-muted px-2 py-1 font-mono text-xs break-all">{name}</code>
      <Button type="button" variant="outline" size="sm" onClick={() => void copy()}><Copy aria-hidden />{say.copy}</Button>
      <span role="status" className="text-xs text-muted-foreground">{said}</span>
    </div>
  );
}

const ACCESS: { id: ToolRow["roles"][number]["access"]; icon: LucideIcon; tone: keyof typeof TONE_CLASSES }[] = [
  { id: "yes", icon: Check, tone: "success" }, { id: "ask", icon: Hand, tone: "warning" }, { id: "no", icon: Ban, tone: "neutral" },
];

function MayUse({ roles }: { roles: ToolRow["roles"] }) {
  const say = TOOLS_SAY();
  return (
    <dl className="flex flex-col gap-2">
      {ACCESS.map(({ id, icon: Icon, tone }) => {
        const names = roles.filter((r) => r.access === id).map((r) => r.name);
        return (
          <div key={id} className="grid grid-cols-1 gap-1 min-[24rem]:grid-cols-[9rem_minmax(0,1fr)]">
            <dt className={cn("flex items-start gap-1.5 self-start text-sm font-medium", TONE_CLASSES[tone].text)}><Icon aria-hidden className="size-4 shrink-0" />{say.access[id]}</dt>
            <dd className="flex flex-wrap gap-1.5">
              {names.length === 0
                ? <span className="text-sm text-muted-foreground">{say.nobody}</span>
                : names.map((n) => (
                  <span key={n} className="inline-flex items-center gap-1.5 rounded-full bg-foreground/[0.06] py-0.5 pr-2.5 pl-0.5 text-xs">
                    <AgentAvatar role={n} size={20} decorative />{botName(n)}{botName(n) !== n && <span className="text-muted-foreground">{n}</span>}
                  </span>
                ))}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function Bars({ title, items }: { title: string; items: { key: string; label: ReactNode; n: number }[] }) {
  const max = Math.max(1, ...items.map((i) => i.n));
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="text-xs text-muted-foreground">{title}</h4>
      <ul className="flex flex-col gap-1.5">
        {items.map((i) => (
          <li key={i.key} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-2 text-sm">
            <span className="flex min-w-0 items-center gap-1.5 break-words">{i.label}</span>
            <span aria-hidden className="h-2 rounded-full bg-muted"><span className="block h-full rounded-full bg-tone-info" style={{ width: `${Math.max(3, (i.n / max) * 100)}%` }} /></span>
            <span className="text-right text-xs tabular-nums">{fmtInt(i.n)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function WhoUsed({ use, hideProjects }: { use: ToolUse; hideProjects: boolean }) {
  const say = TOOLS_SAY();
  return (
    <div className="flex flex-col gap-3">
      <Bars title={say.byAgent} items={use.byAgent.map((a) => ({ key: a.name, n: a.n, label: <><AgentAvatar role={whoName(a.name)} size={20} decorative />{botName(whoName(a.name))}</> }))} />
      {!hideProjects && <Bars title={say.byProject} items={use.byProject.map((p) => ({ key: p.name, n: p.n, label: fmtProject(p.name) }))} />}
    </div>
  );
}

function Recent({ calls, callsFailed, onRetryCalls, hideProjects, now }: Pick<ToolDetailProps, "calls" | "callsFailed" | "onRetryCalls" | "hideProjects" | "now">) {
  const say = TOOLS_SAY();
  if (callsFailed && !calls) return <p role="alert" className="text-sm">{say.recentFailed} <Button type="button" variant="outline" size="sm" onClick={onRetryCalls}>{say.retry}</Button></p>;
  if (!calls) return <p role="status" className="text-sm text-muted-foreground">{say.recentLoading}</p>;
  if (!calls.length) return <p className="text-sm text-muted-foreground">{say.recentNone}</p>;
  return (
    <ul className="flex flex-col gap-1 rounded-lg bg-foreground/[0.04]">
      {calls.map((c, n) => {
        const who = botName(whoName(c.agent));
        // The server blanks the session of a private project's call: nothing to open, and no project to name.
        const where = !c.session ? say.privateProject : !hideProjects && c.project ? fmtProject(c.project) : "";
        return (
          <li key={`${c.at}-${c.session}-${n}`} className="flex min-h-11 items-center gap-2 px-3 py-1">
            <AgentAvatar role={whoName(c.agent)} size={20} decorative />
            <span className="flex min-w-0 flex-1 flex-col text-sm">
              <span>{who}</span>
              <span className="text-xs break-words text-muted-foreground">{fmtTime(c.at, now)}{where && ` · ${where}`}</span>
            </span>
            {c.session && (
              <a href={hashHref(`/sessions/${encodeURIComponent(c.session)}`)} aria-label={say.openChatOf(who, fmtTime(c.at, now))}
                className="inline-flex min-h-11 shrink-0 items-center rounded-sm px-2 text-sm underline underline-offset-2 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
                {say.openChat}
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Everything about one tool, inside the side panel (full screen on a phone). */
export function ToolDetail(p: ToolDetailProps) {
  const say = TOOLS_SAY();
  const { row, use } = p;
  const used = use?.get(row.name);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 sm:px-6">
      <div className="flex flex-col gap-2">
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {row.isNew && <NewMark />}
          <span>{say.origins[row.origin]}{row.server ? `: ${row.server}` : ""}</span>
        </p>
        <ExactName name={row.name} />
      </div>
      <Block title={say.purpose} icon={Compass}><p className="text-sm break-words">{purposeOf(row)}</p></Block>
      <Block title={say.canDo} icon={Wrench}>
        <p className="text-sm">{row.reach ? row.reach.filter((r) => r !== "reads" || row.reach!.length === 1).map((r) => say.reachLines[r]).join(" ") : say.reachUnknownLine}</p>
        <ReachChips reach={row.reach} />
      </Block>
      <Block title={say.mayUse} icon={ShieldCheck}><MayUse roles={row.roles} /></Block>
      <Block title={say.whoUsed} icon={Users}>
        {isSkill(row) ? <p className="text-sm text-muted-foreground">{say.skillUseDetail}</p> : <>
          <p className="text-sm text-muted-foreground">{use ? useLine(use, row.name, p.now) : p.useFailed ? say.useFailed : "…"}</p>
          {used ? <WhoUsed use={used} hideProjects={p.hideProjects} /> : use && <p className="text-sm text-muted-foreground">{say.neverDetail}</p>}
        </>}
      </Block>
      {!isSkill(row) && <Block title={say.recent} icon={History}><Recent {...p} /></Block>}
      <div className="shrink-0 overflow-clip rounded-lg bg-foreground/[0.04]">
        <Fold title={say.told}>
          <div className="flex flex-col gap-3 p-4">
            {row.told ? <pre className="font-mono text-xs break-words whitespace-pre-wrap">{row.told}</pre> : <p className="text-sm text-muted-foreground">{say.noTold}</p>}
            {!isSkill(row) && <>
              <h4 className="text-xs text-muted-foreground">{say.inputs}</h4>
              {row.inputs?.length
                ? <ul className="flex flex-wrap gap-1.5">{row.inputs.map((i) => <li key={i}><code className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs break-all">{i}</code></li>)}</ul>
                : <p className="text-sm text-muted-foreground">{row.inputs ? say.noInputs : say.noTold}</p>}
            </>}
          </div>
        </Fold>
      </div>
    </div>
  );
}

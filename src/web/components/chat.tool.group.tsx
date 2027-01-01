import { useEffect, useState } from "react";
import { Check, ChevronRight, CircleAlert, Info } from "lucide-react";
import { ToolRow } from "@/components/manager.chat.tool.tsx";
import { ProofCard } from "@/components/proof.card.tsx";
import { parseProof, PROOF_TOOL } from "../../proofs/proofs.types.ts";
import { PICK_MARK, PICK_TOOL } from "../../needs/pick.types.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { TopicOpen } from "@/components/topic.tag.tsx";
import { onlyTopic, type CallTopics } from "@/lib/answer.topic.ts";
import { cn } from "@/lib/cn.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { groupSummary, workStepsLabel } from "@/lib/chat.tool.line.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { groupHolds, REVEAL_TOOL_EVENT } from "@/lib/shells.view.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";

const SAY = words(
  { done: "done", oneFailed: "1 failed", notes: (n: number) => plural(n, "note") },
  { done: "selesai", oneFailed: "1 gagal", notes: (n) => `${fmtInt(n)} catatan` },
);

/** A choice with pictures; its code comes only when one is in the chat. */
const PickCard = lazyPage("PickCard", () => import("@/components/pick.card.tsx").then((m) => m.PickCard), {
  fallback: (_, problem) => problem ?? <div aria-busy="true" className="h-48 rounded-xl bg-foreground/[0.04]" />,
});

const MAX_KINDS = 3;
/** The requests a row names; the rest are a number. */
const MAX_TOPICS = 2;

/** The still icons of the kinds of steps in a group, the most frequent first, then the first seen. */
function kindIcons(tools: readonly ToolCall[]) {
  const counts = new Map<ReturnType<typeof toolIcon>, number>();
  for (const t of tools) counts.set(toolIcon(t.name), (counts.get(toolIcon(t.name)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_KINDS).map(([icon]) => icon);
}

/**
 * Consecutive tool calls between the manager's messages as one quiet line: "3 work steps · 13s", collapsed by default.
 * The technical sentence ("Ran 4 commands, used brain_add") is its tooltip. While collapsed, running calls and the one that
 * ended the work in failure (`failedId`) stay visible under the line; other errors are only counted as grey notes. Opening
 * adds the rest in the same list (same keys), so a pinned row keeps its own open state. `live`: this group holds the turn's
 * newest step, whose row also stays when it ends, so the text below does not jump up and down between two steps. `about`: which
 * requests the steps are about; they stand beside the label, and nothing does when none is known.
 */
export function ToolGroup({ tools, hidePaths, defaultOpen = false, failedId, live = false, about }: { tools: ToolCall[]; about?: CallTopics; hidePaths?: boolean; defaultOpen?: boolean; failedId?: string; live?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  // A shell drawer's "show the call" asks the group holding the call to open, so its row exists to scroll to.
  useEffect(() => {
    const reveal = (e: Event) => { if (groupHolds(tools, (e as CustomEvent<string>).detail)) setOpen(true); };
    window.addEventListener(REVEAL_TOOL_EVENT, reveal);
    return () => window.removeEventListener(REVEAL_TOOL_EVENT, reveal);
  }, [tools]);
  if (tools.length === 0) return null;
  // A shared proof or a choice with pictures is for the owner to see, so its card stands under the line, folded or not.
  const cards = tools.map((t) => {
    if (t.name === PICK_TOOL && t.status === "done" && t.preview?.startsWith(`{"${PICK_MARK}":`)) return <PickCard key={t.id} raw={t.preview} />;
    const proof = t.name === PROOF_TOOL && t.status === "done" ? parseProof(t.preview) : null;
    return proof && <ProofCard key={proof.cmProof} proof={proof} topic={onlyTopic(about, t.id)} hidePaths={hidePaths} />;
  });
  // Opened on purpose (defaultOpen): one call is just its row.
  if (tools.length === 1 && defaultOpen) return <><ToolRow tool={tools[0]!} hidePaths={hidePaths} broke={tools[0]!.id === failedId} defaultOpen />{cards}</>;
  const s = groupSummary(tools);
  const broke = tools.some((t) => t.id === failedId && t.status === "error");
  const notes = s.failed - (broke ? 1 : 0);
  const shown = open ? tools : tools.filter((t) => t.status === "running" || (live && t === tools.at(-1)) || (broke && t.id === failedId));
  // A running call stands right under this line with its own moving picture and time: one sign, not two.
  // A failure has its picture in the "1 failed" badge.
  const Status = s.running > 0 || broke ? null
    : notes > 0 ? <Info aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    : <Check aria-label={SAY().done} className="size-3.5 shrink-0 text-tone-success-fg" />;
  const topics = about?.(tools.map((t) => t.id)) ?? [];
  const more = topics.slice(MAX_TOPICS);
  const toggle = () => setOpen((o) => !o);
  const chevron = <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />;
  const icons = (className?: string) => <span aria-hidden className={cn("flex shrink-0 items-center gap-1 text-muted-foreground", className)}>{kindIcons(tools).map((Icon, i) => <Icon key={i} className="size-3.5" />)}</span>;
  const ended = (
    <>
      {broke && <ToneBadge tone="danger" icon={CircleAlert}>{SAY().oneFailed}</ToneBadge>}
      {notes > 0 && <span className="shrink-0">{SAY().notes(notes)}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
        {s.ms !== null && s.running === 0 && <span>· {fmtSpan(s.ms)}</span>}
        {Status}
      </span>
    </>
  );
  return (
    <>
    <div className="min-w-0 overflow-hidden rounded-lg bg-foreground/[0.04]">
      {topics.length > 0 ? (
        // The button that opens the steps is stretched under the whole row; the requests are buttons of their own on top of it.
        <div className="relative flex min-h-8 w-full items-center gap-2 px-3 py-1 text-left text-xs text-muted-foreground hover:bg-surface-hover max-sm:min-h-11">
          <button type="button" aria-expanded={open} title={s.text} onClick={toggle} className="flex min-h-6 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap outline-hidden after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-solid focus-visible:after:outline-ring">
            {chevron}{icons("max-sm:hidden")}<span>{workStepsLabel(tools.length)}</span>
          </button>
          <span aria-hidden>·</span>
          {topics.slice(0, MAX_TOPICS).map((topic) => <span key={topic.id} data-topic={topic.id} className="flex max-w-max min-w-0 flex-1 select-none"><TopicOpen topic={topic} hidePaths={hidePaths} /></span>)}
          {more.length > 0 && <span title={more.map((topic) => taskText(topic.name, hidePaths)).join(", ")} onClick={toggle} className="relative shrink-0 cursor-pointer tabular-nums select-none">+{fmtInt(more.length)}</span>}
          {ended}
        </div>
      ) : (
        <button type="button" aria-expanded={open} title={s.text} onClick={toggle} className="flex min-h-8 w-full cursor-pointer items-center gap-2 px-3 py-1 text-left text-xs text-muted-foreground outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
          {chevron}{icons()}<span className="min-w-0 truncate">{workStepsLabel(tools.length)}</span>{ended}
        </button>
      )}
      {shown.length > 0 && <div className="flex flex-col gap-1 pb-1">{shown.map((t) => <ToolRow key={t.id} tool={t} hidePaths={hidePaths} broke={t.id === failedId} bare />)}</div>}
    </div>
    {cards}
    </>
  );
}

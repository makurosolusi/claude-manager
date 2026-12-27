import { useEffect, useState } from "react";
import { Check, ChevronRight, CircleAlert, Info } from "lucide-react";
import { ToolRow } from "@/components/manager.chat.tool.tsx";
import { ProofCard } from "@/components/proof.card.tsx";
import { parseProof, PROOF_TOOL } from "../../proofs/proofs.types.ts";
import { PICK_MARK, PICK_TOOL } from "../../needs/pick.types.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { groupSummary, workStepsLabel } from "@/lib/chat.tool.line.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { groupHolds, REVEAL_TOOL_EVENT } from "@/lib/shells.view.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";

const SAY = words(
  { failed: "failed", done: "done", oneFailed: "1 failed", notes: (n: number) => plural(n, "note") },
  { failed: "gagal", done: "selesai", oneFailed: "1 gagal", notes: (n) => `${fmtInt(n)} catatan` },
);

/** A choice with pictures; its code comes only when one is in the chat. */
const PickCard = lazyPage("PickCard", () => import("@/components/pick.card.tsx").then((m) => m.PickCard), {
  fallback: (_, problem) => problem ?? <div aria-busy="true" className="h-48 rounded-xl bg-foreground/[0.04]" />,
});

const MAX_KINDS = 3;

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
 * newest step, whose row also stays when it ends, so the text below does not jump up and down between two steps.
 */
export function ToolGroup({ tools, hidePaths, defaultOpen = false, failedId, live = false }: { tools: ToolCall[]; hidePaths?: boolean; defaultOpen?: boolean; failedId?: string; live?: boolean }) {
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
    return proof && <ProofCard key={proof.cmProof} proof={proof} />;
  });
  // Opened on purpose (defaultOpen): one call is just its row.
  if (tools.length === 1 && defaultOpen) return <><ToolRow tool={tools[0]!} hidePaths={hidePaths} broke={tools[0]!.id === failedId} defaultOpen />{cards}</>;
  const s = groupSummary(tools);
  const broke = tools.some((t) => t.id === failedId && t.status === "error");
  const notes = s.failed - (broke ? 1 : 0);
  const shown = open ? tools : tools.filter((t) => t.status === "running" || (live && t === tools.at(-1)) || (broke && t.id === failedId));
  // A running call stands right under this line with its own moving picture and time: one sign, not two.
  const Status = s.running > 0 ? null
    : broke ? <CircleAlert aria-label={SAY().failed} className="size-3.5 shrink-0 text-tone-danger-fg" />
    : notes > 0 ? <Info aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    : <Check aria-label={SAY().done} className="size-3.5 shrink-0 text-tone-success-fg" />;
  return (
    <>
    <div className="min-w-0 overflow-hidden rounded-lg bg-foreground/[0.04]">
      <button type="button" aria-expanded={open} title={s.text} onClick={() => setOpen((o) => !o)} className="flex min-h-8 w-full cursor-pointer items-center gap-2 px-3 py-1 text-left text-xs text-muted-foreground outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
        <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
        <span aria-hidden className="flex shrink-0 items-center gap-1 text-muted-foreground">{kindIcons(tools).map((Icon, i) => <Icon key={i} className="size-3.5" />)}</span>
        <span className="min-w-0 truncate">{workStepsLabel(tools.length)}</span>
        {broke && <ToneBadge tone="danger">{SAY().oneFailed}</ToneBadge>}
        {notes > 0 && <span className="shrink-0">{SAY().notes(notes)}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {s.ms !== null && s.running === 0 && <span>· {fmtSpan(s.ms)}</span>}
          {Status}
        </span>
      </button>
      {shown.length > 0 && <div className="flex flex-col gap-1 pb-1">{shown.map((t) => <ToolRow key={t.id} tool={t} hidePaths={hidePaths} broke={t.id === failedId} bare />)}</div>}
    </div>
    {cards}
    </>
  );
}

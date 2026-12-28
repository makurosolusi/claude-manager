import { CircleHelp, ClipboardCheck, KeyRound, ShieldCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { NeedRow } from "@/lib/overview.suggest.ts";

/** What an item of "Needs you" is: a problem, a sign-in, a plan, a permission, else a question to him. `ask`: a question the chat stands still for. */
export function needIcon({ item, ask }: Pick<NeedRow, "item" | "ask">): LucideIcon {
  if (item.tone === "danger" || item.kind === "budget") return TriangleAlert;
  if (item.kind === "browser") return KeyRound;
  if (item.kind === "desktop") return NAV_ICON.desktop;
  if (item.kind !== "approval" || ask || item.say?.code === "question-waits") return CircleHelp;
  return item.say?.code === "plan-waits" ? ClipboardCheck : ShieldCheck;
}

/** The item's kind in its tone, in the place of a status dot; `label` is what is spoken. */
export function NeedMark({ row, label, className }: { row: Pick<NeedRow, "item" | "ask">; label: string; className?: string }) {
  const Icon = needIcon(row);
  return (
    <span className={cn("inline-flex shrink-0", TONE_CLASSES[row.item.tone].text, className)}>
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

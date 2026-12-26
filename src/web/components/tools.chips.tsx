import { Brain, CalendarClock, CircleHelp, Eye, FileText, Globe, ListTodo, MessageSquare, Mic, MonitorSmartphone, PenLine, Send, ShieldCheck, Sparkles, SquareTerminal, TriangleAlert, Users, Wrench, type LucideIcon } from "lucide-react";
import type { Reach, ToolboxFacts } from "../../tools/tools.types.ts";
import { BOX_SAY } from "@/lib/tools.toolbox.words.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { reachChips, type ToolSection } from "@/lib/tools.view.ts";
import { TOOLS_SAY } from "@/lib/tools.words.ts";

const GROUP_ICON: Record<ToolSection["id"], LucideIcon> = {
  chat: MessageSquare, tasks: ListTodo, memory: Brain, files: FileText, commands: SquareTerminal, web: Globe, communication: Send, team: Users,
  schedule: CalendarClock, protection: ShieldCheck, devices: MonitorSmartphone, voice: Mic, skills: Sparkles, other: Wrench, undescribed: CircleHelp,
};

export const REACH_LOOK: Record<Reach, { icon: LucideIcon; tone: keyof typeof TONE_CLASSES }> = {
  reads: { icon: Eye, tone: "neutral" }, changes: { icon: PenLine, tone: "info" }, sends: { icon: Send, tone: "warning" }, permanent: { icon: TriangleAlert, tone: "danger" },
};

export function GroupIcon({ group, className }: { group: ToolSection["id"]; className?: string }) {
  const Icon = GROUP_ICON[group];
  return <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground", className)}><Icon className="size-4" /></span>;
}

const CHIP = "inline-flex items-center gap-1 rounded-full bg-foreground/[0.06] px-2 py-0.5 text-xs font-medium whitespace-nowrap";

/** What a tool can touch, each chip with an icon and a word, so colour is never the only sign. */
export function ReachChips({ reach, className }: { reach: Reach[] | null; className?: string }) {
  const say = TOOLS_SAY();
  const chips = reachChips(reach);
  return (
    <span className={cn("flex flex-wrap gap-1", className)}>
      {chips === null
        ? <span className={cn(CHIP, "border-dashed text-muted-foreground")}><CircleHelp aria-hidden className="size-3" />{say.reachUnknown}</span>
        : !chips.length
        ? <span className={cn(CHIP, TONE_CLASSES.neutral.badge)}>{BOX_SAY().nothing}</span>
        : chips.map((r) => {
          const { icon: Icon, tone } = REACH_LOOK[r];
          return <span key={r} className={cn(CHIP, TONE_CLASSES[tone].badge)}><Icon aria-hidden className="size-3" />{say.reachNames[r]}</span>;
        })}
    </span>
  );
}

/** Where a tool the agents made stands, or that it will not run. */
export function StateMark({ facts }: { facts: ToolboxFacts }) {
  const say = BOX_SAY();
  if (facts.problem) return <span className={cn(CHIP, TONE_CLASSES.danger.badge)}><TriangleAlert aria-hidden className="size-3" />{say.wontRun}</span>;
  return facts.state && <span className={cn(CHIP, TONE_CLASSES.neutral.badge)}>{say.states[facts.state]}</span>;
}

export function NewMark() {
  return <span className={cn(CHIP, TONE_CLASSES.success.badge)}><Sparkles aria-hidden className="size-3" />{TOOLS_SAY().newMark}</span>;
}

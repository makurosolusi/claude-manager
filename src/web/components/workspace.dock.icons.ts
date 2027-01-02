// The icon of each Overview card, the same closed, open and enlarged. Apart, so no two card files import each other for it.
import { Activity, CalendarClock, CircleHelp, Clapperboard, ClipboardList, Cpu, Globe, GraduationCap, History, Images, ListChecks, NotebookPen, Plug, Send, SquareTerminal, Users, type LucideIcon } from "lucide-react";
import type { DockCardId } from "@/lib/workspace.layout.ts";

export const ICONS: Record<DockCardId, LucideIcon> = {
  video: Clapperboard, needs: CircleHelp, since: History, connection: Plug, machine: Cpu, work: ListChecks, requests: ClipboardList, now: Activity, coming: CalendarClock,
  terminal: SquareTerminal, people: Users, browser: Globe, files: Images, notes: NotebookPen, telegram: Send, learning: GraduationCap,
};

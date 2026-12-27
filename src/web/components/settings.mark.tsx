import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";

/** The picture before a plain-text state or cost (docs/plans/marks-everywhere.md). It sits in the line, so the line keeps its height; `small` for 12 px text. */
export const LineMark = ({ icon: Icon, small }: { icon: LucideIcon; small?: boolean }) => (
  <Icon aria-hidden className={cn("mr-1 inline shrink-0 align-[-2px]", small ? "size-3" : "size-3.5")} />
);

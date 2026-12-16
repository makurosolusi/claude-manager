import type { LucideIcon } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { InlineCode } from "@/components/inline.code.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";

/** The one call to action of an empty state: a link (`href`) or a button (`onClick`). */
export interface EmptyAction { label: string; href?: string; onClick?: () => void }

/** Props of the one empty state. */
export interface EmptyStateProps {
  /** Short heading ("No managers yet"). */
  title: string;
  /** One plain sentence on what fills this place, or what to do. */
  line?: string;
  /** A bot face (agent or role name) to show; wins over `icon`. */
  bot?: string;
  /** Icon when there is no bot. */
  icon?: LucideIcon;
  action?: EmptyAction;
  /** `compact` for inside a panel or table; `page` (default) for a whole page or tab. */
  size?: "page" | "compact";
  className?: string;
}

/** Empty state everywhere: a bot face or icon, a title, one line and at most one call to action. */
export function EmptyState({ title, line, bot, icon: Icon, action, size = "page", className }: EmptyStateProps) {
  const page = size === "page";
  return (
    <section aria-label={title} className={cn("flex flex-col items-center gap-2 text-center", page ? "rounded-lg border border-dashed px-6 py-10 sm:py-14" : "px-4 py-6", className)}>
      {bot ? <AgentAvatar role={bot} size={page ? 64 : 40} decorative />
        : Icon && <span aria-hidden className={cn("flex items-center justify-center rounded-full bg-muted text-muted-foreground", page ? "size-12" : "size-9")}><Icon className={page ? "size-6" : "size-4"} /></span>}
      <h2 className={cn("font-semibold text-foreground", page ? "mt-1 text-base" : "text-sm")}>{title}</h2>
      {line && <p className="max-w-prose text-[13px] text-muted-foreground"><InlineCode text={line} /></p>}
      {action && (action.href
        ? <a href={action.href} className={cn(buttonVariants({ size: "sm" }), "mt-2")}>{action.label}</a>
        : <Button type="button" size="sm" className="mt-2" onClick={action.onClick}>{action.label}</Button>)}
    </section>
  );
}

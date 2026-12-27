import type { LucideIcon } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { TAP, TAP_ROW, TAP_SPACE } from "@/components/card.actions.tsx";
import { InlineCode } from "@/components/inline.code.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { CHIP_FILL } from "@/lib/chip.style.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ examples: "Examples" }, { examples: "Contoh" });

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
  /** A second, quieter action (outline) next to `action`. */
  secondary?: EmptyAction;
  /** One-click example chips ("Remind me in 1h") that fill the place with a real item. */
  examples?: { label: string; onClick: () => void }[];
  /** `compact` for inside a panel or table; `page` (default) for a whole page or tab. */
  size?: "page" | "compact";
  className?: string;
}

/** One empty-state button: a link when it has `href`, else a button. */
function ActionButton({ action, page, variant, className }: { action: EmptyAction; page: boolean; variant?: "default" | "outline"; className?: string }) {
  const look = cn(!page && TAP, className);
  return action.href
    ? <a href={action.href} className={cn(buttonVariants({ size: page ? "sm" : "xs", variant }), look)}>{action.label}</a>
    : <Button type="button" size={page ? "sm" : "xs"} variant={variant} className={look} onClick={action.onClick}>{action.label}</Button>;
}

/** Empty state everywhere: a bot face or icon, a title, one line, a primary and optional secondary action, and example chips. */
export function EmptyState({ title, line, bot, icon: Icon, action, secondary, examples, size = "page", className }: EmptyStateProps) {
  const page = size === "page";
  const actions = secondary
    ? (
      <div className={cn("mt-2 flex flex-wrap items-center justify-center gap-2", !page && TAP_ROW)}>
        {action && <ActionButton page={page} action={action} />}
        <ActionButton page={page} action={secondary} variant="outline" />
      </div>
    )
    : action && <ActionButton page={page} action={action} className={cn("mt-2", !page && TAP_SPACE)} />;
  return (
    // A group, and its title a line: an empty place is no stop in a screen reader's lists of areas and headings.
    <div role="group" aria-label={title} className={cn("flex flex-col items-center gap-2 text-center", page ? "rounded-lg bg-foreground/[0.04] px-6 py-10 sm:py-14" : "px-4 py-6", className)}>
      {bot ? <AgentAvatar role={bot} manager={bot === "manager"} size={page ? 64 : 40} decorative />
        : Icon && <span aria-hidden className={cn("flex items-center justify-center rounded-full bg-muted text-muted-foreground", page ? "size-12" : "size-9")}><Icon className={page ? "size-6" : "size-4"} /></span>}
      <p className={cn("font-semibold text-foreground", page ? "mt-1 text-base" : "text-sm")}>{title}</p>
      {line && <p className="max-w-prose text-[13px] text-muted-foreground"><InlineCode text={line} /></p>}
      {actions}
      {examples && examples.length > 0 && (
        <ul aria-label={SAY().examples} className={cn("mt-1 flex max-w-full flex-wrap justify-center gap-1.5", !page && TAP_ROW)}>
          {examples.map((ex) => (
            <li key={ex.label} className="min-w-0">
              <button type="button" onClick={ex.onClick} className={cn("focus-ring inline-flex max-w-full items-center rounded-full text-meta text-muted-foreground hover:text-accent-foreground motion-safe:transition-colors motion-safe:duration-(--motion-press)", CHIP_FILL, page ? "px-3 py-1 max-sm:min-h-touch" : cn("px-2 py-0.5", TAP))}>
                {ex.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

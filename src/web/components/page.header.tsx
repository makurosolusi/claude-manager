import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Z } from "@/lib/layers.ts";

/** Props of the page header. */
export interface PageHeaderProps {
  title: string;
  /** Muted line under the title; say it once here, not again in the page. */
  description?: ReactNode;
  /** Buttons at the right of the title, on its row. */
  actions?: ReactNode;
  /** 16px muted icon before the title. */
  icon?: LucideIcon;
  /** The page's own row of views or links, rendered under the title and description, full width. */
  tabs?: ReactNode;
  /** Keep the header (and its tabs) at the top of the scrolling page. Off by default: it needs a scrolling ancestor. */
  sticky?: boolean;
}

/** Page title (h1) with an optional 16px muted icon and actions on one row, then a muted description line and a tab row. */
export function PageHeader({ title, description, actions, icon: Icon, tabs, sticky }: PageHeaderProps) {
  const head = (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <h1 className="flex min-w-0 items-center gap-2 text-title font-semibold text-foreground">
          {Icon && <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
          {title}
        </h1>
        {actions && <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">{actions}</div>}
      </div>
      {description && <p className="text-[13px] text-muted-foreground">{description}</p>}
    </div>
  );
  const body = tabs ? <div className="flex flex-col gap-3">{head}{tabs}</div> : head;
  return sticky ? <div className={`sticky top-0 ${Z.sticky} -mx-1 bg-background px-1 pb-3`}>{body}</div> : body;
}

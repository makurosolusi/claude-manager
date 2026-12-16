import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Tabs, tabStep, type TabItem } from "@/components/ui/tabs.tsx";
import { Z } from "@/lib/layers.ts";

export { tabStep };

/** Props of the page header. */
export interface PageHeaderProps {
  title: string;
  /** Muted line under the title; say it once here, not again in the page. */
  description?: ReactNode;
  /** Right-aligned buttons. */
  actions?: ReactNode;
  /** 16px muted icon before the title. */
  icon?: LucideIcon;
  /** The page's tab row (a `role=tablist`), rendered under the title and description, full width. */
  tabs?: ReactNode;
  /** Keep the header (and its tabs) at the top of the scrolling page. Off by default: it needs a scrolling ancestor. */
  sticky?: boolean;
}

/** Page title (h1) with an optional 16px muted icon, muted description line, right-aligned actions and a tab row under it. */
export function PageHeader({ title, description, actions, icon: Icon, tabs, sticky }: PageHeaderProps) {
  const head = (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-[-0.01em] text-foreground">
          {Icon && <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
          {title}
        </h1>
        {description && <p className="text-[13px] text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
  const body = tabs ? <div className="flex flex-col gap-3">{head}{tabs}</div> : head;
  return sticky ? <div className={`sticky top-0 ${Z.sticky} -mx-1 bg-background px-1 pb-3`}>{body}</div> : body;
}

/** One tab of a page. */
export type PageTab<T extends string = string> = Pick<TabItem<T>, "id" | "label" | "count">;

/** Props of a page's tab row. */
export interface PageTabsProps<T extends string> {
  tabs: readonly PageTab<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Name of the tab row ("Managers views"). */
  label: string;
  /** Id prefix: tab `${idBase}-tab-${id}`, panel `${idBase}-panel-${id}` (put that id on the panel). */
  idBase: string;
}

/**
 * Tab row for PageHeader `tabs`: the underline `Tabs`. Pair it with `useUrlPref` so the tab lives in the URL. The page must render
 * the selected panel with `id="${idBase}-panel-${id}"`, `role="tabpanel"` and `aria-labelledby="${idBase}-tab-${id}"`. Renders
 * nothing with no tabs.
 */
export function PageTabs<T extends string>({ tabs, ...rest }: PageTabsProps<T>) {
  return Tabs({ items: tabs, ...rest });
}

import type { KeyboardEvent, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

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
}

/** Page title (h1) with an optional 16px muted icon, muted description line, right-aligned actions and a tab row under it. */
export function PageHeader({ title, description, actions, icon: Icon, tabs }: PageHeaderProps) {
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
  if (!tabs) return head;
  return (
    <div className="flex flex-col gap-3">
      {head}
      <div className="-mx-1 overflow-x-auto px-1">{tabs}</div>
    </div>
  );
}

/** One tab of a page. */
export interface PageTab<T extends string = string> { id: T; label: string; count?: number }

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

/** Index a tab key moves to (wrapping), or -1 for other keys or no tabs. */
export function tabStep(key: string, at: number, count: number): number {
  if (count < 1) return -1;
  if (key === "ArrowRight") return (at + 1) % count;
  if (key === "ArrowLeft") return (at - 1 + count) % count;
  return key === "Home" ? 0 : key === "End" ? count - 1 : -1;
}

/**
 * Tab row for PageHeader `tabs`: underline style, 44px on phones, arrow keys / Home / End move and select. Pair it with `useUrlPref`
 * so the tab lives in the URL. The page must render the selected panel with `id="${idBase}-panel-${id}"`, `role="tabpanel"` and
 * `aria-labelledby="${idBase}-tab-${id}"`. Renders nothing with no tabs.
 */
export function PageTabs<T extends string>({ tabs, value, onChange, label, idBase }: PageTabsProps<T>) {
  if (!tabs.length) return null;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = tabStep(e.key, tabs.findIndex((t) => t.id === value), tabs.length);
    if (to < 0) return;
    e.preventDefault();
    onChange(tabs[to]!.id);
    document.getElementById(`${idBase}-tab-${tabs[to]!.id}`)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex border-b">
      {tabs.map((t) => (
        <button key={t.id} id={`${idBase}-tab-${t.id}`} type="button" role="tab" aria-selected={t.id === value} aria-controls={`${idBase}-panel-${t.id}`}
          tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}
          className={`-mb-px min-h-11 shrink-0 border-b-2 px-3 text-sm font-medium whitespace-nowrap outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9 ${t.id === value ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
          {t.label}
          {t.count !== undefined && <span className="ml-1.5 tabular-nums text-fg-subtle">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

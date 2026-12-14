import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";

/** Rows shown at first, and added per Show more, when the caller gives no `pageSize`. */
const DEFAULT_PAGE = 20;

/** Shows `pageSize` items and a "Showing N of M" line with Show more. With `more` and `hasMore` the list is fed by the server: Show more asks for the next page once the loaded items are all shown. `total` is the server's full count, shown instead of the loaded count. `noun` names the items ("rows"); `inList` makes the footer an `<li>`, for use inside a `<ul>`. */
export function PaginatedList<T>(p: { items: readonly T[]; pageSize?: number; render: (t: T) => ReactNode; more?: () => void; hasMore?: boolean; noun: string; inList?: boolean; total?: number }) {
  const size = p.pageSize ?? DEFAULT_PAGE;
  const [shown, setShown] = useState(size);
  const visible = p.items.slice(0, shown);
  const hiddenLeft = p.items.length > visible.length;
  const canMore = hiddenLeft || (p.hasMore === true && p.more !== undefined);
  const onMore = () => {
    setShown((n) => n + size);
    if (p.hasMore && p.items.length - visible.length <= size) p.more?.();
  };
  const Footer = p.inList ? "li" : "div";
  return (
    <>
      {visible.map((t) => p.render(t))}
      {canMore && (
        <Footer className="flex flex-wrap items-center gap-3 py-2">
          <p role="status" className="text-xs text-muted-foreground">Showing {visible.length} of {p.total ?? p.items.length}{p.total === undefined && p.hasMore ? "+" : ""} {p.noun}</p>
          <Button type="button" variant="outline" size="sm" onClick={onMore}>Show more</Button>
        </Footer>
      )}
    </>
  );
}

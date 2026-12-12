/** One page of a list plus where it sits in the whole. */
export interface Page<T> {
  items: T[];
  page: number;
  pages: number;
  total: number;
}

/** Number of pages for `total` items; an empty list still has one page. */
export function pageCount(total: number, size: number): number {
  return Math.max(1, Math.ceil(total / size));
}

/** Returns the 1-based page; out-of-range pages are clamped into range. */
export function paginate<T>(items: T[], page: number, size: number): Page<T> {
  const pages = pageCount(items.length, size);
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * size;
  return { items: items.slice(start, start + size), page: current, pages, total: items.length };
}

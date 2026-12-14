import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CollapsibleCard } from "../src/web/components/collapsible.card.tsx";
import { PaginatedList } from "../src/web/components/paginated.list.tsx";

const rows = (n: number) => Array.from({ length: n }, (_, i) => `row-${i}`);
const render = (items: string[], pageSize: number, extra: Partial<Parameters<typeof PaginatedList<string>>[0]> = {}) =>
  renderToStaticMarkup(<PaginatedList items={items} pageSize={pageSize} noun="rows" render={(t) => <p key={t}>{t}</p>} {...extra} />);

describe("PaginatedList", () => {
  test("shows one page, 'Showing N of M' and a Show more button", () => {
    const html = render(rows(30), 20);
    expect(html.match(/<p>row-/g)).toHaveLength(20);
    expect(html).toContain("Showing 20 of 30 rows");
    expect(html).toContain("Show more");
  });

  test("no footer when everything fits", () => {
    const html = render(rows(5), 20);
    expect(html.match(/<p>row-/g)).toHaveLength(5);
    expect(html).not.toContain("Show more");
  });

  test("a server-fed list offers Show more at the end of what is loaded, and says there may be more", () => {
    const html = render(rows(20), 20, { hasMore: true, more: () => {} });
    expect(html).toContain("Show more");
    expect(html).toContain("Showing 20 of 20+ rows");
  });

  test("total replaces the loaded count in the footer", () => {
    expect(render(rows(20), 20, { hasMore: true, more: () => {}, total: 135 })).toContain("Showing 20 of 135 rows");
  });

  test("inList makes the footer a list item", () => {
    expect(render(rows(30), 20, { inList: true })).toContain("<li ");
  });
});

describe("CollapsibleCard", () => {
  test("is closed by default: a button with aria-expanded=false controls a hidden body", () => {
    const html = renderToStaticMarkup(<CollapsibleCard id="t1" summary="Summary"><p>Body</p></CollapsibleCard>);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/aria-controls="([^"]+)"[\s\S]*id="\1"[^>]*hidden/);
  });

  test("defaultOpen opens it", () => {
    const html = renderToStaticMarkup(<CollapsibleCard id="t2" defaultOpen summary="Summary"><p>Body</p></CollapsibleCard>);
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toMatch(/<div[^>]* hidden/);
  });
});

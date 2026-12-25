import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SortSelect } from "../src/web/components/sessions.toolbar.menu.tsx";
import { TableToolbar } from "../src/web/components/table.toolbar.tsx";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("page adoption of the shared controls", () => {
  test("the sessions sort is the shared ChoiceMenu, named Sort, with a custom order kept when unknown", () => {
    const out = html(<SortSelect value="x:asc" options={[{ value: "a:desc", label: "Newest" }]} onChange={() => {}} />);
    expect(out).toContain('aria-label="Sort: Custom order"');
    expect(out).toContain('role="menuitemradio"');
    expect(out).toContain("Custom order");
    expect(out).toContain("Newest");
  });
  test("facet chips sit in a ScrollFade that scrolls sideways on phones only", async () => {
    // Source check: rendering a facet needs the filter menu's data; the class string is what matters here.
    const src = await Bun.file(new URL("../src/web/components/table.toolbar.tsx", import.meta.url)).text();
    expect(src).toMatch(/<ScrollFade className="[^"]*sm:overflow-visible/);
    expect(TableToolbar).toBeFunction();
  });
});

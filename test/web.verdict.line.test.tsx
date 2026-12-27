import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { VerdictLine } from "../src/web/components/verdict.line.tsx";

describe("verdict line", () => {
  test("card: a heading, a live status line and the action", () => {
    const html = renderToStaticMarkup(<VerdictLine size="card" level="bad" title="The disk is almost full" line="1 GB left" action={<button type="button">See the disk</button>} />);
    expect(html).toContain(">The disk is almost full</h2>");
    expect(html).toContain('role="status">1 GB left</p>');
    expect(html).toContain("text-tone-danger-fg");
    expect(html).toContain(">See the disk</button>");
  });
  test("while busy the looking mark takes the icon's place", () => {
    for (const size of ["card", "line"] as const) {
      const busy = renderToStaticMarkup(<VerdictLine size={size} level="good" title="All fine" line="" busy />);
      expect(busy).toContain('data-act="look"');
      expect(busy).not.toContain("lucide-circle-check");
      const done = renderToStaticMarkup(<VerdictLine size={size} level="good" title="All fine" line="" />);
      expect(done).toContain("lucide-circle-check");
      expect(done).not.toContain("data-act");
    }
  });
  test("line: no heading; only a warning or worse colours the title", () => {
    const warn = renderToStaticMarkup(<VerdictLine level="warn" title="Needs you" line="" />);
    expect(warn).not.toContain("<h2");
    expect(warn).toContain('class="font-medium text-tone-warning-fg">Needs you');
    expect(renderToStaticMarkup(<VerdictLine level="good" title="All fine" line="" />)).toContain('class="">All fine');
  });
});

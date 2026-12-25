import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentBanner } from "../src/web/components/agent.banner.tsx";
import { SAY as ROLES } from "../src/web/lib/roles.words.ts";
import { RANGE_LABEL, RANGES, type Range } from "../src/web/lib/range.ts";

describe("agents not-installed note", () => {
  test("shows the command as code, not between backticks", () => {
    const html = renderToStaticMarkup(<AgentBanner data={{ warnings: [], installed: false }} />);
    expect(html).toContain('written on <code class="font-mono">claude-manager install</code>.');
    expect(html).not.toContain("`");
  });
});

describe("roles range in the page subtitle", () => {
  test("has its own words for every range in both languages", () => {
    for (const range of Object.keys(RANGES) as Range[]) {
      expect(ROLES("en").ranges[range]).toBe(RANGE_LABEL[range]);
      expect(ROLES("id").ranges[range]).not.toBe(RANGE_LABEL[range]);
    }
  });
});

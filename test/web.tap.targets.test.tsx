import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentsTeamHeader } from "../src/web/components/agents.team.header.tsx";

// 44 px tap targets at 390 px wide (the phone breakpoint is max-sm).

test("the team header's manager link is at least 44 px wide and tall on phones", () => {
  const row = { name: "manager", kind: "preset", tier: "think", status: "active", scopes: [], usage: { cost_usd: 0, unpriced: 0 } } as never;
  const html = renderToStaticMarkup(<AgentsTeamHeader rows={[row]} />);
  expect(html).toMatch(/href="[^"]*agents\/manager"/);
  // The BotIdentity wrapper sizes its link on phones.
  expect(html).toContain("max-sm:[&amp;_a]:min-h-11");
  expect(html).toContain("max-sm:[&amp;_a]:min-w-11");
});

test("the 'Open managers' banner link is 44 px tall on phones", async () => {
  // StatusChips reads the live inbox hook, so the class is checked in the source of the chip.
  const src = await Bun.file(new URL("../src/web/components/shell.status.tsx", import.meta.url)).text();
  const link = src.match(/<a href="#\/managers" className=\{cn\(CHIP, "([^"]*)"/)?.[1] ?? "";
  expect(link).toContain("max-sm:h-11");
});

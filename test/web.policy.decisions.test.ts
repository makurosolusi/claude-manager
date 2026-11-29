import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DecisionFiltersBar, DecisionsTable, NO_DECISIONS } from "../src/web/components/policy.decisions.tsx";
import { DECISION_BADGE, managerLabel, riskFlags, type DecisionRecord } from "../src/web/lib/decisions.client.ts";
import { TONE_CLASSES } from "../src/web/lib/color.tokens.ts";

const rec = (over: Partial<DecisionRecord>): DecisionRecord => ({
  id: crypto.randomUUID(), at: "2026-11-29T08:00:00.000Z", project: "/work/acme/app", managerId: "1a2b3c4d-0000-0000-0000-000000000000", worker: "coder",
  summary: "bun run migrate", decision: "granted", reason: "the brief asks for the migration",
  riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" }, ...over,
});

test("empty state", () => {
  expect(renderToStaticMarkup(createElement(DecisionsTable, { items: [] }))).toContain(NO_DECISIONS);
});

test("each decision has a badge with text and its tone; the row shows who, what, why and risk", () => {
  const items = (Object.keys(DECISION_BADGE) as DecisionRecord["decision"][]).map((decision, i) => rec({ decision, worker: `w${i}` }));
  items.push(rec({ sessionId: "interactive", managerId: undefined, riskCheck: { reversible: false, outsideProject: true, touchesSecrets: true, risk: "high" } }));
  const html = renderToStaticMarkup(createElement(DecisionsTable, { items }));
  for (const [, b] of Object.entries(DECISION_BADGE)) {
    expect(html).toContain(b.label);
    expect(html).toContain(TONE_CLASSES[b.tone].badge.split(" ")[0]!);
  }
  expect(html).toContain("overflow-x-auto");
  expect(html).toContain("acme/app");
  expect(html).toContain("Manager 1a2b3c4d");
  expect(html).toContain("Main session");
  expect(html).toContain("bun run migrate");
  expect(html).toContain("the brief asks for the migration");
  expect(html).toContain("High risk");
  expect(html).toContain("can&#x27;t undo, outside project, secrets");
  expect(html).toMatch(/<time dateTime="2026-11-29T08:00:00.000Z" title="[^"]+"/);
});

test("labels and filters", () => {
  expect(DECISION_BADGE.granted.tone).toBe("success");
  expect(DECISION_BADGE.declined.tone).toBe("danger");
  expect(DECISION_BADGE["did-it-myself"].tone).toBe("neutral");
  expect(DECISION_BADGE["escalated-to-owner"].tone).toBe("warning");
  expect(managerLabel({ sessionId: "interactive" })).toBe("Main session");
  expect(riskFlags({ reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" })).toBe("");
  const html = renderToStaticMarkup(createElement(DecisionFiltersBar, { filters: { decision: "declined" }, projects: ["/work/acme/app"], onChange: () => {} }));
  expect(html).toContain('aria-label="Project"');
  expect(html).toContain('aria-label="Decision"');
  expect(html).toContain("All projects");
  expect(html).toContain("h-11");
});

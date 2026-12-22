import { expect, test } from "bun:test";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { NAV_GROUPS } from "../src/web/lib/shell.routes.ts";

const pages = (q: string) => mergeItems(q, [], []).filter((i) => i.group === "Pages");
const top = (q: string) => pages(q)[0];

test("every section and every tab is found by its own name", () => {
  for (const g of NAV_GROUPS) for (const i of g.items) {
    expect(pages(i.label).some((p) => p.label === i.label && p.href === `#${i.path}`)).toBe(true);
    for (const t of (i.tabs ?? []).filter((t) => !t.showWhen)) expect(pages(t.label).some((p) => p.label === t.label && p.href === `#${t.path}`)).toBe(true);
  }
});

test("a tab row hints its section", () => {
  expect(top("Agents")).toMatchObject({ label: "Agents", hint: "Team", href: "#/agents" });
  expect(top("Reminders")).toMatchObject({ hint: "Schedule" });
  expect(top("Telegram")).toMatchObject({ hint: "Inbox" });
});

test("a showWhen tab (Feedback) has no palette row of its own", () => {
  expect(pages("Feedback").some((p) => p.href === "#/feedback")).toBe(false);
});

test("a section row is found by its tab names", () => {
  for (const [q, label] of [["Divisions", "Team"], ["Jobs", "Schedule"], ["Contacts", "Inbox"], ["Memory", "Knowledge"], ["Remotes", "Devices"]] as const)
    expect(pages(q).map((p) => p.label)).toContain(label);
});

test("words for linking another computer lead to Contacts", () => {
  for (const q of ["connect device", "link device", "pair computer", "friend"]) expect([q, top(q)?.href]).toEqual([q, "#/contacts"]);
});

test("old names still find their page", () => {
  expect(top("logs")).toMatchObject({ label: "Activity", href: "#/logs" });
  expect(top("home")).toMatchObject({ label: "Workspace" });
  expect(top("analytics")?.href).toMatch(/^#\/analytics$/);
  for (const q of ["Market", "marketplace", "Hire"]) expect(pages(q)).toContainEqual(expect.objectContaining({ label: "Hire agents", hint: "Team", href: "#/market" }));
});

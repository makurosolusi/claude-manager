import { expect, test } from "bun:test";
import { setCurrentLang, type Lang } from "../src/lang/lang.ts";
import { NAV_ICON } from "../src/web/lib/icon.map.ts";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { NAV_GROUPS, SETTINGS_NAV } from "../src/web/lib/shell.routes.ts";

const pages = (q: string) => mergeItems(q, [], []).filter((i) => i.group === "Pages");
const top = (q: string) => pages(q)[0];

test("every section and every tab is found by its own name", () => {
  for (const g of NAV_GROUPS) for (const i of g.items) {
    expect(pages(i.label).some((p) => p.label === i.label && p.href === `#${i.path}`)).toBe(true);
    for (const t of i.tabs ?? []) expect(pages(t.label).some((p) => p.label === t.label && p.href === `#${t.path}`)).toBe(true);
  }
});

test("every page entry has its own icon, never the search fallback", () => {
  expect(pages("").filter((p) => !p.icon).map((p) => p.label)).toEqual([]);
  expect(top("what's new")?.icon).toBe(NAV_ICON.whatsnew);
});

test("every sidebar page is found by its English and its Indonesian name, in both languages", () => {
  const rows = () => [...NAV_GROUPS.flatMap((g) => g.items.flatMap((i) => [i, ...(i.tabs ?? [])])), SETTINGS_NAV].map((p) => ({ name: p.label, href: `#${p.path}` }));
  const names = (lang: Lang) => { setCurrentLang(lang); return rows(); };
  const all = [...names("en"), ...names("id")];
  try {
    for (const lang of ["en", "id"] as const) {
      const shown = names(lang);
      const missed = all.filter(({ name }, n) => {
        const { name: label, href } = shown[n % shown.length]!;
        return !pages(name).some((p) => p.label === label && p.href === href);
      });
      expect([lang, missed]).toEqual([lang, []]);
    }
  } finally {
    setCurrentLang("en");
  }
});

test("a tab row hints its section", () => {
  expect(top("Agents")).toMatchObject({ label: "Agents", hint: "Team", href: "#/agents" });
  expect(top("Reminders")).toMatchObject({ hint: "Schedule" });
});

test("the parts of the Inbox keep the names of the pages they were and open there; Feedback has no row of its own", () => {
  expect(top("Telegram")).toMatchObject({ label: "Telegram", hint: "Inbox", href: "#/inbox?c=telegram" });
  expect(top("Contacts")).toMatchObject({ label: "Contacts", hint: "Inbox", href: "#/inbox?people=1" });
  expect(pages("Messages")).toContainEqual(expect.objectContaining({ label: "Messages", hint: "Inbox", href: "#/inbox?show=needs" }));
  expect(pages("Feedback").some((p) => p.label === "Feedback")).toBe(false);
});

test("a section row is found by its tab names", () => {
  for (const [q, label] of [["Divisions", "Team"], ["Jobs", "Schedule"], ["Contacts", "Inbox"], ["Memory", "Knowledge"], ["Remotes", "Devices"]] as const)
    expect(pages(q).map((p) => p.label)).toContain(label);
});

test("words for linking another computer lead to People", () => {
  for (const q of ["connect device", "link device", "pair computer", "friend"]) expect([q, top(q)?.href]).toEqual([q, "#/inbox?people=1"]);
});

test("old names still find their page", () => {
  expect(top("logs")).toMatchObject({ label: "Activity", href: "#/logs" });
  expect(top("home")).toMatchObject({ label: "Workspace" });
  expect(top("analytics")?.href).toMatch(/^#\/analytics$/);
  for (const q of ["Market", "marketplace", "Hire"]) expect(pages(q)).toContainEqual(expect.objectContaining({ label: "Hire agents", hint: "Team", href: "#/market" }));
});

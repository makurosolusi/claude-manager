import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Send } from "lucide-react";
import { UpdateLine } from "../src/web/components/settings.about.tsx";
import { AdvancedFold, GenericSettingRow, LOCK_NOTES, READ_ONLY_NOTE, SettingGroup } from "../src/web/components/settings.generic.tsx";
import { SettingsNav } from "../src/web/components/settings.nav.tsx";
import type { PageProps } from "../src/web/lib/page.props.ts";
import { appliesNote, type ConfigRowView, draftOf, parseDraft } from "../src/web/lib/settings.client.ts";
import { ENTRIES, SECTIONS } from "../src/web/lib/settings.registry.ts";
import SettingsPage from "../src/web/pages/settings.page.tsx";

// test-only rows, shaped like GET /api/config
const row = (over: Partial<ConfigRowView>): ConfigRowView => ({
  key: "hostMaxManagers", value: 4, default: 4, type: "int", allowed: "1..16", summary: "Managers that may run at once", applies: "host restart",
  range: [1, 16], nullable: false, ownerOnly: false, ...over,
});
const entryOf = (id: string) => ENTRIES.find((e) => e.id === id)!;
const render = (r: ConfigRowView, write = true) =>
  renderToStaticMarkup(<GenericSettingRow entry={entryOf(r.key)} row={r} etag="e1" write={write} onSaved={() => {}} />);
const ctx = { since: "", range: "7d", dataVersion: 0, params: new URLSearchParams() } as unknown as PageProps;

describe("generic setting row", () => {
  test("int: number field with its range, the applies note and the entry anchor", () => {
    const html = render(row({}));
    expect(html).toContain('id="setting-hostMaxManagers"');
    expect(html).toContain('type="number"');
    expect(html).toContain('min="1"');
    expect(html).toContain('max="16"');
    expect(html).toContain("Applies after a host restart.");
    expect(html).not.toContain("Reset");
    expect(html).not.toContain('disabled=""');
  });
  test("Reset shows only when the value differs from the default", () => {
    expect(render(row({ value: 6 }))).toContain("Reset");
  });
  test("bool is a switch; enum a select of the server's values", () => {
    const b = render(row({ key: "brainMirrorToAutoMemory", type: "bool", value: true, default: false, range: undefined }));
    expect(b).toContain('role="switch"');
    expect(b).toContain("checked");
    const e = render(row({ key: "terminalInput", type: "text", value: "paired", default: "loopback", values: ["loopback", "paired"], range: undefined }));
    expect(e).toContain("<select");
    expect(e).toContain('<option value="paired" selected="">paired</option>');
  });
  test("list is a textarea, one item per line; nullable says None", () => {
    const html = render(row({ key: "notifyCommand", type: "list", value: null, default: null, nullable: true, range: undefined }));
    expect(html).toContain("<textarea");
    expect(html).toContain('placeholder="None"');
  });
  test("a read-only dashboard disables the control and says so", () => {
    const html = render(row({ value: 6 }), false);
    expect(html).toContain('disabled=""');
    expect(html).toContain(READ_ONLY_NOTE);
    expect(html).not.toContain("Reset");
  });
  test("a hidden value is never shown or editable, and says it holds a path", () => {
    const html = render(row({ key: "allowedHosts", type: "list", value: null, default: null, hidden: true, lock: "path", range: undefined }));
    expect(html).toContain('disabled=""');
    expect(html).toContain(LOCK_NOTES.path);
  });
  test("a plain switch with no lock is changeable and shows no note", () => {
    const html = render(row({ key: "managerApprovals", type: "bool", value: false, default: false, range: undefined, ownerOnly: true }));
    expect(html).not.toContain('disabled=""');
    for (const note of [...Object.values(LOCK_NOTES), READ_ONLY_NOTE]) expect(html).not.toContain(note);
  });
  test("each lock shows its own note, not the path note", () => {
    const toggle = { key: "managerApprovals", type: "bool", value: true, default: false, range: undefined, ownerOnly: true } as const;
    for (const lock of ["privacy", "this-computer"] as const) {
      const html = render(row({ ...toggle, lock }));
      expect(html).toContain('disabled=""');
      expect(html).toContain(LOCK_NOTES[lock]);
      expect(html).not.toContain(LOCK_NOTES.path);
    }
  });
});

describe("draft parsing", () => {
  const int = row({});
  test("numbers are checked against type and range", () => {
    expect(parseDraft(int, " 8 ")).toEqual({ value: 8 });
    expect(parseDraft(int, "2.5")).toEqual({ error: "Enter a whole number." });
    expect(parseDraft(int, "99")).toEqual({ error: "Enter a number from 1 to 16." });
    expect(parseDraft(int, "")).toEqual({ error: "Enter a value." });
    expect(parseDraft(row({ type: "number", range: undefined }), "2.5")).toEqual({ value: 2.5 });
  });
  test("lists split by line; empty is none when nullable", () => {
    const list = row({ type: "list", range: undefined });
    expect(parseDraft(list, "a\n\n b ")).toEqual({ value: ["a", "b"] });
    expect(parseDraft(list, "")).toEqual({ value: [] });
    expect(parseDraft({ ...list, nullable: true }, " ")).toEqual({ value: null });
    expect(draftOf({ type: "list", value: ["say", "hi"] })).toBe("say\nhi");
    expect(draftOf({ type: "int", value: null })).toBe("");
  });
  test("applies note", () => {
    expect(appliesNote("now")).toBeNull();
    expect(appliesNote("dashboard restart")).toBe("Applies after a dashboard restart.");
    expect(appliesNote("next start")).toBe("Applies after the next start.");
  });
});

describe("nav, about and page", () => {
  test("every section is a link; the active one has aria-current", () => {
    const html = renderToStaticMarkup(<SettingsNav active="budget" />);
    for (const s of SECTIONS) expect(html).toContain(`href="#/settings/${s.id}"`);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="#\/settings\/budget" aria-current="page"/);
    expect(html).toContain('aria-label="Search settings"');
  });
  test("update line: newer release with its link, up to date, or a failed check", () => {
    const newer = renderToStaticMarkup(<UpdateLine view={{ current: "3.12.2", latest: "3.13.0", newer: true, url: "https://example.test/r" }} />);
    expect(newer).toContain("3.13.0 is available");
    expect(newer).toContain('href="https://example.test/r"');
    expect(renderToStaticMarkup(<UpdateLine view={{ current: "3.12.2", latest: "3.12.2", newer: false, url: null }} />)).toContain("Up to date");
    expect(renderToStaticMarkup(<UpdateLine view={{ current: "3.12.2", latest: null, newer: false, url: null, error: "offline" }} />)).toContain("Couldn&#x27;t check");
  });
  test("an unknown section is not found; no section opens General", () => {
    expect(renderToStaticMarkup(<SettingsPage {...ctx} section="nope" />)).toContain("Page not found");
    const html = renderToStaticMarkup(<SettingsPage {...ctx} />);
    expect(html).toContain('href="#/settings/general" aria-current="page"');
    for (const id of ["theme", "privacy", "about"]) expect(html).toContain(`id="setting-${id}"`);
  });
  test("each section renders", () => {
    // Budget is left out: BudgetPage opens the managers socket from `location` while rendering, which a server render lacks.
    for (const s of SECTIONS.filter((x) => x.id !== "budget")) expect(renderToStaticMarkup(<SettingsPage {...ctx} section={s.id} />)).toContain(`href="#/settings/${s.id}" aria-current="page"`);
  });
  test("System renders the service on top, then Other devices", () => {
    const html = renderToStaticMarkup(<SettingsPage {...ctx} section="system" />);
    expect(html).toContain('id="setting-service"');
    expect(html.indexOf('id="setting-devices"')).toBeGreaterThan(html.indexOf('id="setting-service"'));
    expect(html).not.toContain("<details"); // no config loaded yet: no empty Advanced fold
  });
  test("Notifications has Telegram then Sounds; Language and Privacy & data groups sit in General", () => {
    const n = renderToStaticMarkup(<SettingsPage {...ctx} section="notifications" />);
    expect(n.indexOf('id="setting-telegram"')).toBeGreaterThan(-1);
    expect(n.indexOf('id="setting-telegram"')).toBeLessThan(n.indexOf(">Sounds</h2>"));
    expect(n).not.toContain('id="setting-nodes.escalateAfterMin"');
    expect(n).not.toContain('id="setting-voice"');
    expect(n).not.toContain('id="setting-speech-providers"');
    const v = renderToStaticMarkup(<SettingsPage {...ctx} section="voice" />);
    expect(v).toContain('id="setting-speech-providers"');
    expect(v).toContain('id="setting-voice"');
    expect(v).toContain("Talk to your managers");
    const g = renderToStaticMarkup(<SettingsPage {...ctx} />);
    for (const t of [">Language</h2>", ">Privacy &amp; data</h2>"]) expect(g).toContain(t);
    expect(g).toContain('id="setting-copy-select"');
  });
  test("a group's icon stands before its title; without one the heading is as before", () => {
    const withIcon = renderToStaticMarkup(<SettingGroup title="Telegram" icon={Send}><p /></SettingGroup>);
    expect(withIcon).toMatch(/<h2 [^>]*><svg [^>]*lucide-send[^>]*>.*<\/svg>Telegram<\/h2>/);
    expect(renderToStaticMarkup(<SettingGroup title="X"><p /></SettingGroup>)).toContain('<h2 class="px-1 text-[13px] font-medium text-muted-foreground">X</h2>');
  });
  test("Advanced is collapsed, and Keep going stays out until Autopilot is known to be on", () => {
    const html = renderToStaticMarkup(<AdvancedFold><p>rare</p></AdvancedFold>);
    expect(html).toContain("<details");
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).toContain(">Advanced</summary>");
    expect(renderToStaticMarkup(<SettingsPage {...ctx} section="managers" />)).not.toContain('id="setting-drive"');
  });
});

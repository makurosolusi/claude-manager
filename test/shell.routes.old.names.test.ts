import { expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { crumbs, NAV_GROUPS, SETTINGS_NAV } from "../src/web/lib/shell.routes.ts";

const hrefs = (q: string) => mergeItems(q, [], []).filter((i) => i.group === "Pages").map((i) => i.href);
const OLD: readonly [name: string, href: string][] = [
  ["Ruang kerja", "#/workspace"], ["Tugas", "#/tasks"], ["Permintaan saya", "#/requests"], ["Kotak masuk", "#/inbox"], ["Tim", "#/managers"], ["Agen", "#/agents"],
  ["Divisi", "#/divisions"], ["Alat", "#/tools"], ["Jadwal", "#/reminders"], ["Pengingat", "#/reminders"], ["Catatan", "#/notes"], ["Ingatan", "#/memory"],
  ["Aktivitas", "#/logs"], ["Pemakaian", "#/analytics"], ["Proyek", "#/projects"], ["Sesi", "#/sessions"], ["Perangkat", "#/machine"], ["Pengaturan", "#/settings"], ["Pasar", "#/market"],
];
const HANDS_FREE_OLD = ["Mouse & keyboard", "Mouse dan keyboard", "free hand", "bebas tangan"];

test("menu and tab names read the same in both languages, and the old Indonesian names still find their page", () => {
  const names = () => [...NAV_GROUPS.flatMap((g) => [g.label, ...g.items.flatMap((i) => [i.label, ...(i.tabs ?? []).map((t) => t.label)])]), SETTINGS_NAV.label];
  const english = names();
  try {
    setCurrentLang("id");
    // A feature's name, Hands-free, is the same in both.
    expect(english).toContain("Hands-free");
    expect(names()).toEqual(english);
    expect(crumbs("/nowhere")).toEqual([{ label: "Tidak ditemukan" }]);
    for (const lang of ["id", "en"] as const) {
      setCurrentLang(lang);
      expect([lang, OLD.filter(([name, href]) => !hrefs(name).includes(href))]).toEqual([lang, []]);
      expect([lang, HANDS_FREE_OLD.filter((name) => !hrefs(name).includes("#/desktop"))]).toEqual([lang, []]);
    }
  } finally {
    setCurrentLang("en");
  }
});

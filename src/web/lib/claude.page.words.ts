// The words of the frame of Settings › Claude Code (header, scope picker, lists), in both languages. Tab names stay English.
import { words } from "../../lang/lang.ts";

export const PAGE_SAY = words(
  {
    subtitle: "What Claude Code loads here, and where it comes from. Secrets are never shown.",
    userScope: "User (all projects)", sections: "Claude sections", scope: "Scope", manager: (name: string) => `${name} (manager)`,
    layersLabel: "Settings layers", managed: "Managed", user: "User", project: "Project", local: "Local",
    search: "Search", filterBySource: "Filter by source", all: "All", showMore: "Show more", showLess: "Show less", empty: "Nothing here yet.",
  },
  {
    subtitle: "Apa saja yang dimuat Claude Code di sini, dan dari mana asalnya. Rahasia tidak pernah ditampilkan.",
    userScope: "User (semua proyek)", sections: "Bagian Claude", scope: "Cakupan", manager: (name: string) => `${name} (manager)`,
    layersLabel: "Lapisan settings", managed: "Managed", user: "User", project: "Proyek", local: "Local",
    search: "Cari", filterBySource: "Saring menurut sumber", all: "Semua", showMore: "Selengkapnya", showLess: "Ringkas", empty: "Belum ada apa-apa di sini.",
  },
);

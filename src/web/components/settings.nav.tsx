import { useState } from "react";
import { Bell, Bot, Cpu, MessageSquare, MessageSquareWarning, Mic, Server, Shield, SlidersHorizontal, Sparkles, Store, Wallet, type LucideIcon } from "lucide-react";
import { SearchField } from "@/components/search.field.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { cn } from "@/lib/cn.ts";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";
import { REFOCUS_EVENT } from "@/lib/settings.routes.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { SECTIONS, searchSettings, sectionOf, type SectionId, type SettingEntry } from "@/lib/settings.registry.ts";
import { words } from "../../lang/lang.ts";

const ICON: Record<SectionId, LucideIcon> = {
  general: SlidersHorizontal, "claude-code": Sparkles, protection: Shield, budget: Wallet, models: Cpu, managers: Bot, notifications: Bell, messages: MessageSquare, voice: Mic, feedback: MessageSquareWarning, market: Store, system: Server,
};
const FOCUS = "focus-ring-inset";

const SAY = words(
  {
    search: "Search settings", sections: "Settings sections", matching: "Matching settings",
    none: (q: string) => `No setting matches “${q}”.`,
  },
  {
    search: "Cari pengaturan", sections: "Bagian Settings", matching: "Pengaturan yang cocok",
    none: (q) => `Tidak ada pengaturan yang cocok dengan “${q}”.`,
  },
);

const entryLink = (e: SettingEntry) => settingsHref(e.section, { focus: e.id });

interface Props {
  active: SectionId;
  /** Server rows, so search also matches keys and summaries. */
  rows?: readonly { key: string; summary: string; value?: unknown }[];
}

/** Settings search and section list: a left column on wide screens, a search field over a horizontal tab row on phones. */
export function SettingsNav({ active, rows }: Props) {
  const [q, setQ] = useState("");
  const { remotes } = useNavPresenceValue();
  const results = searchSettings(q, rows, remotes);
  const t = SAY();
  const go = (e: SettingEntry) => {
    setQ("");
    const to = entryLink(e);
    // Same address: no hashchange, so ask the page to scroll again.
    if (location.hash === to) window.dispatchEvent(new Event(REFOCUS_EVENT)); else location.hash = to;
  };
  return (
    <div className="flex min-w-0 flex-col gap-3 md:sticky md:top-16">
      <div role="search">
        <SearchField label={t.search} value={q} onChange={setQ} controls="settings-results" onEnter={() => { if (results[0]) go(results[0]); }} />
      </div>
      {q ? <Results q={q} results={results} onPick={go} /> : (
        <ScrollFade keep='[aria-current="page"]' keepKey={active} className="-mx-4 border-b px-4 md:mx-0 md:overflow-visible md:border-0 md:px-0">
        <nav aria-label={t.sections} className="flex flex-wrap gap-x-1 md:flex-col md:gap-0.5">
          {SECTIONS.map((s) => {
            const Icon = ICON[s.id];
            const on = s.id === active;
            return (
              <a key={s.id} href={settingsHref(s.id)} aria-current={on ? "page" : undefined}
                className={cn(
                  "flex min-h-11 shrink-0 items-center gap-2 px-3 text-sm whitespace-nowrap md:min-h-hit md:rounded-md md:px-2.5",
                  "max-md:-mb-px max-md:border-b-2",
                  on ? "font-medium text-tone-info-fg max-md:border-tone-info-fg md:bg-tone-info-bg" : "text-muted-foreground hover:text-foreground max-md:border-transparent md:hover:bg-surface-hover/60",
                  FOCUS,
                )}>
                <Icon aria-hidden className="size-4 shrink-0" />{s.label}
              </a>
            );
          })}
        </nav>
        </ScrollFade>
      )}
    </div>
  );
}

function Results({ q, results, onPick }: { q: string; results: SettingEntry[]; onPick: (e: SettingEntry) => void }) {
  if (!results.length) return <p id="settings-results" role="status" className="px-1 text-sm text-muted-foreground">{SAY().none(q)}</p>;
  return (
    <ul id="settings-results" aria-label={SAY().matching} className="flex flex-col gap-0.5">
      {results.map((e) => (
        <li key={e.id}>
          <a href={entryLink(e)} onClick={(ev) => { ev.preventDefault(); onPick(e); }}
            className={cn("flex min-h-11 flex-col justify-center rounded-md px-2.5 py-1.5 hover:bg-surface-hover md:min-h-hit", FOCUS)}>
            <span className="text-sm text-foreground">{e.label}</span>
            <span className="text-xs text-muted-foreground">{sectionOf(e.section).label}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings.nav.tsx";
import { SettingsSection } from "@/components/settings.sections.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useConfig } from "@/lib/settings.client.ts";
import { ENTRIES, isSettingsSection } from "@/lib/settings.registry.ts";
import { REFOCUS_EVENT, settingsHref } from "@/lib/settings.routes.ts";
import { NotFoundPage } from "@/pages/not-found.page.tsx";

const FIND_FOR_MS = 3000;
const FIND_EVERY_MS = 100;
const FLASH_MS = 2000;

/** Scrolls to `setting-<focus>` and highlights it briefly. The entry may render only after its data loads, so it is looked for a few seconds. */
export function useFocusEntry(section: string, focus: string | null): void {
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const bump = () => setAgain((n) => n + 1);
    window.addEventListener(REFOCUS_EVENT, bump);
    return () => window.removeEventListener(REFOCUS_EVENT, bump);
  }, []);
  useEffect(() => {
    if (!focus) return;
    let flashTimer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    // ponytail: polls for the element; a MutationObserver if entries ever take longer than FIND_FOR_MS to appear.
    const finder = setInterval(() => {
      const el = document.getElementById(`setting-${focus}`);
      if (!el && Date.now() - started < FIND_FOR_MS) return;
      clearInterval(finder);
      if (!el) return;
      el.closest("details")?.setAttribute("open", ""); // a row inside a closed Advanced fold opens it
      el.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      el.dataset.flash = "";
      flashTimer = setTimeout(() => delete el.dataset.flash, FLASH_MS);
    }, FIND_EVERY_MS);
    return () => { clearInterval(finder); clearTimeout(flashTimer); };
  }, [section, focus, again]);
}

/** `#/settings/<section>?focus=<entry>`: every setting in one place, with search. No section opens General; an unknown one is not found. */
export default function SettingsPage({ section = "general", ...ctx }: PageProps & { section?: string }) {
  const [tick, setTick] = useState(0);
  const config = useConfig(ctx.dataVersion + tick);
  const write = useWriteStatus().status === "write";
  const focus = ctx.params.get("focus");
  const home = ENTRIES.find((e) => e.id === focus)?.section;
  // An old link (`managers?focus=telegram`) names an entry that now lives in another section: go there, params kept.
  const moved = home && home !== section ? `${settingsHref(home)}?${ctx.params}` : null;
  useEffect(() => { if (moved) location.replace(moved); }, [moved]);
  useFocusEntry(section, focus);
  if (!isSettingsSection(section)) return <NotFoundPage path={`/settings/${section}`} />;
  return (
    <div className="flex min-w-0 flex-col gap-4 md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:items-start md:gap-8">
      <SettingsNav active={section} rows={config.data?.settings} />
      <div key={section} className="flex min-w-0 max-w-3xl flex-col gap-6">
        <SettingsSection id={section} ctx={ctx} write={write}
          config={{ view: config.data, error: config.error, reload: () => setTick((t) => t + 1) }} />
      </div>
    </div>
  );
}

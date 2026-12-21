import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings.nav.tsx";
import { SettingsSection } from "@/components/settings.sections.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useConfig } from "@/lib/settings.client.ts";
import { focusSection, isSettingsSection } from "@/lib/settings.registry.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { NotFoundPage } from "@/pages/not-found.page.tsx";

/**
 * `#/settings/<section>?focus=<entry or spot>`: every setting in one place, with search. No section opens General; an unknown one is not found.
 * Scrolling to and ringing the `?focus=` target is app-wide (useFocusFromUrl in spotlight.ts); this page only sends an old link to the right section.
 */
export default function SettingsPage({ section = "general", ...ctx }: PageProps & { section?: string }) {
  const [tick, setTick] = useState(0);
  const config = useConfig(ctx.dataVersion + tick);
  const write = useWriteStatus().status === "write";
  const focus = ctx.params.get("focus");
  const home = focusSection(focus);
  // An old link (`managers?focus=telegram`) names an entry that now lives in another section: go there, params kept.
  const moved = home && home !== section ? `${settingsHref(home)}?${ctx.params}` : null;
  useEffect(() => { if (moved) location.replace(moved); }, [moved]);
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

// PLACEHOLDER (Task B): coder C's settings.page.tsx replaces this file at merge.
import { PageHeader } from "@/components/page.header.tsx";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";

/** `#/settings/<section>`: every setting in one place. */
export function SettingsPage({ section }: PageProps & { section: string }) {
  return <PageHeader icon={NAV_ICON.settings} title="Settings" description={`Section: ${section}`} />;
}

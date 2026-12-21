import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSection } from "../src/web/components/settings.sections.tsx";
import type { PageProps } from "../src/web/lib/page.props.ts";
import type { ConfigRowView, ConfigView } from "../src/web/lib/settings.client.ts";
import { ENTRIES, entryOnDashboard, SECTIONS } from "../src/web/lib/settings.registry.ts";

// Every Settings entry needs an element ⌘K and `?focus=<id>` can jump to (spotlight.ts: data-spot, then setting-<id>, then <id>).
const ctx = { since: "", range: "7d", dataVersion: 0, params: new URLSearchParams() } as unknown as PageProps;
// test-only rows, shaped like GET /api/config: one plain row per config key the registry names
const row = (key: string): ConfigRowView => ({
  key, value: 1, default: 1, type: "int", allowed: "", summary: key, applies: null, range: undefined, nullable: false, ownerOnly: false,
} as unknown as ConfigRowView);
const view: ConfigView = { settings: ENTRIES.flatMap((e) => (e.configKey ? [row(e.configKey)] : [])), etag: "e1", local: true };
const config = { view, error: undefined, reload: () => {} };
/** Entries a static render cannot show: their block waits for a fetch. Each renders through an anchored wrapper once loaded. */
const AFTER_FETCH: Record<string, string> = {
  managerApprovalGraceMin: "Protection › Advanced, shown after /api/policy loads (ConfigRows → SettingBlock)",
  logDetail: "Protection › Advanced, shown after /api/policy loads (ConfigRows → SettingBlock)",
  "feedback-queue": "shown after /api/feedback loads (Block)",
  "feedback-reader": "shown after /api/feedback loads (Block)",
};
const anchored = (html: string, id: string) => [`id="setting-${id}"`, `data-spot="${id}"`, `id="${id}"`].some((a) => html.includes(a));

describe("every settings entry has an anchor", () => {
  for (const s of SECTIONS) {
    test(s.id, () => {
      const html = renderToStaticMarkup(<SettingsSection id={s.id} ctx={ctx} config={config} write />);
      for (const e of ENTRIES.filter((x) => x.section === s.id)) {
        // hidden by design: phone pairing is on hold (Paired devices, Terminal input unless saved "paired"); see entryOnDashboard
        if (!entryOnDashboard(e)) continue;
        if (AFTER_FETCH[e.id]) continue;
        expect(anchored(html, e.id) ? e.id : `${e.id}: no anchor`).toBe(e.id);
      }
    });
  }
});

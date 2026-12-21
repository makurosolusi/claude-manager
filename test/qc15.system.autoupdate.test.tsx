import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSection } from "../src/web/components/settings.sections.tsx";
import type { ConfigView } from "../src/web/lib/settings.client.ts";

// QC15 (T-671): Settings > System must show the "Update automatically" switch (key autoUpdate). The registry entry is not
// `advanced`, but the System section only renders ConfigFold (advanced entries), so the row never appears on the page
// (seen in the browser at 1440 px on a fresh dashboard: no such text in System, Advanced fold included).
const view: ConfigView = {
  etag: "e", local: true,
  settings: [{ key: "autoUpdate", value: true, default: true, type: "bool", allowed: "true|false", summary: "x", applies: "now", nullable: false, ownerOnly: true }],
};

describe("qc15 system section", () => {
  test("renders the Update automatically switch", () => {
    const html = renderToStaticMarkup(createElement(SettingsSection, {
      id: "system", ctx: {} as never, write: true, config: { view, error: undefined, reload: () => {} },
    }));
    expect(html).toContain("Update automatically");
    expect(html).toContain('aria-label="Update automatically"');
  });
});

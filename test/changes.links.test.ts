import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isSettingsSection } from "../src/web/lib/settings.registry.ts";
import { settingsRedirect } from "../src/web/lib/settings.routes.ts";

// T-1406: a release note's Settings link must open a page, not "Page not found".

const DIR = join(import.meta.dir, "..", "changes");

test("every Settings link in the release notes opens a Settings page", () => {
  const broken: string[] = [];
  for (const file of readdirSync(DIR).filter((f) => f.endsWith(".md")).sort()) {
    for (const [, path, query] of readFileSync(join(DIR, file), "utf8").matchAll(/\]\(#(\/settings\/[^)?]+)(\?[^)]*)?\)/g)) {
      const section = path!.slice("/settings/".length);
      if (!isSettingsSection(section) && !settingsRedirect(path!, new URLSearchParams(query))) broken.push(`${file}: #${path}`);
    }
  }
  expect(broken).toEqual([]);
});

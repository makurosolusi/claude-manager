import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderPage } from "../src/web/app.routes.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { parseTab } from "../src/web/lib/claude.params.ts";
import { focusSection } from "../src/web/lib/settings.registry.ts";
import { INSTALL_ID } from "../src/web/components/install.app.tsx";

// T-1406, T-1411: a link in "What's new" must open a page, not "Page not found".

const ROOT = join(import.meta.dir, "..");
const FILES = ["CHANGELOG.md", ...readdirSync(join(ROOT, "changes")).filter((f) => f.endsWith(".md")).sort().map((f) => `changes/${f}`)];
const LINKS = FILES.flatMap((file) =>
  [...readFileSync(join(ROOT, file), "utf8").matchAll(/\]\((#\/[^)\s]*)\)/g)].map((m) => ({ file, link: m[1]! })));

type El = { type: { name: string }; props: { to?: string } };
const ctx = { since: "", range: "30d" as const, dataVersion: 0 };
/** The page a link ends on, redirects followed. */
function landing(link: string): string {
  let el = renderPage(parseHash(link), ctx) as El;
  for (let hops = 0; el.type.name === "SettingsRedirect" && hops < 3; hops++) el = renderPage(parseHash(el.props.to!), ctx) as El;
  return el.type.name;
}

test("every link in the release notes opens a page", () => {
  expect(LINKS.length).toBeGreaterThan(0);
  const broken = LINKS.filter((l) => ["NotFoundPage", "SettingsRedirect"].includes(landing(l.link))).map((l) => `${l.file}: ${l.link}`);
  expect([...new Set(broken)]).toEqual([]);
});

test("every ?focus= and Claude ?tab= in the release notes still exists", () => {
  const gone = LINKS.filter(({ link }) => {
    const { path, params } = parseHash(link);
    if (!path.startsWith("/settings")) return false;
    const focus = params.get("focus"), tab = params.get("tab");
    return (focus !== null && focus !== INSTALL_ID && !focusSection(focus)) || (path === "/settings/claude-code" && tab !== null && parseTab(tab) !== tab);
  }).map((l) => `${l.file}: ${l.link}`);
  expect(gone).toEqual([]);
});

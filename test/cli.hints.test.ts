import { expect, test } from "bun:test";
import { join } from "node:path";
import { commands } from "../src/commands/commands.registry.ts";
import { linkMap } from "../src/control/open.links.ts";

// Every `claude-manager <cmd> [<sub>]` hint in src/ must name a real command (and subcommand), so a rename can't leave
// the owner a fix that fails. Prose such as "managed by claude-manager wrote" is skipped: a hint is quoted, follows "run",
// "with:" or "Usage:", or starts an indented usage line.

const SRC = join(import.meta.dir, "..", "src");
/** Handled by cli.ts before the registry loads (fast paths), plus `help`. */
const FAST_PATHS: Record<string, string> = { hook: "", mcp: "Usage: claude-manager mcp serve", help: "" };
const HINT = /(?:^[ \t]*|["'`>(]|\b(?:run|Run|with|with:|Run:|Usage:|see:|pair:|then|use) )claude-manager ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/gm;
/** Quoted messages that start with the product name ("`claude-manager host is not running`") are prose, not hints. */
// ponytail: a word list, not a parser; add a word when a new message trips it
const PROSE = new Set(["is", "isn", "does", "did", "by", "closed", "exited", "restart", "was", "has", "will", "can", "settings", "asks", "installs", "on", "di"]);
/**
 * A message in any language whose subject is the product: the quote opens on its name and plain words follow up to a mark
 * that ends a sentence. A quoted command ends at its quote instead, has a flag or a placeholder, or stands alone ("x ...").
 */
const SENTENCE = /^["'`>(]claude-manager(?: [\p{L}\d][\p{L}\d-]*(?:'\p{L}+)?,?){2,}[.?!…](?=\s|["'`<)]|$)/u;

type Hint = { file: string; cmd: string; sub?: string; text: string };

const usageOf = (cmd: string): string | undefined => commands.find((c) => c.name === cmd)?.usage ?? FAST_PATHS[cmd];

function hintsIn(file: string, text: string): Hint[] {
  const out: Hint[] = [];
  for (const m of text.matchAll(HINT)) {
    if (PROSE.has(m[1]!)) continue;
    // Only for a word that is no command: a real command's subcommand is checked in a sentence too.
    if (usageOf(m[1]!) === undefined && SENTENCE.test(text.slice(m.index))) continue;
    out.push({ file, cmd: m[1]!, sub: m[2] && !PROSE.has(m[2]) ? m[2] : undefined, text: m[0].trim() });
  }
  return out;
}

async function hints(): Promise<Hint[]> {
  const out: Hint[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(SRC)) out.push(...hintsIn(file, await Bun.file(join(SRC, file)).text()));
  return out;
}

test("the scan finds the hints it is meant to check", async () => {
  const found = await hints();
  expect(found.length).toBeGreaterThan(50);
  expect(found.some((h) => h.cmd === "sleep" && h.sub === "off")).toBe(true);
});

test("a sentence about the product is no hint; an unknown command still is, however it is written", () => {
  const cmds = (text: string) => hintsIn("x.ts", text).map((h) => h.cmd);
  for (const text of ['ask: "claude-manager perlu mengingatkan Anda tentang apa?"', "gone: `claude-manager tidak merespons. ${at}`"]) expect(cmds(text)).toEqual([]);
  for (const text of [
    '"claude-manager frobnicate"', "`claude-manager frobnicate now`", "'claude-manager frobnicate now'. Then wait.", '"claude-manager frobnicate --all."',
    '"claude-manager frobnicate <id> now."', '"claude-manager frobnicate ..."', '"claude-manager frobnicate."', '"Run claude-manager frobnicate right now."',
    "  claude-manager frobnicate the thing.",
  ]) expect(cmds(text)).toEqual(["frobnicate"]);
  expect(hintsIn("x.ts", '"claude-manager sleep offf now."')[0]).toMatchObject({ cmd: "sleep", sub: "offf" });
});

test("every hinted command exists, and every hinted subcommand appears in that command's usage", async () => {
  const bad: string[] = [];
  // `open <page>`: pages are listed by `open --list`, not in the usage text, so check them against the page map.
  const pages = new Set((await linkMap()).map((r) => r.page));
  for (const h of await hints()) {
    const usage = usageOf(h.cmd);
    if (usage === undefined) bad.push(`${h.file}: unknown command in "${h.text}"`);
    else if (h.cmd === "open" && h.sub) { if (!pages.has(h.sub) && !new RegExp(`\\b${h.sub}\\b`).test(usage)) bad.push(`${h.file}: "${h.sub}" is no page of "open" ("${h.text}")`); }
    else if (h.sub && h.cmd !== "hook" && !new RegExp(`\\b${h.sub}\\b`).test(usage)) bad.push(`${h.file}: "${h.sub}" is not in "${h.cmd}" usage ("${h.text}")`);
  }
  expect(bad).toEqual([]);
});

test("no copy names the removed `claude-manager control` command, prose included", async () => {
  const bad: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(SRC)) {
    if ((await Bun.file(join(SRC, file)).text()).includes("claude-manager control")) bad.push(file);
  }
  expect(bad).toEqual([]);
});

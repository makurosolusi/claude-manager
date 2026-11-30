import { expect, test } from "bun:test";
import { join } from "node:path";
import { commands } from "../src/commands/commands.registry.ts";
import { PRESET_NAMES } from "../src/policy/policy.presets.ts";

// Every `claude-manager <cmd> [<sub>]` hint in src/ must name a real command (and subcommand), so a rename can't leave
// the owner a fix that fails. Prose such as "managed by claude-manager wrote" is skipped: a hint is quoted, follows "run",
// "with:" or "Usage:", or starts an indented usage line.

const SRC = join(import.meta.dir, "..", "src");
/** Handled by cli.ts before the registry loads (fast paths), plus `help`. */
const FAST_PATHS: Record<string, string> = { hook: "", mcp: "Usage: claude-manager mcp serve", help: "" };
const HINT = /(?:^[ \t]*|["'`>(]|\b(?:run|Run|with|with:|Run:|Usage:|see:|pair:|then|use) )claude-manager ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/gm;
/** Quoted messages that start with the product name ("`claude-manager host is not running`") are prose, not hints. */
// ponytail: a word list, not a parser; add a word when a new message trips it
const PROSE = new Set(["is", "isn", "does", "did", "by", "closed", "exited", "restart", "was", "has", "will", "can", "settings", "asks", "installs"]);

type Hint = { file: string; cmd: string; sub?: string; text: string };

async function hints(): Promise<Hint[]> {
  const out: Hint[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(SRC)) {
    const text = await Bun.file(join(SRC, file)).text();
    for (const m of text.matchAll(HINT)) {
      if (PROSE.has(m[1]!)) continue;
      out.push({ file, cmd: m[1]!, sub: m[2] && !PROSE.has(m[2]) ? m[2] : undefined, text: m[0].trim() });
    }
  }
  return out;
}

const usageOf = (cmd: string): string | undefined => commands.find((c) => c.name === cmd)?.usage ?? FAST_PATHS[cmd];

test("the scan finds the hints it is meant to check", async () => {
  const found = await hints();
  expect(found.length).toBeGreaterThan(50);
  expect(found.some((h) => h.cmd === "policy" && h.sub === "apply")).toBe(true);
});

test("every hinted command exists, and every hinted subcommand appears in that command's usage", async () => {
  const bad: string[] = [];
  for (const h of await hints()) {
    const usage = usageOf(h.cmd);
    if (usage === undefined) bad.push(`${h.file}: unknown command in "${h.text}"`);
    else if (h.sub && h.cmd !== "hook" && !new RegExp(`\\b${h.sub}\\b`).test(usage)) bad.push(`${h.file}: "${h.sub}" is not in "${h.cmd}" usage ("${h.text}")`);
  }
  expect(bad).toEqual([]);
});

test("every `policy apply` hint names a preset", async () => {
  const presets = new Set<string>(PRESET_NAMES);
  const bad: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(SRC)) {
    const text = await Bun.file(join(SRC, file)).text();
    for (const m of text.matchAll(/claude-manager policy apply(?: ([a-z-]+|<|\$\{))?/g)) {
      // `<preset>` / `<balanced|...>` placeholders and `${...}` templates are usage text, not a hint to run as is.
      const next = m[1] ?? "";
      if (!presets.has(next) && next !== "<" && next !== "${") bad.push(`${file}: "${m[0]}"`);
    }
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

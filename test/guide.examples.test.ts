import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commands } from "../src/commands/commands.registry.ts";
import { knownWord, tryLine, tryUnknown } from "../src/guide/guide.hint.ts";
import { pageOf, renderOverview, renderPage } from "../src/guide/guide.render.ts";
import { renderSkill } from "../src/guide/guide.skill.ts";
import { TOPICS } from "../src/guide/guide.topics.ts";
import { expand, expandUsage, synopses } from "../src/guide/guide.usage.ts";
import { STATE } from "./guide.fixture.ts";
import { docsLines, type Found, markdownLines, sourceLines, srcLines } from "./guide.lines.ts";

// Every claude-manager command anyone is shown runs through the real parser (guide.harness.ts), so a wrong one can't ship.

/** Runs the lines in one child; returns the ones the parser refuses. */
function refused(lines: string[]): { line: string; error: string }[] {
  const dir = mkdtempSync(join(tmpdir(), "cm-lines-"));
  try {
    const file = join(dir, "lines.json");
    writeFileSync(file, JSON.stringify(lines));
    const p = Bun.spawnSync(["bun", join(import.meta.dir, "guide.harness.ts"), file], { env: process.env, stdout: "pipe", stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(`harness exited ${p.exitCode}: ${p.stderr.toString().slice(0, 500)}`);
    return JSON.parse(p.stdout.toString()) as { line: string; error: string }[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const strip = (l: string) => l.replace(/^claude-manager /, "");
const guideText = () => [renderOverview(STATE, commands), ...[...Object.keys(TOPICS), ...commands.map((c) => c.name)].map((w) => renderPage(pageOf([w], "claude-manager", commands)))];
let found: Found[] = [];
let bad: Map<string, string>;

beforeAll(async () => {
  const usage = commands.flatMap((c) => [...expandUsage(c), ...markdownLines(c.usage.split(/^Examples?:$/m)[1] ?? "")].map((text) => ({ where: `usage of ${c.name}`, text })));
  const inText = (where: string, text: string) => markdownLines(text.split("\nUsage: ")[0]!).map((t) => ({ where, text: t }));
  const all = [
    ...usage, ...guideText().flatMap((t) => inText("guide", t)), ...inText("skill", renderSkill(commands, "/opt/claude-manager")),
    ...(await docsLines()), ...(await srcLines()),
    ...commands.map((c) => ({ where: "hint", text: strip(tryLine(c, ["unknown", "git"]).replace(/^.*? (?=[a-z]+( |$))/, "")) })),
  ].filter((f) => !/^(?:guide )?<topic|^help <command>$|^<command>/.test(f.text));
  // Text that only names a command ("see `claude-manager brain`") is not an example of how to run it.
  const names = new Set(commands.flatMap((c) => [c.name, ...synopses(c).map((s) => s.key)]));
  found = all.filter((f) => /^(?:usage|hint)/.test(f.where) || !names.has(f.text)).flatMap((f) => expand(f.text).map((text) => ({ where: f.where, text })));
  bad = new Map(refused([...new Set(found.map((f) => f.text))]).map((b) => [b.line, b.error]));
}, 120_000);

test("the scan sees the usage, guide, skill, docs, messages and hints", () => {
  // A deny names no command: the owner changes it (owner.only.test.ts).
  for (const where of ["usage of grant", "guide", "skill", "docs/cli.md", "README.md", "hint"]) expect(found.some((f) => f.where === where)).toBe(true);
  expect(new Set(found.map((f) => f.text)).size).toBeGreaterThan(120);
});

test("every example anywhere is a command the real parser takes", () => {
  expect(found.filter((f) => bad.has(f.text)).map((f) => `${f.where}: ${f.text} -> ${bad.get(f.text)}`)).toEqual([]);
});

test("Indonesian prose is no example, a wrong command in backticks inside it still is one", () => {
  const source = '`claude-manager milik ${name} belum bisa menerima file.`, "claude-manager ditemukan", "Jalankan \\`claude-manager salah\\` di komputer Anda."';
  expect(sourceLines(source)).toEqual(["salah"]);
  expect(refused(["salah"])).toHaveLength(1);
}, 30_000);

test("the command from the incident is refused, and its hint is taken", () => {
  const hint = expand("grant unknown git")[0]!;
  expect(refused([hint])).toHaveLength(1);
  const fixed = tryLine(commands.find((c) => c.name === "grant")!, ["unknown", "git"]);
  expect(fixed).toMatch(/ grant unknown git --reason "[^"]{10,}" --risk low --reversible yes$/);
  expect(refused([fixed.slice(fixed.indexOf("grant unknown"))])).toEqual([]);
}, 30_000);

test("the harness is not a rubber stamp: wrong flags, subcommands, caps and placeholders are refused", () => {
  const wrong = [
    "grant coder git --why x", "grant coder nonsense --reason \"long enough reason\" --risk low --reversible yes", "sleep nap", "policy set coder shell",
    "budget set", "workers stop", "brain zap", "stats --by nope", "roles set coder", "decisions add --worker coder", "nope", "dashboard --port x", "attach", "guide nothing-like-this", "run --attach <id>",
  ];
  const got = refused(wrong).map((b) => b.line);
  expect(wrong.filter((w) => !got.includes(w))).toEqual(["guide nothing-like-this"]); // 404: not bad input
}, 60_000);

test("every command has a synopsis, and every optional and required placeholder has a value", () => {
  for (const c of commands) expect(synopses(c).length).toBeGreaterThan(0);
  // A quoted JSON list (`drive plan '[...]'`) is a value, not an optional part.
  const json = (s: string) => { try { return typeof JSON.parse(s) === "object"; } catch { return false; } };
  const unquoted = (l: string) => l.replace(/'([^']*)'/g, (q, s: string) => (json(s) ? "" : q));
  expect(commands.flatMap(expandUsage).filter((l) => /[<>[\]]/.test(unquoted(l)))).toEqual([]);
});

test("hints: a typo names the command meant, a known word is kept, an unsafe or unknown one is not", () => {
  expect(tryUnknown(commands, "grants", ["unknown", "git"])).toContain("grant unknown git --reason");
  expect(tryUnknown(commands, "zzzzzz")).toEndWith(" guide".trimStart());
  expect(tryLine(commands.find((c) => c.name === "sleep")!, ["nap"])).toContain("sleep on --yes");
  expect(knownWord("row", "main")).toBe(false);
  expect(knownWord("cap,...", "git,foo")).toBe(false);
  expect(tryLine(commands.find((c) => c.name === "grant")!, ["$(x)", "git"])).toContain("grant coder git");
});

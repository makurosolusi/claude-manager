import { join } from "node:path";

// Finds the claude-manager command lines in text people and agents read: docs, guide, skill, messages in src/.

const ROOT = join(import.meta.dir, "..");
/** First words after the product name that are prose, not a command. ponytail: a word list; add one when a message trips it. */
const PROSE = /^(?:is|isn|does|did|by|closed|exited|restart|was|has|will|can|settings|asks|installs|host is|host did|host closed|host pid|host must|host exited|host restart|host \(|host\b.*\$\{path|process|maps|keep|on|and|as|at|for|call|command|did|from|wrote|verifies|internals|leftovers|dashboards|here|managers|permissions|mod|brain:|brain v1|milik|di komputer|ditemukan|v<version> ditemukan)\b/;
const VARS: Record<string, string> = { scope: "user", tier: "<tier>", row: "<row>", r: "<row>", cap: "<capability>", id: "<id>", name: "<name>", short: ' --label "<short name>"', "LANGUAGE_NAMES[reads]": "Indonesian" };

const vars = (s: string) => s.replace(/\$\{([^}]*)\}|\{([a-z]\w*\.\w+|tier)\}/g, (_, a: string | undefined, b: string | undefined) => {
  const name = (a ?? b)!.split(".").at(-1)!;
  return VARS[name] ?? `<${name}>`;
});
const clean = (s: string) => vars(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\\"/g, '"').replace(/ {2,}.*$/, "").replace(/ #.*$/, "").replace(/[.,:]$/, "").trim();
/** A sentence that starts with the product name and asks something: several bare words, then "?". */
const QUESTION = /^[a-z]+(?: [A-Za-z]+){3,}\?$/;
/** `policy: ...`, `sleep mode: ...`, a question and text cut inside a template expression are not commands. */
const isCommand = (s: string) => /^[a-z]/.test(s) && !PROSE.test(s) && !QUESTION.test(s) &&!/^[a-z-]+:|^sleep mode\b|\$\{| \? |\? "/.test(s);

/** Lines of a Markdown file: code blocks and inline code. */
export function markdownLines(text: string): string[] {
  const out: string[] = [];
  const blocks = text.replace(/\s*\\\n\s*/g, " ");
  for (const m of blocks.matchAll(/^(?: {2,})?claude-manager ([a-z].*)$/gm)) out.push(m[1]!);
  for (const m of blocks.matchAll(/`claude-manager ([^`\n]+)`/g)) out.push(m[1]!);
  return out.map((s) => s.replace(/\s+#.*$/, "").replace(/(?<=\S) {2,}.*$/, "").trim()).filter(isCommand);
}

/** Command hints in source strings; usage blocks and comments are left out (usage is checked as usage). */
export function sourceLines(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (/^\s*(?:\/\/|\/?\*)/.test(line) || /Usage: claude-manager/.test(line) || /^\s+claude-manager /.test(line)) continue;
    const code = line.replace(/\s\/\/ .*$/, "");
    for (const m of code.matchAll(/\\`claude-manager ([^`]+?)\\`|"claude-manager ([^"]+)"|`claude-manager ([^`\\]+)`|>claude-manager ([^<]+)<|'claude-manager ([^']+)'/g)) out.push(m.slice(1).find(Boolean)!);
    for (const m of code.matchAll(/(?:\b(?:run|Run|with|Run:|see:|use)|with:) claude-manager ([a-z](?:<[a-z|-]+>|\$\{\w[\w.]*\}|[^`"')<;$])*)/g)) {
      out.push(m[1]!.replace(/\\n$/, "").replace(/(?:\. | to | or |, ).*$/, "").replace(/\.$/, ""));
    }
    for (const m of code.matchAll(/Change it: claude-manager ([^`]+)`/g)) out.push(m[1]!);
  }
  return out.map(clean).filter(isCommand);
}

export interface Found { where: string; text: string }

async function scan(dir: string, glob: string, read: (t: string) => string[]): Promise<Found[]> {
  const out: Found[] = [];
  for await (const f of new Bun.Glob(glob).scan(join(ROOT, dir))) {
    for (const text of read(await Bun.file(join(ROOT, dir, f)).text())) out.push({ where: join(dir, f).replaceAll("\\", "/"), text }); // Bun.Glob yields `\` on Windows
  }
  return out;
}

export const docsLines = async (): Promise<Found[]> =>
  [...(await scan("docs", "*.md", markdownLines)), ...(await scan(".", "README.md", markdownLines))];
export const srcLines = (): Promise<Found[]> => scan("src", "**/*.{ts,tsx}", sourceLines);

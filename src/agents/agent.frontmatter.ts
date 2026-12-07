export interface AgentMeta {
  name?: string;
  description?: string;
  color?: string;
  model?: string;
  tools?: string[];
  disallowedTools?: string[];
}

export interface ParsedAgentFile {
  meta: AgentMeta;
  /** Text after the closing `---` (the whole file when there is no valid frontmatter). */
  body: string;
  /** Set when the frontmatter is malformed (opened but never closed). */
  warning?: string;
}

const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

function unquote(v: string): string {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1); // not valid JSON escapes: keep the raw text between the quotes
    }
  }
  return v.length >= 2 && v.startsWith("'") && v.endsWith("'") ? v.slice(1, -1) : v;
}

/** List fields that may be written as `a, b`, `[a, b]` or a block of `- a` lines; the value comes back as `a, b`. `tools` is not here: the hire refuses its YAML lists. */
const LIST_KEYS = ["skills"];

/** Every `key: value` line of a file's frontmatter, unquoted (a LIST_KEYS list as `a, b`); empty when there is no closed frontmatter. */
export function frontmatterMap(text: string): Record<string, string> {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const end = lines[0]?.trim() === "---" ? lines.findIndex((l, i) => i > 0 && l.trim() === "---") : -1;
  const body = end < 0 ? [] : lines.slice(1, end);
  const out: Record<string, string> = {};
  body.forEach((l, i) => {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(l);
    if (!m) return;
    let value = unquote(m[2]!.trim());
    if (LIST_KEYS.includes(m[1]!)) {
      const flow = /^\[(.*)\]$/.exec(value);
      const items = flow ? flow[1]!.split(",").map((x) => unquote(x.trim())) : value === "" ? blockItems(body.slice(i + 1)) : undefined;
      if (items) value = items.filter(Boolean).join(", ");
    }
    out[m[1]!] = value;
  });
  return out;
}

/** The `- item` lines that directly follow a key with no value. */
function blockItems(rest: string[]): string[] {
  const items: string[] = [];
  for (const l of rest) {
    const m = /^\s*-\s+(.*)$/.exec(l);
    if (!m) break;
    items.push(unquote(m[1]!.trim()));
  }
  return items;
}

/**
 * Reads the subagent fields claude-manager displays from a `.md` file's frontmatter.
 * ponytail: line parser, no YAML lists/multiline; swap for a YAML parser if externals render wrong.
 */
export function parseAgentFile(text: string): ParsedAgentFile {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { meta: {}, body: text.trim() };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end === -1) return { meta: {}, body: text.trim(), warning: "frontmatter is not closed with ---" };
  const raw: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (m) raw[m[1]!] = unquote(m[2]!.trim());
  }
  const meta: AgentMeta = {};
  if (raw.name) meta.name = raw.name;
  if (raw.description) meta.description = raw.description;
  if (raw.color) meta.color = raw.color;
  if (raw.model) meta.model = raw.model;
  if (raw.tools) meta.tools = list(raw.tools);
  if (raw.disallowedTools) meta.disallowedTools = list(raw.disallowedTools);
  return { meta, body: lines.slice(end + 1).join("\n").trim() };
}

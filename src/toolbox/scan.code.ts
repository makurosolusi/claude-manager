import { JS_RULES, SHELL_RULES, type Hit } from "./scan.patterns.ts";
import { unionReach, WIDEST_REACH } from "./scan.reach.ts";
import type { ToolboxReach } from "./store.types.ts";

// A help for the reviewer, not a wall: text matching can be fooled. The operating system confinement is what enforces.

export interface ScanFinding { file: string; line: number; reason: string }
export interface ScanResult { findings: ScanFinding[]; reach: ToolboxReach }

/** Files that are only data; anything else is read as code. */
const DATA = /\.(json|md|txt|csv)$/i;
const MAX_LINE = 2000;
const URL_HOST = /\b(?:https?|wss?):\/\/([A-Za-z0-9.-]+)/g;

function scanLine(line: string, shell: boolean): Hit[] {
  if (line.length > MAX_LINE || /[\u0000-\u0008\u000e-\u001f]/.test(line)) return [{ reason: "cannot be read (very long line or binary)", reach: WIDEST_REACH }];
  if (shell && /^\s*#/.test(line)) return [];
  return (shell ? SHELL_RULES : JS_RULES).flatMap((r) => r(line) ?? []);
}

/** What the code of a tool appears to do, with file and line, and the reach that implies. */
export function scanFiles(files: Record<string, string>): ScanResult {
  const findings: ScanFinding[] = [];
  const reaches: ToolboxReach[] = [];
  const hosts = new Set<string>();
  for (const [file, text] of Object.entries(files)) {
    if (DATA.test(file)) continue;
    const shell = file.endsWith(".sh") || /^#!.*\b(ba|z|da)?sh\b/.test(text);
    // A trailing backslash joins shell lines; the finding keeps the first line's number.
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const at = i + 1;
      let line = lines[i]!;
      while (shell && line.endsWith("\\") && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i]!;
      for (const hit of scanLine(line, shell)) {
        findings.push({ file, line: at, reason: hit.reason });
        reaches.push(hit.reach);
      }
      for (const m of line.matchAll(URL_HOST)) hosts.add(m[1]!.toLowerCase());
    }
  }
  const reach = unionReach(...reaches);
  return { findings, reach: reach.network ? unionReach(reach, { ...reach, hosts: [...hosts] }) : reach };
}

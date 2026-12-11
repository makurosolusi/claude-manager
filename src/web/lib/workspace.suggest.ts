import type { ShellHint, ShellInfo } from "@/lib/workspace.shells.ts";
import type { Detect, PreviewInfo } from "@/lib/workspace.preview.ts";

// Smart suggestions: pure local rules over what the panel already knows (no LLM). They only offer; the owner clicks.

export type SuggestAct =
  | { kind: "start"; command: string }
  | { kind: "static" }
  | { kind: "port"; port: number }
  | { kind: "open"; file: string; line: number }
  | { kind: "ask"; text: string }
  | { kind: "restart"; command: string };
export interface Suggestion { key: string; text: string; actions: { label: string; act: SuggestAct }[] }
export interface HintEntry { shell: string; hint: ShellHint }
export interface SuggestInputs { detect: Detect | null; previews: readonly PreviewInfo[]; shells: readonly ShellInfo[]; hints: readonly HintEntry[] }

/** What "Ask Claude to fix" puts in the box: the last 80 lines, at most 6 KB. */
const ASK_LINES = 80;
const ASK_BYTES = 6 * 1024;

/** The end of `text` (last 80 lines, then last 6 KB) — the part of a failing run that names the failure. */
export function tailForAsk(text: string): string {
  const lines = text.split("\n").slice(-ASK_LINES).join("\n");
  const bytes = new TextEncoder().encode(lines);
  return bytes.length <= ASK_BYTES ? lines : new TextDecoder().decode(bytes.slice(-ASK_BYTES));
}
const ask = (what: string, text: string): SuggestAct => ({ kind: "ask", text: `${what}\n\n\`\`\`\n${tailForAsk(text)}\n\`\`\`\nPlease find the cause and fix it.` });
const hashOf = (s: string): string => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); };

/** True when a task's shell ended abnormally: a non-zero code, or killed by a signal (code null). */
export const crashedExit = (s: ShellInfo): boolean => s.state === "exited" && (s.exit?.code ? true : s.exit?.code == null && !!s.exit?.signal);
/** "stopped with code 1" / "was killed by SIGKILL". */
export const stopWhy = (s: ShellInfo): string => (s.exit?.code ? `stopped with code ${s.exit.code}` : `was killed by ${s.exit?.signal}`);

/** The suggestions for what is going on now, most urgent first. */
export function suggest({ detect, previews, shells, hints }: SuggestInputs): Suggestion[] {
  const out: Suggestion[] = [];
  const ids = new Set(shells.map((s) => s.id));
  const mine = hints.filter((h) => ids.has(h.shell));
  const lastOf = <K extends ShellHint["kind"]>(kind: K, shell?: string) => mine.findLast((h) => h.hint.kind === kind && (shell === undefined || h.shell === shell))?.hint as Extract<ShellHint, { kind: K }> | undefined;

  for (const s of shells) {
    if (s.state !== "exited" || s.command === null || !crashedExit(s)) continue;
    const log = lastOf("error", s.id)?.text ?? lastOf("test-fail", s.id)?.text ?? "";
    out.push({ key: `exit:${s.id}`, text: `\`${s.command}\` ${stopWhy(s)}.`, actions: [{ label: "Restart", act: { kind: "restart", command: s.command } }, { label: "Ask Claude", act: ask(`\`${s.command}\` ${stopWhy(s)}.`, log) }] });
  }
  const err = lastOf("error");
  if (err) out.push({ key: `err:${err.file}:${err.line}`, text: `Error in ${err.file}, line ${err.line}.`, actions: [{ label: `Open ${err.file} line ${err.line}`, act: { kind: "open", file: err.file, line: err.line } }, { label: "Ask Claude to fix", act: ask(`An error in ${err.file}:${err.line}.`, err.text) }] });
  const fail = lastOf("test-fail");
  if (fail) out.push({ key: `test:${hashOf(fail.text)}`, text: "A test failed.", actions: [{ label: "Ask Claude to fix", act: ask("A test failed.", fail.text) }] });

  const previewed = new Set(previews.flatMap((p) => (p.kind === "port" && p.target !== null ? [p.target, p.port] : [p.port])));
  const listening = new Set([...(detect?.ports.map((p) => p.port) ?? []), ...shells.flatMap((s) => (s.state === "running" ? s.ports : []))]);
  for (const port of listening) if (!previewed.has(port)) out.push({ key: `port:${port}`, text: `Port ${port} is listening.`, actions: [{ label: "Preview it", act: { kind: "port", port } }] });

  const script = detect?.scripts[0];
  const running = listening.size > 0 || shells.some((s) => s.state === "running" && s.command !== null);
  if (script && !running) out.push({ key: `start:${script.name}`, text: `Start \`${script.run}\` and preview?`, actions: [{ label: "Start", act: { kind: "start", command: script.run } }] });
  if (detect?.staticEntry && !previews.some((p) => p.kind === "static")) out.push({ key: "static", text: `Preview ${detect.staticEntry}?`, actions: [{ label: "Preview", act: { kind: "static" } }] });
  return out;
}

const dismissKey = (root: string) => `cm.ws.suggest.dismissed.${root}`;
/** Keys the owner dismissed in this tab's session for `root`. */
export function readDismissed(root: string): Set<string> {
  if (typeof sessionStorage === "undefined") return new Set();
  try { return new Set(JSON.parse(sessionStorage.getItem(dismissKey(root)) ?? "[]") as string[]); }
  catch { return new Set(); /* an unreadable list means nothing is dismissed yet */ }
}
/** Remembers that `key` was dismissed for `root` (this session only). */
export function dismiss(root: string, key: string): void {
  if (typeof sessionStorage === "undefined") return;
  try { sessionStorage.setItem(dismissKey(root), JSON.stringify([...readDismissed(root), key])); }
  catch (e) { console.warn(`could not remember a dismissed suggestion: ${(e as Error).message}`); }
}

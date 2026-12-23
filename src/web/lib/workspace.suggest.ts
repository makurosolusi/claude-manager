import { dismissedKeys } from "@/lib/dismissed.ts";
import { words } from "../../lang/lang.ts";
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
const SAY = words(
  {
    please: "Please find the cause and fix it.", code: (n: number) => `stopped with code ${n}`, killed: (signal: string | null | undefined) => `was killed by ${signal}`,
    crashed: (command: string, why: string) => `\`${command}\` ${why}.`, restart: "Restart", askClaude: "Ask Claude",
    errorIn: (file: string, line: number) => `Error in ${file}, line ${line}.`, openAt: (file: string, line: number) => `Open ${file} line ${line}`, askFix: "Ask Claude to fix",
    errorAsk: (file: string, line: number) => `An error in ${file}:${line}.`, testFailed: "A test failed.", listening: (port: number) => `Port ${port} is listening.`, previewIt: "Preview it",
    startAsk: (run: string) => `Start \`${run}\` and preview?`, start: "Start", previewAsk: (entry: string) => `Preview ${entry}?`, preview: "Preview",
  },
  {
    please: "Tolong cari penyebabnya dan perbaiki.", code: (n) => `berhenti dengan kode ${n}`, killed: (signal) => `dihentikan paksa oleh ${signal}`,
    crashed: (command, why) => `\`${command}\` ${why}.`, restart: "Mulai ulang", askClaude: "Tanya Claude",
    errorIn: (file, line) => `Error di ${file}, baris ${line}.`, openAt: (file, line) => `Buka ${file} baris ${line}`, askFix: "Minta Claude memperbaiki",
    errorAsk: (file, line) => `Ada error di ${file}:${line}.`, testFailed: "Ada tes yang gagal.", listening: (port) => `Port ${port} sedang dipakai.`, previewIt: "Pratinjau",
    startAsk: (run) => `Jalankan \`${run}\` dan pratinjau?`, start: "Jalankan", previewAsk: (entry) => `Pratinjau ${entry}?`, preview: "Pratinjau",
  },
);
const ask = (what: string, text: string): SuggestAct => ({ kind: "ask", text: `${what}\n\n\`\`\`\n${tailForAsk(text)}\n\`\`\`\n${SAY().please}` });
const hashOf = (s: string): string => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); };

/** True when a task's shell ended abnormally: a non-zero code, or killed by a signal (code null). */
export const crashedExit = (s: ShellInfo): boolean => s.state === "exited" && (s.exit?.code ? true : s.exit?.code == null && !!s.exit?.signal);
/** "stopped with code 1" / "was killed by SIGKILL". */
export const stopWhy = (s: ShellInfo): string => (s.exit?.code ? SAY().code(s.exit.code) : SAY().killed(s.exit?.signal));

/** The suggestions for what is going on now, most urgent first. */
export function suggest({ detect, previews, shells, hints }: SuggestInputs): Suggestion[] {
  const out: Suggestion[] = [];
  const ids = new Set(shells.map((s) => s.id));
  const mine = hints.filter((h) => ids.has(h.shell));
  const lastOf = <K extends ShellHint["kind"]>(kind: K, shell?: string) => mine.findLast((h) => h.hint.kind === kind && (shell === undefined || h.shell === shell))?.hint as Extract<ShellHint, { kind: K }> | undefined;

  for (const s of shells) {
    if (s.state !== "exited" || s.command === null || !crashedExit(s)) continue;
    const log = lastOf("error", s.id)?.text ?? lastOf("test-fail", s.id)?.text ?? "";
    const crashed = SAY().crashed(s.command, stopWhy(s));
    out.push({ key: `exit:${s.id}`, text: crashed, actions: [{ label: SAY().restart, act: { kind: "restart", command: s.command } }, { label: SAY().askClaude, act: ask(crashed, log) }] });
  }
  const t = SAY();
  const err = lastOf("error");
  if (err) out.push({ key: `err:${err.file}:${err.line}`, text: t.errorIn(err.file, err.line), actions: [{ label: t.openAt(err.file, err.line), act: { kind: "open", file: err.file, line: err.line } }, { label: t.askFix, act: ask(t.errorAsk(err.file, err.line), err.text) }] });
  const fail = lastOf("test-fail");
  if (fail) out.push({ key: `test:${hashOf(fail.text)}`, text: t.testFailed, actions: [{ label: t.askFix, act: ask(t.testFailed, fail.text) }] });

  const previewed = new Set(previews.flatMap((p) => (p.kind === "port" && p.target !== null ? [p.target, p.port] : [p.port])));
  const listening = new Set([...(detect?.ports.map((p) => p.port) ?? []), ...shells.flatMap((s) => (s.state === "running" ? s.ports : []))]);
  for (const port of listening) if (!previewed.has(port)) out.push({ key: `port:${port}`, text: t.listening(port), actions: [{ label: t.previewIt, act: { kind: "port", port } }] });

  const script = detect?.scripts[0];
  const running = listening.size > 0 || shells.some((s) => s.state === "running" && s.command !== null);
  if (script && !running) out.push({ key: `start:${script.name}`, text: t.startAsk(script.run), actions: [{ label: t.start, act: { kind: "start", command: script.run } }] });
  if (detect?.staticEntry && !previews.some((p) => p.kind === "static")) out.push({ key: "static", text: t.previewAsk(detect.staticEntry), actions: [{ label: t.preview, act: { kind: "static" } }] });
  return out;
}

/** The suggestions he dismissed in one project. */
export const dismissedSuggestions = (root: string) => dismissedKeys("tab", `cm.ws.suggest.dismissed.${root}`);

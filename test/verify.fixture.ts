import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// test-only: writes Claude Code style transcript lines (the shape of test/fixtures/verify/subagent-bash.jsonl), so a
// test states a worker's or manager's steps as data.

export type Step =
  | { brief: string }
  | { bash: string; out: string; exit?: number }
  | { edit: string }
  | { read: string; fail?: boolean }
  | { text: string; model?: string };

let n = 0;
const id = () => `toolu_${(++n).toString(36).padStart(6, "0")}`;
const at = () => new Date(Date.UTC(2026, 11, 12, 6, 0, n)).toISOString();

function linesOf(step: Step, model: string): object[] {
  const asst = (content: object[], m = model) => ({ type: "assistant", timestamp: at(), message: { id: `msg_${++n}`, role: "assistant", model: m, content, usage: { input_tokens: 1, output_tokens: 10 } } });
  const result = (tid: string, content: string, isError: boolean) => ({ type: "user", timestamp: at(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content, is_error: isError }] } });
  if ("brief" in step) return [{ type: "user", timestamp: at(), message: { role: "user", content: step.brief } }];
  if ("text" in step) return [asst([{ type: "text", text: step.text }], step.model ?? model)];
  const tid = id();
  if ("edit" in step) return [asst([{ type: "tool_use", id: tid, name: "Edit", input: { file_path: step.edit, old_string: "a", new_string: "b" } }]), result(tid, "ok", false)];
  if ("read" in step) return [asst([{ type: "tool_use", id: tid, name: "Read", input: { file_path: step.read } }]), result(tid, step.fail ? "File does not exist." : "", !!step.fail)];
  const exit = step.exit ?? 0;
  return [
    asst([{ type: "tool_use", id: tid, name: "Bash", input: { command: step.bash } }]),
    result(tid, exit ? `Exit code ${exit}\n${step.out}` : step.out, exit !== 0),
  ];
}

/** Writes (or with `append`, extends) a transcript at `path`; returns the path. */
export function writeTranscript(path: string, steps: Step[], model = "claude-sonnet-5-5", append = false): string {
  mkdirSync(dirname(path), { recursive: true });
  const text = steps.flatMap((s) => linesOf(s, model)).map((l) => `${JSON.stringify(l)}\n`).join("");
  if (append) appendFileSync(path, text);
  else writeFileSync(path, text);
  return path;
}

/** bun test output for `pass` passes and `fail` failures. */
export const bunOut = (pass: number, fail = 0) => `test/x.test.ts:\n(pass) x\n\n ${pass} pass\n ${fail} fail\nRan ${pass + fail} tests`;

// The fake agent-browser's `--observe` block, `batch` and `fill`, shaped like agent-browser 0.45.1 (checked against the
// real binary): "observation rN full|unchanged", then the page tree; a typed value shows in its field, as the real one does.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, sdir, type SessionState } from "./fake.ab.daemon";

type Obs = { rev: number; text: string };
export type BatchStep = { command: string[]; error: string | null; result: Record<string, unknown> | null; success: boolean };

const obsFile = (id: string) => join(sdir(), `${id}.obs.json`);
const fieldsFile = (id: string) => join(sdir(), `${id}.fields.json`);

/** What `--observe` appends after a page-changing verb: the revision, whether the page changed, and the tree when it did. */
export function observation(id: string): string {
  const page = readFileSync(join(sdir(), `${id}.page.txt`), "utf8");
  const fields = Object.entries(readJson<Record<string, string>>(fieldsFile(id), {}));
  const tree = [page, ...fields.map(([sel, v]) => `- textbox [ref=${sel.replace(/^@/, "")}]: ${v}`)].join("\n");
  const last = readJson<Obs>(obsFile(id), { rev: 0, text: "" });
  const kind = last.text === tree ? "unchanged" : "full";
  writeFileSync(obsFile(id), JSON.stringify({ rev: last.rev + 1, text: tree }));
  return `observation r${last.rev + 1} ${kind}${kind === "full" ? `\n${tree}` : ""}`;
}

/** Runs the steps of a `batch` (get url, get title, fill) in order; stops at the first failure like --bail. */
export function batchSteps(s: SessionState, cmds: string[][]): BatchStep[] {
  const steps: BatchStep[] = [];
  for (const command of cmds) {
    const [verb, ...args] = command;
    let result: Record<string, unknown> | null = null;
    if (verb === "get" && args[0] === "url") result = { url: s.url };
    else if (verb === "get" && args[0] === "title") result = { title: "test page" };
    else if (verb === "fill" && args[0]) {
      const sep = args.indexOf("--");
      const fields = readJson<Record<string, string>>(fieldsFile(s.id), {});
      fields[args[0]] = (sep >= 0 ? args.slice(sep + 1) : args.slice(1)).join(" ");
      writeFileSync(fieldsFile(s.id), JSON.stringify(fields));
      result = { filled: args[0] };
    }
    steps.push({ command, error: result ? null : `Unknown command: ${verb}`, result, success: !!result });
    if (!result) break;
  }
  return steps;
}

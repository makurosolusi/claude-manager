// The fake agent-browser's `--observe` block, `batch` and `fill`, shaped like agent-browser 0.45.1 (checked against the
// real binary): "observation rN full|unchanged", then the page tree; a typed value shows in its field, as the real one does.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, sdir, type SessionState } from "./fake.ab.daemon";

type Obs = { rev: number; text: string };
export type BatchStep = { command: string[]; error: string | null; result: Record<string, unknown> | null; success: boolean };

const obsFile = (id: string) => join(sdir(), `${id}.obs.json`);
const fieldsFile = (id: string) => join(sdir(), `${id}.fields.json`);

/** The page as a tree: its text, then every filled field with the value it holds (what `snapshot` and `--observe` print). */
export function tree(id: string): string {
  const page = readFileSync(join(sdir(), `${id}.page.txt`), "utf8");
  const fields = Object.entries(readJson<Record<string, string>>(fieldsFile(id), {}));
  return [page, ...fields.map(([sel, v]) => `- textbox [ref=${sel.replace(/^@/, "")}]: ${v}`)].join("\n");
}

/** The value a filled field holds; "" when it was never filled. */
export const fieldValue = (id: string, selector: string): string => readJson<Record<string, string>>(fieldsFile(id), {})[selector] ?? "";

/** What `--observe` appends after a page-changing verb: the revision, whether the page changed, and the tree when it did. */
export function observation(id: string): string {
  const tree_ = tree(id);
  const last = readJson<Obs>(obsFile(id), { rev: 0, text: "" });
  const kind = last.text === tree_ ? "unchanged" : "full";
  writeFileSync(obsFile(id), JSON.stringify({ rev: last.rev + 1, text: tree_ }));
  return `observation r${last.rev + 1} ${kind}${kind === "full" ? `\n${tree_}` : ""}`;
}

const WAIT_SLEEP_CAP_MS = 300;

/** `wait`: null when the condition holds, else the timeout error the real CLI prints. A `#missing` selector never appears. */
export async function waitVerb(s: SessionState, args: string[]): Promise<string | null> {
  const at = args.indexOf("--timeout");
  const ms = at >= 0 ? Number(args[at + 1]) : 25_000;
  const value = (flag: string) => args[args.indexOf(flag) + 1] ?? "";
  const page = readFileSync(join(sdir(), `${s.id}.page.txt`), "utf8");
  let held = true;
  if (args.includes("--text")) held = page.includes(value("--text"));
  else if (args.includes("--url")) held = s.url.includes(value("--url").replace(/\*/g, ""));
  else if (!args.includes("--load")) held = args[0] !== "#missing";
  if (held) return null;
  await Bun.sleep(Math.min(ms, WAIT_SLEEP_CAP_MS));
  return `Timeout ${ms}ms exceeded.`;
}

/** Runs the steps of a `batch` (get url, get title, fill, screenshot, the shot's page probe) in order; stops at the first failure like --bail. */
export function batchSteps(s: SessionState, cmds: string[][], screenshot: (path: string) => void): BatchStep[] {
  const steps: BatchStep[] = [];
  for (const command of cmds) {
    const [verb, ...args] = command;
    let result: Record<string, unknown> | null = null;
    if (verb === "get" && args[0] === "url") result = { url: s.url };
    else if (verb === "get" && args[0] === "title") result = { title: "test page" };
    // The T-857 element probe (browser.gate.ts probeCall): a box, no name, and a selector starting @pw is a password field.
    else if (verb === "get" && args[0] === "box" && args[1]) result = { x: 10, y: 20, width: 100, height: 30 };
    else if (verb === "get" && args[0] === "text" && args[1]) result = { text: "" };
    else if (verb === "get" && args[0] === "attr" && args[1]) result = { value: args[2] === "type" ? (args[1].startsWith("@pw") ? "password" : "text") : "" };
    else if (verb === "screenshot" && args[0]) {
      screenshot(args[0]);
      result = { path: args[0] };
    } else if (verb === "eval" && args[0]?.includes("matchMedia")) result = { result: JSON.stringify({ href: s.url, scheme: "light" }) };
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

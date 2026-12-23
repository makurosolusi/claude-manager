import type { Approval } from "../../host/approvals.ts";
import type { Act } from "./approval.rules.ts";
import { knownActs } from "./approval.sentence.ts";
import { plural } from "./format.ts";
import type { ToolCall } from "./managers.model.ts";

// What an answer did that cannot be undone, or put something on the computer, without asking him (S4). The approval card's rules read
// the recorded commands; a step they do not know is not mentioned.

export interface RiskLine { text: string; /** The commands behind it, in order. */ list: string[]; deletes: boolean }

/** First word of an act, as something that happened. An act that starts with another word is left out. */
const PAST: Record<string, string> = {
  Delete: "Deleted", Install: "Installed", Remove: "Removed", Replace: "Replaced", Publish: "Published", Merge: "Merged", Throw: "Threw", Go: "Went", Send: "Sent", Run: "Ran",
  Start: "Started", Write: "Wrote", Ask: "Asked", Upload: "Uploaded", Close: "Closed",
};
/** Acts that are counted together: how many of what each one stands for. */
const COUNTED: readonly [RegExp, string, string][] = [
  [/^Delete the file /, "Deleted", "file"], [/^Delete the folder /, "Deleted", "folder"], [/^Delete (\d+) files or folders$/, "Deleted", "file or folder"],
  [/^Install the package /, "Installed", "package"], [/^Install (\d+) packages/, "Installed", "package"],
];
const PLURALS: Record<string, string> = { "file or folder": "files or folders" };
const COMMAND_MAX = 200;

const risky = (a: Act): boolean => a.final || a.verb === "Install";
const commandOf = (c: ToolCall): string => (c.name === "Bash" ? String((c.input as { command?: unknown } | null)?.command ?? "") : "");
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function past(say: string): string | null {
  const push = /^Send commits(?: and tags)? to (.+)$/.exec(say)?.[1];
  if (push) return `Pushed to ${push}`;
  const [first = "", ...rest] = say.split(" ");
  return PAST[first] ? [PAST[first], ...rest].join(" ").replace(" and throw away ", " and threw away ") : null;
}

/** The thread is drawn again at every word of an answer: one reading per command. */
const readings = new WeakMap<object, Act[]>();
function riskyActs(c: ToolCall, command: string): Act[] {
  const known = readings.get(c.input as object);
  if (known) return known;
  const acts = knownActs(command).filter(risky);
  readings.set(c.input as object, acts);
  return acts;
}

/** One line for what `calls` did, or null. A call he said yes to himself is no news, and one that failed did not do it. */
export function riskLine(calls: readonly ToolCall[], approvals: readonly Pick<Approval, "tool" | "input" | "status">[] = []): RiskLine | null {
  const asked = new Set(approvals.filter((a) => a.tool === "Bash" && a.status === "allowed").map((a) => String(a.input.command ?? "")));
  const counts = new Map<string, number>();
  const others = new Set<string>();
  const list: string[] = [];
  for (const c of calls) {
    const command = commandOf(c);
    if (c.status !== "done" || !command || asked.has(command)) continue;
    let hit = false;
    for (const { say } of riskyActs(c, command)) {
      const [re, verb, noun] = COUNTED.find(([r]) => r.test(say)) ?? [];
      const words = re ? null : past(say);
      if (!re && !words) continue;
      hit = true;
      if (re) counts.set(`${verb} ${noun}`, (counts.get(`${verb} ${noun}`) ?? 0) + Number(re.exec(say)?.[1] ?? 1));
      else others.add(words!);
    }
    if (hit) list.push(command.length > COMMAND_MAX ? `${command.slice(0, COMMAND_MAX)}…` : command);
  }
  const counted = [...counts].map(([k, n]) => { const at = k.indexOf(" "); const noun = k.slice(at + 1); return `${k.slice(0, at)} ${plural(n, noun, PLURALS[noun])}`; });
  const parts = [...counted, ...others];
  return parts.length ? { text: parts.map((p, i) => (i ? lower(p) : p)).join(", "), list, deletes: parts.some((p) => p.startsWith("Deleted")) } : null;
}

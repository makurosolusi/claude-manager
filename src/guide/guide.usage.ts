import type { Command } from "../commands/command.types.ts";

// The one source of command syntax is each command's usage text. This reads its synopsis lines and fills them in, so every
// example the guide, the skill and the error hints show follows the real usage and can't go stale.

type Node = { word: string } | { opt: Node[] };

/** One synopsis line: `key` = the command and its literal subcommand ("grant", "grant list"). */
export interface Synopsis { key: string; nodes: Node[] }

/** Values for `<placeholders>`; a `<command> <name>` entry wins over a plain one. A missing one fails the unit test. */
const FILL: Record<string, string> = {
  row: "coder", "cap,...": "git", capability: "shell", role: "coder", "role|name": "coder", name: "coder", id: "11111111-2222-4333-8444-555555555555",
  "report-id": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", managerId: "11111111-2222-4333-8444-555555555555", taskId: "task-1", "id...": "1111-2222", "path...": "~/old-work", dir: ".", usd: "30",
  text: "Run bun test before every commit", app: "Mail", "app read text": "my-tool", "why, 10+ chars": "the brief needs it to commit its own work", "what it runs": "git commit", "what to reach": "work out 2+3 in Calculator", "desktop job goal": "work out 2+3 in Calculator",
  ts: "1766050200000", min: "30", duration: "30m", d: "granted", "policy d": "allow", r: "coder", s: "decisions", why: "the owner asked for it", "brain id": "b1", "remind id": "r1", "jobs id": "j1", when: "tomorrow 9am", "words...": "deploy", "cmd...": "true", cmd: "true", "glob,...": '"~/notes/**"', t: "work",
  link: "cm-link:7K3QABCDEFGH0000-ABCDEFGH23456789", device: "air-malik",
  "model-id": "claude-opus-5-5", label: "noc-1", addr: "127.0.0.1", n: "50", "dashboard n": "5757", "agent|family|stop": "agent", lines: "50", "roles add name": "ui-ux", "roles rm name": "ui-ux", "divisions add name": "frontend", "divisions edit name": "frontend", "divisions rm name": "frontend",
  "divisions assign name": "frontend", "divisions unassign name": "frontend", "divisions default name": "frontend", "roles enable name": "writer",
  "roles set tier": "work", "feedback triage status": "done", "roles add text": "Designs UI layouts", "grant revoke id": "11111111-2222-4333-8444-555555555555",
  "policy apply strict": "balanced", "decisions add granted": "declined", date: "2026-11-01","topic": "grants", "command": "grant", "topic|command": "grants", preset: "balanced", manager: "11111111-2222-4333-8444-555555555555", task: "task-1", "globs": "none", level: "low", tier: "think", port: "5757", division: "backend",
  session: "11111111-2222-4333-8444-555555555555", c: "blue", m:"fable", path: "./prompt.md", "minutes east of UTC": "420",
  agent: "coder", op: "agents.list", "app change op": "claude.plugins-refresh", "dir,...": "./old-work", "id,...": "11111111-2222-4333-8444-555555555555", cursor: "100", time: "2026-11-01T10:00:00.000Z",
  key: "-work-shop", model: "claude-opus-5-5", color: "blue", code: "orphans-stopped", event: "Stop", "file id": "0123456789abcdef", sha: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","plugin@marketplace": "tool@market", NAME: "FOO",
  "claude set key": "language", "claude set value": "Indonesian", days: "90", batch: "all", "pid,...": "4242", "config key": "hostMaxManagers", "config path": "/bin/sh", "config value": "8", "agents create text": "Designs UI layouts", "agents create name": "ui-ux", "agents edit name": "ui-ux", "claude new name": "deploy",
  "preset show preset": "plan", "preset use preset": "plan", "preset create preset": "plan", "preset edit preset": "Review", "preset delete preset": "Review", "preset name": "Review", "permission mode": "plan", "agent.cap=decision,...|none": "coder.push=deny",
  "rethink ref": "T-12", "rethink n": "2", "rethink save path": "./note.md", "rethink result sentence": "The page stays white there too.", "rethink skip sentence": "This is a new wish on an old request.",
  "tasks close T-n,...": "T-12,T-13", "app read task": "T-12", "commit or check": "a1b2c3d", url: "http://127.0.0.1:8080/", ref: "@e1", profile: "coder", version: "3.20.0", remote: "noc-1", node: "noc-1", local: "3000", "remote-port": "3000", h: "localhost",
  "0-1": "0.5", file: "./ding.mp3", "event|sound": "confirm", "sound|off": "system:Glass", "sounds set event": "confirm", "hire ref": "my-plugin:code-reviewer", "market url": "https://agents.example.com", "market query": "review", "market author/slug": "acme/code-reviewer", "market name": "ghost", "fire name": "ghost", tab: "memory","open page": "claude", "name=value": "view=advanced", "show path": "/settings/notifications", "show text": "Notification sounds", "speak voice": "F2",
  "short-name": "Dark mode", "short name": "Dark mode", "title in Indonesian": "Mode gelap", words: "this month", header: "Cost", "steps as JSON": '[{"op":"look"}]', sentence: "every day at 7 send me the AI news", "message id": "11111111-2222-4333-8444-555555555555",
};
/** Optional flags an example needs to work as it is (off a terminal, or with something to change). */
const ESSENTIAL: Record<string, string[]> = {
  "budget set": ["--daily"], "roles edit": ["--tier"], "agents create": ["--description"], "sleep on": ["--yes"], "policy apply": ["--yes"], "sessions forget": ["--yes"], hire: ["--yes"], fire: ["--yes"], "market fire": ["--yes"], "brain search": [], "tasks close": ["--evidence"],
};
/** Yes/no flags where an example says no: copied as it is, it must not claim a riskier action than it is. */
const CAREFUL_NO = ["--outside-project", "--secrets"];
const LITERAL: Record<string, string> = { "T-n": "T-12","<A,B|none>": "Read,Grep", "<A,B>": "Read,Grep", "A,B": "Read,Grep", "A,B|all": "Read,Grep", "A,B|none": "Bash", "a,b|none": "screenshot,ui-check", "<a,b|none>": "screenshot,ui-check" };

function parse(text: string): Node[] {
  let i = 0;
  const list = (close: boolean): Node[] => {
    const out: Node[] = [];
    let word = "";
    const push = () => { if (word) out.push({ word }); word = ""; };
    for (; i < text.length; i++) {
      const c = text[i]!;
      const end = c === '"' || c === "'" ? text.indexOf(c, i + 1) : c === "<" ? text.indexOf(">", i) : -1;
      if (end > i) { word += text.slice(i, end + 1); i = end; }
      else if (c === "[") { push(); i++; out.push({ opt: list(true) }); }
      else if (c === "]" && close) { push(); return out; }
      else if (c === " ") push();
      else word += c;
    }
    push();
    return out;
  };
  return list(false);
}

const isLiteral = (w: string) => /^[a-z][a-z-]*$/.test(w);

/** `policy enable | disable` and `stop|pause|resume` read as one synopsis each. */
function branches(nodes: Node[]): Node[][] {
  const bar = nodes.findIndex((n) => "word" in n && n.word === "|");
  if (bar > 0 && bar + 1 < nodes.length) {
    const cut = (keep: number) => nodes.filter((_, k) => k < bar - 1 || k === keep || k > bar + 1);
    return [...branches(cut(bar - 1)), ...branches(cut(bar + 1))];
  }
  // `tier [set <tier> <model>]` is two commands: `tier` and `tier set ...`.
  const sub = nodes.findIndex((n, k) => k === 1 && "opt" in n && n.opt.length > 1 && "word" in n.opt[0]! && isLiteral(n.opt[0].word));
  if (sub > 0) return [nodes.filter((_, k) => k !== sub), nodes.flatMap((n, k) => (k === sub ? (n as { opt: Node[] }).opt : [n]))];
  const alt = nodes.findIndex((n, k) => k > 0 && k < 3 && "word" in n && /^[a-z-]+(\|[a-z-]+)+$/.test(n.word));
  if (alt < 0) return [nodes];
  return (nodes[alt] as { word: string }).word.split("|").map((word) => nodes.map((n, k) => (k === alt ? { word } : n)));
}

function keyOf(nodes: Node[]): string {
  const words: string[] = [];
  for (const n of nodes) {
    if (!("word" in n) || !isLiteral(n.word) || (words.length === 2)) break;
    words.push(n.word);
  }
  return words.join(" ");
}

/** The synopsis lines of one command's usage text, in order. */
export function synopses(c: Pick<Command, "name" | "usage">): Synopsis[] {
  const lines = c.usage.replaceAll("\\\n", " ").split("\n");
  const found: { text: string; own: boolean }[] = [];
  let open = -1;
  for (const line of lines) {
    const m = new RegExp(`^(Usage: | +)(claude-manager )?(${c.name}(?: .*)?)$`).exec(line);
    // "  <flags>" right under a synopsis continues it; a description line doesn't start with a flag.
    const more = open >= 0 && /^ +(?:\[--|--(?![\w-]+:))/.test(line) && (/^ +\[/.test(line) || line.search(/\S/) < 20);
    if (m) open = found.push({ text: m[3]!.replace(/(?<=\S) {2,}.*$/, "").replace(/ +\(.*$/, ""), own: !m[2] }) - 1;
    else if (more) found[open]!.text += ` ${line.trim().replace(/(?<=\S) {2,}.*$/, "")}`;
    else open = -1;
    if (/^Examples?:/.test(line)) break; // examples are checked as examples, they are not syntax
  }
  // A `<subcommand>` header is only the syntax when no line under it spells the subcommands out.
  const list = found.some((f) => f.own) ? found.filter((f) => f.own) : found;
  const out = list.flatMap((f) => branches(parse(f.text.replace(/ ?\[(?:options|subcommand)\]/g, ""))));
  return out.map((nodes) => ({ key: keyOf(nodes), nodes })).filter((s) => s.key.startsWith(c.name));
}

export interface FillOptions {
  /** Fill only optional groups this returns true for; default: the essential ones. */
  opt?: (group: string, index: number) => boolean;
  /** The words the caller typed after the subcommand: reused for the positional placeholders they fit. */
  given?: string[];
  known?: (name: string, value: string) => boolean;
}

/** The synopsis as one concrete, correct command line, without the program name. */
export function fill(s: Synopsis, o: FillOptions = {}): string {
  const given = (o.given ?? []).filter((w) => !w.startsWith("-"));
  let pos = 0;
  let index = 0;
  const placeholder = (raw: string): string => {
    const [first = ""] = raw.split("|");
    const names = [`${s.key} ${first}`, `${s.key.split(" ")[0]} ${first}`, raw, first];
    const value = names.map((n) => FILL[n]).find((v) => v !== undefined);
    if (value !== undefined) return value;
    return /^[\w-]+$/.test(first) && raw.includes("|") ? first : `<${raw}>`;
  };
  const word = (w: string, positional: boolean): string => {
    if (LITERAL[w]) return LITERAL[w];
    const quoted = /^"<?(.*?)>?"$/.exec(w);
    if (quoted) {
      const value = FILL[`${s.key} ${quoted[1]}`] ?? FILL[quoted[1]!];
      return value ? `"${value}"` : w;
    }
    const ph = /^<([^>]+)>(?:\|.*)?$/.exec(w);
    if (!ph && /<[^>]+>/.test(w)) { if (positional) pos++; return w.replace(/<([^>]+)>/g, (_, raw: string) => placeholder(raw)); } // `<local>:<remote-port>`: each part
    if (!ph) return w.includes("|") ? w.split("|")[0]! : w;
    const typed = positional ? given[pos++] : undefined;
    const value = placeholder(ph[1]!);
    if (typed && /^[\w.:,-]+$/.test(typed) && o.known?.(ph[1]!, typed)) return typed;
    return /^[^\s"]+$/.test(value) || value.startsWith('"') ? value : `"${value}"`;
  };
  const walk = (nodes: Node[]): string[] => {
    const out: string[] = [];
    for (const n of nodes) {
      if ("opt" in n) {
        const head = n.opt[0] && "word" in n.opt[0] ? n.opt[0].word : "";
        const take = o.opt ? o.opt(head, index++) : (ESSENTIAL[s.key] ?? []).some((f) => head.split("|")[0] === f || head === f);
        if (take) out.push(...walk(n.opt).map((w) => w.replace(/^([a-z]+)\.\.\.$/, "fix the failing tests")));
        continue;
      }
      if (n.word === "|" || n.word === "...") break;
      const prev = out.at(-1) ?? "";
      out.push(n.word === "yes|no" && CAREFUL_NO.includes(prev) ? "no" : word(n.word, !prev.startsWith("--")));
      if (/^<[^>]*>\|--/.test(n.word)) break; // `--tier <t>|--pin <m>`: the first alternative only
    }
    return out;
  };
  return walk(s.nodes).join(" ");
}

/** Every concrete line a piece of syntax text stands for: the plain one, then one per optional part. Placeholders are filled. */
export function expand(text: string): string[] {
  return branches(parse(text.trim())).flatMap((nodes) => {
    const s: Synopsis = { key: keyOf(nodes), nodes };
    const need = (head: string) => (ESSENTIAL[s.key] ?? []).some((f) => head.split("|")[0] === f);
    const n = nodes.filter((x) => "opt" in x).length;
    return [...new Set([fill(s), ...Array.from({ length: n }, (_, k) => fill(s, { opt: (head, i) => i === k || need(head) }))])];
  });
}

/** Every concrete line of a command's synopses (see `expand`), for the test that runs them all. */
export const expandUsage = (c: Pick<Command, "name" | "usage">): string[] =>
  synopses(c).flatMap((s) => expand(textOf(s.nodes)));

const textOf = (nodes: Node[]): string => nodes.map((n) => ("word" in n ? n.word : `[${textOf(n.opt)}]`)).join(" ");

/** One correct example per synopsis, keyed by its command words; the first synopsis of a key wins. */
export function examples(commands: readonly Pick<Command, "name" | "usage">[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of commands.flatMap(synopses)) if (!out.has(s.key)) out.set(s.key, fill(s));
  return out;
}

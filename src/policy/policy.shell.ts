// One pass over a shell command: the simple commands it runs, with quotes resolved. Text is never a command: heredoc
// bodies, comments, quoted words. Hook fast path: no imports.
// ponytail: a seat belt, not a sandbox. Variables, aliases, functions and scripts on disk are not followed.

/** One simple command: its words, and the files it redirects from or to. `raw` words keep launchers and assignments. */
export interface Call { argv: string[]; raw: string[]; ins: string[]; outs: string[] }

const MAX_DEPTH = 20;
const OPERATORS = " \t\n;&|()<>";
const ASSIGN_RE = /^[A-Za-z_]\w*\+?=/;
const KEYWORDS = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{", "time"]);
/** Programs that run the rest of their words, with the options that take a separate value. */
const LAUNCHERS: Record<string, string[]> = {
  sudo: ["-u", "-g"], env: ["-u", "-C"], nohup: [], timeout: ["-s", "-k"], nice: ["-n"], xargs: ["-I", "-n", "-P", "-L", "-d"],
  command: [], exec: ["-a"], npx: ["-p"], bunx: [], pnpx: [], caffeinate: [],
};
const SHELL_RE = /^(?:sh|bash|zsh|dash|ksh)$/;

/** Program name of a command word: last `/` or `\\` segment, lower case, without a Windows `.exe/.cmd/.bat/.com` (case-insensitive file systems run `RM` and `CLAUDE-MANAGER.EXE` too). */
export const baseName = (word: string) =>
  word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1).toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, "");

/** Reads `text` into calls, launchers unwrapped (`sudo`, `env X=1`, `sh -c '…'`). */
export function shellCalls(text: string, depth = 0): Call[] {
  const out: Call[] = [];
  let i = 0;

  const run = (end: "" | ")" | "`", level: number): void => {
    let call: Call = { argv: [], raw: [], ins: [], outs: [] };
    let word: string | null = null;
    let redirect: "ins" | "outs" | "skip" | null = null;
    const heredocs: string[] = [];
    const add = (s: string) => void (word = (word ?? "") + s);
    const endWord = () => {
      if (word === null) return;
      if (redirect === null) call.raw.push(word);
      else if (redirect !== "skip") call[redirect].push(word);
      redirect = word = null;
    };
    const endCall = () => {
      endWord();
      redirect = null;
      if (call.raw.length || call.ins.length || call.outs.length) out.push(call);
      call = { argv: [], raw: [], ins: [], outs: [] };
    };
    const nested = (close: ")" | "`", skip: number) => {
      i += skip;
      if (level >= MAX_DEPTH) return void (i = text.length);
      run(close, level + 1);
      add("$()");
    };
    const expansion = (): boolean => {
      if (text.startsWith("$((", i)) {
        const close = text.indexOf("))", i);
        add("0");
        i = close < 0 ? text.length : close + 2;
      } else if (text.startsWith("$(", i)) nested(")", 2);
      else if (text[i] === "`" && end !== "`") nested("`", 1);
      else return false;
      return true;
    };
    const doubleQuoted = () => {
      i++;
      add("");
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") {
          if (text[i + 1] !== "\n") add(text[i + 1] ?? "");
          i += 2;
        } else if (!expansion()) add(text[i++]!);
      }
      i++;
    };
    const skipHeredocs = () => {
      for (const delim of heredocs.splice(0)) {
        while (i < text.length) {
          const nl = text.indexOf("\n", i);
          const line = text.slice(i, nl < 0 ? text.length : nl);
          i = nl < 0 ? text.length : nl + 1;
          if (line.trim() === delim) break;
        }
      }
    };
    const readHeredocDelim = () => {
      i += text[i + 2] === "-" ? 3 : 2;
      while (text[i] === " ") i++;
      let delim = "";
      for (; i < text.length && !OPERATORS.includes(text[i]!); i++) if (!"'\"\\".includes(text[i]!)) delim += text[i];
      if (delim) heredocs.push(delim);
    };

    while (i < text.length) {
      const c = text[i]!;
      if (c === end) break;
      if (c === "\\") {
        if (text[i + 1] !== "\n") add(text[i + 1] ?? "");
        i += 2;
      } else if (c === "'") {
        const close = text.indexOf("'", i + 1);
        add(text.slice(i + 1, close < 0 ? text.length : close));
        i = close < 0 ? text.length : close + 1;
      } else if (c === '"') doubleQuoted();
      else if (expansion()) continue;
      else if (c === "#" && word === null) {
        while (i < text.length && text[i] !== "\n") i++;
      } else if (c === "\n") {
        endCall();
        i++;
        skipHeredocs();
      } else if (c === "&" && text[i + 1] === ">") {
        endWord();
        redirect = "outs";
        i += text[i + 2] === ">" ? 3 : 2;
      } else if (c === "<" || c === ">") {
        if (word !== null && /^\d+$/.test(word)) word = null;
        endWord();
        if (text.startsWith("<<<", i)) (redirect = "skip"), (i += 3);
        else if (text.startsWith("<<", i)) readHeredocDelim();
        else if (text[i + 1] === "(") nested(")", 2);
        else {
          const fd = /^[<>]&(?:\d+|-)/.exec(text.slice(i, i + 8));
          if (fd) i += fd[0].length;
          else {
            redirect = c === "<" ? "ins" : "outs";
            i += /[>|&]/.test(text[i + 1] ?? "") ? 2 : 1;
          }
        }
      } else if (c === "(" && end === ")" && level < MAX_DEPTH) {
        endCall();
        i++;
        run(")", level + 1);
      } else if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")") {
        endCall();
        i++;
      } else if (c === " " || c === "\t") {
        endWord();
        i++;
      } else {
        add(c);
        i++;
      }
    }
    endCall();
    i++; // the closing `)` or backtick
  };

  while (i < text.length) run("", 0);
  return depth > MAX_DEPTH ? out : out.flatMap((c) => unwrap(c, depth));
}

/** The call with assignments, keywords and launchers removed; `sh -c` and `eval` become the calls of their script. */
function unwrap(call: Call, depth: number): Call[] {
  let a = call.raw;
  for (;;) {
    const head = a[0];
    if (head === undefined) break;
    const name = baseName(head);
    if (ASSIGN_RE.test(head) || KEYWORDS.has(head)) {
      a = a.slice(1);
      continue;
    }
    if (name === "eval") return shellCalls(a.slice(1).join(" "), depth + 1);
    if (SHELL_RE.test(name)) {
      const c = a.findIndex((w, n) => n > 0 && /^-[a-z]*c$/.test(w));
      if (c > 0 && a[c + 1]) return [...shellCalls(a[c + 1]!, depth + 1), { ...call, argv: [name] }];
    }
    const values = Object.hasOwn(LAUNCHERS, name) ? LAUNCHERS[name]! : null;
    if (!values) break;
    let n = 1;
    while (a[n]?.startsWith("-")) n += values.includes(a[n]!) ? 2 : 1;
    if (name === "timeout") n++;
    a = a.slice(n);
  }
  return [{ ...call, argv: a }];
}

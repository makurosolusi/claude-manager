// One pass over a shell command: the simple commands it runs, with quotes resolved. Text is never a command: heredoc
// bodies, comments, quoted words. `withScripts` adds what a shell, `find -exec` or `trap` is given to run. Hook fast path: no imports.
// ponytail: a seat belt, not a sandbox. Variables (`$x`, `%x%`, `$env:x`), aliases, functions, scripts on disk, stdin fed
// to a shell by a pipe, launchers not listed in `LAUNCHERS`, scripts nested deeper than `SCRIPT_DEPTH` and
// `Start-Process -ArgumentList` are not followed, and a `trap` is read from the folder it stands in, not the last one; policy.three asks when such a call names the binary or the state folder. PowerShell `&`, `.` and `iex` given an expression are unreadable (opaque).

/** One simple command: its words, and the files it redirects from or to. `raw` words keep launchers and assignments. */
export interface Call {
  argv: string[]; raw: string[]; ins: string[]; outs: string[];
  /** Heredoc bodies and here-strings, as text. `live`: the shell still runs the `$(…)` in it (an unquoted delimiter). */
  docs?: { text: string; live: boolean }[];
  /** Runs code the parser cannot read (`powershell -EncodedCommand`, `-Command -`): the policy asks. */
  opaque?: true;
  /** The sh subshells the call runs in (`1`, `1.2`): a `cd` inside ends with them. */
  group?: string;
}
/** Quoting rules: POSIX sh (Bash tool, Git Bash), PowerShell (`\` is literal, `` ` `` escapes), cmd (`^` escapes, `'` and `#` are text). */
export type Dialect = "sh" | "ps" | "cmd";

const MAX_DEPTH = 20;
/** Scripts in scripts (`find -exec find -exec …`): each level reads its text again. */
const SCRIPT_DEPTH = 6;
const OPERATORS = " \t\n;&|()<>";
/** A redirect to a host and port opens a connection, no file (bash). */
const NET_PATH = /^\/dev\/(?:tcp|udp)\/[^/]+\/[^/]+$/;
const ASSIGN_RE = /^[A-Za-z_]\w*\+?=/;
const KEYWORDS = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{"]);
const TIMEOUT_VALUES = ["-s", "-k", "--signal", "--kill-after"];
/** Programs that run the rest of their words, with the options that take a separate value. */
const LAUNCHERS: Record<string, string[]> = {
  sudo: ["-u", "-g", "--user", "--group"], doas: ["-u", "-C"], env: ["-u", "-C", "--unset", "--chdir"], nohup: [], timeout: TIMEOUT_VALUES, gtimeout: TIMEOUT_VALUES,
  nice: ["-n", "--adjustment"], xargs: ["-I", "-n", "-P", "-L", "-d"], command: [], builtin: [], exec: ["-a"], npx: ["-p"], bunx: [], pnpx: [], caffeinate: [], call: [],
  wsl: ["-d", "--distribution", "-u", "--user", "--cd"], stdbuf: ["-i", "-o", "-e"], setsid: [], ionice: ["-c", "-n", "-p"], time: ["-f", "-o"], arch: ["-arch"],
  busybox: [], chronic: [], unbuffer: [], noglob: [], nocorrect: [],
};
/** Launchers that hand their words to a shell, joined, as `eval` does. */
const JOINERS: Record<string, string[]> = { watch: ["-n", "--interval"], parallel: ["-j", "--jobs"] };
/** The index of the first word after the options. */
const operand = (a: string[], values: string[]) => {
  let n = 1;
  while (a[n]?.startsWith("-")) n += values.includes(a[n]!) ? 2 : 1;
  return n;
};
const SHELL_RE = /^(?:sh|bash|zsh|dash|ksh)$/;
/** PowerShell parameters (any unambiguous prefix, `-` or `/`) that take a value, and their aliases. */
const PS_VALUE_PARAMS = ["executionpolicy", "windowstyle", "workingdirectory", "version", "inputformat", "outputformat", "configurationname", "configurationfile", "custompipename", "settingsfile"];
const PS_VALUE_ALIASES = ["ep", "ex", "wd", "of", "if", "w", "v", "o"];
const prefixOf = (p: string, full: string, min: number) => p.length >= min && full.startsWith(p);
/** Nested `start`s read both ways (2^n calls): deeper ones are read once. */
const START_DEPTH = 4;
const noSwitches = (w: string[]) => {
  const k = w.findIndex((x) => !x.startsWith("/"));
  return k < 0 ? [] : w.slice(k);
};

/** Program name of a command word: last `/` or `\\` segment, lower case, without a Windows `.exe/.cmd/.bat/.com` (case-insensitive file systems run `RM` and `CLAUDE-MANAGER.EXE` too). */
export const baseName = (word: string) =>
  word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1).toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, "");

/** Reads `text` into calls, launchers unwrapped (`sudo`, `env X=1`, `sh -c '…'`, `cmd /c`, `powershell -Command`). */
export function shellCalls(text: string, dialect: Dialect = "sh", depth = 0): Call[] {
  const out: Call[] = [];
  let i = 0;
  const escape = dialect === "sh" ? "\\" : dialect === "ps" ? "`" : "^";
  let subshells = 0;
  const child = (group: string) => (dialect !== "sh" ? "" : `${group && `${group}.`}${++subshells}`);

  const run = (end: "" | ")" | "`", level: number, outer = ""): void => {
    let group = outer;
    let call: Call = { argv: [], raw: [], ins: [], outs: [] };
    let word: string | null = null;
    let redirect: "ins" | "outs" | "skip" | null = null;
    const heredocs: { delim: string; live: boolean; docs: NonNullable<Call["docs"]> }[] = [];
    const add = (s: string) => void (word = (word ?? "") + s);
    const endWord = () => {
      if (word === null) return;
      if (redirect === null) call.raw.push(word);
      else if (redirect === "skip") (call.docs ??= []).push({ text: word, live: false });
      else call[NET_PATH.test(word) ? "ins" : redirect].push(word);
      redirect = word = null;
    };
    const endCall = () => {
      endWord();
      redirect = null;
      if (call.raw.length || call.ins.length || call.outs.length) out.push(group ? { ...call, group } : call);
      call = { argv: [], raw: [], ins: [], outs: [] };
    };
    const nested = (close: ")" | "`", skip: number) => {
      i += skip;
      if (level >= MAX_DEPTH) return void (i = text.length);
      run(close, level + 1, child(group));
      add("$()");
    };
    const expansion = (): boolean => {
      if (dialect === "cmd") return false;
      if (dialect === "sh" && text.startsWith("$((", i)) {
        const close = text.indexOf("))", i);
        add("0");
        i = close < 0 ? text.length : close + 2;
      } else if (text.startsWith("$(", i)) nested(")", 2);
      else if (dialect === "sh" && text[i] === "`" && end !== "`") nested("`", 1);
      else return false;
      return true;
    };
    const doubleQuoted = () => {
      i++;
      add("");
      while (i < text.length && text[i] !== '"') {
        // sh keeps a `\` before anything but $ ` " \ newline ("C:\x" stays C:\x); cmd has no escape inside quotes.
        if ((dialect === "sh" && text[i] === "\\" && '$`"\\\n'.includes(text[i + 1] ?? "")) || (dialect === "ps" && text[i] === "`")) {
          if (text[i + 1] !== "\n") add(text[i + 1] ?? "");
          i += 2;
        } else if (!expansion()) add(text[i++]!);
      }
      i++;
    };
    const readHeredocs = () => {
      for (const { delim, live, docs } of heredocs.splice(0)) {
        const start = i;
        let end = text.length;
        while (i < text.length) {
          const nl = text.indexOf("\n", i);
          const line = text.slice(i, nl < 0 ? text.length : nl);
          const at = i;
          i = nl < 0 ? text.length : nl + 1;
          if (line.trim() !== delim) continue;
          end = at;
          break;
        }
        docs.push({ text: text.slice(start, end), live });
      }
    };
    const readHeredocDelim = () => {
      i += text[i + 2] === "-" ? 3 : 2;
      while (text[i] === " ") i++;
      const start = i;
      while (i < text.length && !OPERATORS.includes(text[i]!)) i++;
      const spelled = text.slice(start, i);
      const delim = spelled.replace(/['"\\]/g, "");
      if (delim) heredocs.push({ delim, live: delim === spelled, docs: (call.docs ??= []) });
    };

    while (i < text.length) {
      const c = text[i]!;
      if (c === end) break;
      if (c === escape) {
        if (text[i + 1] !== "\n" && !(dialect === "cmd" && text[i + 1] === "\r")) add(text[i + 1] ?? "");
        i += 2;
      } else if (dialect === "ps" && text.startsWith("<#", i)) {
        const close = text.indexOf("#>", i + 2);
        i = close < 0 ? text.length : close + 2;
      } else if (dialect === "ps" && text.startsWith("${", i)) {
        const close = text.indexOf("}", i);
        add(text.slice(i, close < 0 ? text.length : close + 1)); // `${env:USERPROFILE}` is one word
        i = close < 0 ? text.length : close + 1;
      } else if (dialect === "ps" && word === null && /^--%(?:\s|$)/.test(text.slice(i, i + 4))) {
        // Stop-parsing: the rest of the line goes to the program as plain words.
        const stop = text.slice(i + 3).search(/[\n|]/);
        const rest = stop < 0 ? text.slice(i + 3) : text.slice(i + 3, i + 3 + stop);
        call.raw.push(...rest.split(/\s+/).filter(Boolean));
        i += 3 + rest.length;
      } else if (dialect === "ps" && c === "&" && text[i + 1] !== "&" && word === null && !call.raw.length) {
        call.raw.push("&"); // the call operator, read in unwrap
        i++;
      } else if (dialect === "ps" && c === "(" && word !== null && /\]::\w+$/.test(word)) {
        endWord(); // `[IO.File]::ReadAllText('.env')`: the arguments are this call's words
        i++;
      } else if (c === "'" && dialect !== "cmd") {
        const close = text.indexOf("'", i + 1);
        add(text.slice(i + 1, close < 0 ? text.length : close));
        i = close < 0 ? text.length : close + 1;
      } else if (c === '"') doubleQuoted();
      else if (expansion()) continue;
      else if (c === "#" && word === null && dialect !== "cmd") {
        while (i < text.length && text[i] !== "\n") i++;
      } else if (c === "\n") {
        endCall();
        i++;
        readHeredocs();
      } else if (c === "&" && text[i + 1] === ">") {
        endWord();
        redirect = "outs";
        i += text[i + 2] === ">" ? 3 : 2;
      } else if (c === "<" || c === ">") {
        if (word !== null && /^\d+$/.test(word)) word = null;
        endWord();
        if (dialect === "sh" && text.startsWith("<<<", i)) (redirect = "skip"), (i += 3);
        else if (dialect === "sh" && text.startsWith("<<", i)) readHeredocDelim();
        else if (text[i + 1] === "(") nested(")", 2);
        else {
          const fd = /^[<>]&(?:\d+|-)/.exec(text.slice(i, i + 8));
          if (fd) i += fd[0].length;
          else {
            redirect = c === "<" && text[i + 1] !== ">" ? "ins" : "outs"; // `<>` opens for reading and writing
            i += /[>|&]/.test(text[i + 1] ?? "") ? 2 : 1;
          }
        }
      } else if (c === "(" && end === ")" && level < MAX_DEPTH) {
        endCall();
        i++;
        run(")", level + 1, child(group));
      } else if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || (dialect === "ps" && (c === "{" || c === "}"))) {
        endCall();
        if (c === "(") group = child(group);
        else if (c === ")" && group !== outer) group = group.slice(0, Math.max(0, group.lastIndexOf(".")));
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
  return depth > MAX_DEPTH ? out : out.flatMap((c) => inGroup(unwrap(c, depth, dialect), c.group));
}

/** The calls of an unwrapped script stay in the subshell of the call that ran it. */
const inGroup = (calls: Call[], group: string | undefined): Call[] =>
  group ? calls.map((c) => (c.group === group ? c : { ...c, group: c.group ? `${group}.s${c.group}` : group })) : calls;

/** Programs that take code as an argument or on stdin, and the option that gives it as an argument. */
export const INTERPRETERS = /^(?:bun|deno|node|python[\d.]*|ruby|perl|php)$/;
export const CODE_FLAG = /^(?:-[a-zA-Z]*[cepErR]|--(?:eval|print)|eval$)/;

/** What reads its program from stdin: a shell, or an interpreter (`python3 -`, `node`), with no script or code of its own. */
export function runsStdin({ argv: [head = "", ...args], raw }: Call): "shell" | "code" | null {
  const name = baseName(head);
  const first = args.find((w) => !w.startsWith("-") && w !== "run");
  const given = first === undefined || first === "/dev/stdin" || first === "$()"; // `bash <(…)` reads as `$()`
  if (SHELL_RE.test(name)) return !raw.some((w) => /^-[a-z]*c$/.test(w)) && (given || args.some((w) => /^-[a-z]*s[a-z]*$/.test(w))) ? "shell" : null;
  if (name === "source" || name === ".") return args.length && given ? "shell" : null;
  return INTERPRETERS.test(name) && given && !args.some((w) => CODE_FLAG.test(w) || /^(?:-\w*[mvVh]|--(?:version|help))/.test(w)) ? "code" : null;
}

/** A shell given its script on stdin (a heredoc or a here-string). */
export const readsScript = (call: Call) => !!call.docs?.length && runsStdin(call) === "shell";

/** In text the shell expands: an escaped character, which is only text, or a `$(…)` (to its first `)`) or backtick part it runs. */
const LIVE_RE = /\\[\s\S]|\$\([^)]*|`(?:\\[\s\S]|[^`\\])*`?/g;

/** The `$(…)` and backtick parts of an unquoted heredoc that no shell reads: the calling shell runs them, less the escapes it drops. */
function liveParts(call: Call): Call[][] {
  if (readsScript(call)) return [];
  const parts = (call.docs ?? []).flatMap((d) => (d.live ? (d.text.match(LIVE_RE) ?? []) : [])).filter((p) => !p.startsWith("\\"));
  return parts.map((p) => shellCalls(p.startsWith("`") ? p.replace(/^`|`$/g, "").replace(/\\([\\`$])/g, "$1") : p));
}

/** The scripts a call is handed: a heredoc or here-string for a shell, `find -exec`, `trap`. */
function handedScripts(call: Call): Call[][] {
  const { argv, docs = [] } = call;
  const out = readsScript(call) ? docs.map((d) => shellCalls(d.text)) : [];
  const name = baseName(argv[0] ?? "");
  if (name === "trap" && argv.length > 2) out.push(shellCalls(argv.find((w, i) => i > 0 && w !== "--") ?? ""));
  for (let i = 1; name === "find" && i < argv.length; i++) {
    if (!/^-(?:exec|ok)(?:dir)?$/.test(argv[i]!)) continue;
    const start = i + 1;
    while (i < argv.length && argv[i] !== ";" && argv[i] !== "+") i++;
    out.push(unwrap({ argv: [], raw: argv.slice(start, i), ins: [], outs: [] }, 0, "sh"));
  }
  return out;
}

/** The calls, each followed by those of its live parts and scripts, which run in a subshell of their own. */
export function withScripts(calls: Call[], depth = 0): Call[] {
  let n = 0;
  return calls.flatMap((call) => {
    const scripts = depth < SCRIPT_DEPTH ? [...liveParts(call), ...handedScripts(call)] : [];
    return [call, ...scripts.flatMap((inner) => inGroup(withScripts(inner, depth + 1), `${call.group ? `${call.group}.` : ""}h${n++}`))];
  });
}

/** A call with the scripts it is handed and its live parts: each starts in the call's folder, and a `cd` inside moves nothing after the call. */
export interface ScriptedCall { call: Call; scripts: ScriptedCall[][]; live: ScriptedCall[][] }
export const scripted = (calls: Call[], depth = 0): ScriptedCall[] => {
  const inner = (scripts: (call: Call) => Call[][], call: Call) => (depth < SCRIPT_DEPTH ? scripts(call).map((s) => scripted(s, depth + 1)) : []);
  return calls.map((call) => ({ call, scripts: inner(handedScripts, call), live: inner(liveParts, call) }));
};

/** `cmd /c …` and `/k …` (also `/r`, glued `/c…`, other switches first, `//c` from Git Bash): the script, or null. */
function cmdScript(a: string[]): string | null {
  for (let n = 1; n < a.length && a[n]!.startsWith("/"); n++) {
    const m = /\/\/?[ckr]/i.exec(a[n]!);
    if (m) return [a[n]!.slice(m.index + m[0].length), ...a.slice(n + 1)].filter(Boolean).join(" ");
  }
  return null;
}

/** `powershell`/`pwsh` arguments: the script it runs (`-Command`, or the first plain word), "opaque", or null (`-File`, none). */
function psScript(a: string[]): string | "opaque" | null {
  for (let n = 1; n < a.length; n++) {
    const w = a[n]!;
    if (!/^[-/]/.test(w)) return a.slice(n).join(" ");
    const p = w.replace(/^(?:--|-|\/)/, "").toLowerCase();
    if (p === "c" || p === "cwa" || prefixOf(p, "command", 3) || prefixOf(p, "commandwithargs", 3)) return a[n + 1] === "-" ? "opaque" : a.slice(n + 1).join(" ");
    if (p === "e" || p === "ec" || p === "ea" || prefixOf(p, "encodedcommand", 2) || prefixOf(p, "encodedarguments", 2)) return "opaque";
    if (p === "f" || prefixOf(p, "file", 2)) return null;
    if ((PS_VALUE_ALIASES.includes(p) || PS_VALUE_PARAMS.some((full) => prefixOf(p, full, 3))) && a[n + 1] && !/^[-/]/.test(a[n + 1]!)) n++;
  }
  return null;
}

/** The call with assignments, keywords and launchers removed; `sh -c` and `eval` become the calls of their script. */
function unwrap(call: Call, depth: number, dialect: Dialect): Call[] {
  let a = call.raw;
  for (;;) {
    const head = a[0];
    if (head === undefined) break;
    const name = baseName(head);
    if (ASSIGN_RE.test(head) || KEYWORDS.has(head)) {
      a = a.slice(1);
      continue;
    }
    if (name === "eval") return shellCalls(a.slice(1).join(" "), "sh", depth + 1);
    // PowerShell runs what `&`, `.` or `iex` are given; anything but plain text (an expression, `$x`, `$(…)`, a pipe) is unreadable.
    if (dialect === "ps" && (head === "&" || head === ".")) {
      if (a[1] === undefined || a[1].includes("$")) return [{ ...call, argv: a, opaque: true }];
      a = a.slice(1);
      continue;
    }
    if (name === "iex" || name === "invoke-expression") {
      if (a.length < 2 || a.slice(1).some((w) => w.includes("$"))) return [{ ...call, argv: a, opaque: true }];
      return shellCalls(a.slice(1).join(" "), "ps", depth + 1);
    }
    if (SHELL_RE.test(name)) {
      const c = a.findIndex((w, n) => n > 0 && /^-[a-z]*c$/.test(w));
      if (c > 0 && a[c + 1]) return [...shellCalls(a[c + 1]!, "sh", depth + 1), { ...call, argv: [name] }];
    }
    if (name === "cmd") {
      const script = cmdScript(a);
      if (script !== null) return [...shellCalls(script, "cmd", depth + 1), { ...call, argv: [name] }];
    }
    if (name === "powershell" || name === "pwsh") {
      const script = psScript(a);
      if (script === "opaque") return [{ ...call, argv: a, opaque: true }];
      if (script !== null) return [...shellCalls(script, "ps", depth + 1), { ...call, argv: [name] }];
    }
    if (name === "start" && depth < START_DEPTH) {
      // cmd `start ["title"] [/b …] prog args`: the title can't be told from the program once quotes are gone, so read both.
      const first = noSwitches(a.slice(1));
      return [...unwrap({ ...call, raw: first }, depth + 1, dialect), ...unwrap({ ...call, raw: noSwitches(first.slice(1)) }, depth + 1, dialect)];
    }
    // The outer call stays, for its redirects.
    if (Object.hasOwn(JOINERS, name)) return [...shellCalls(a.slice(operand(a, JOINERS[name]!)).join(" "), "sh", depth + 1), { ...call, argv: [name] }];
    if (name === "script") {
      const c = a.findIndex((w, n) => n > 0 && /^(?:-[a-zA-Z]*c|--command)$/.test(w));
      if (c > 0) return [...shellCalls(a[c + 1] ?? "", "sh", depth + 1), { ...call, argv: [name] }];
      const file = operand(a, []);
      if (a[file + 1] === undefined) break;
      call = { ...call, outs: [...call.outs, a[file]!] }; // the typescript it writes
      a = a.slice(file + 1);
      continue;
    }
    const values = Object.hasOwn(LAUNCHERS, name) ? LAUNCHERS[name]! : null;
    if (!values) break;
    const n = operand(a, values) + (values === TIMEOUT_VALUES ? 1 : 0); // the duration
    const report = name === "time" ? a.slice(0, n).indexOf("-o") : -1;
    const written = report > 0 ? a[report + 1] : undefined;
    if (written !== undefined) call = { ...call, outs: [...call.outs, written] };
    a = a.slice(n);
  }
  return [{ ...call, argv: a }];
}

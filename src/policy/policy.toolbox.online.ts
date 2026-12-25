import { baseName, type Call, CODE_FLAG, INTERPRETERS, runsStdin, shellCalls, withScripts } from "./policy.shell.ts";
import { cliWords, gitSub } from "./policy.three.ts";
import { ownWords, reads, SHELLS } from "./policy.toolbox.store.ts";
import { record } from "./policy.toolbox.verbs.ts";
import type { HookInput } from "./policy.types.ts";

// Which shell calls go online, read from their own words: the toolsmith works offline. In code only what loads a network
// module, calls one or opens a URL counts, never a bare word. Limits, not seen: a script file; a program name or address
// put together at run time (`$x`, `$(which curl)`); text piped to a shell or interpreter; a package run by `npx`, `npm
// exec|x|init`, `bun x`, `uvx`, `uv run`, `pipx run` or `go run pkg@v`; other network programs given no URL (`ping`, `dig`,
// `ftp host`, `mosh`, `aws`, `docker pull`, `svn`, `hg`); `git submodule foreach` and git aliases; `fetch` under another
// name in code; what a build downloads by itself. Hook fast path: light imports only.

/** Programs whose only job is to talk to another machine. */
const CLIENTS = /^(?:curl|wget|https?|xh|xhs|iwr|irm|invoke-(?:webrequest|restmethod)|nc|ncat|netcat|socat|telnet|ssh|sftp|gh)$/;
/** These subcommands, after any options. */
const sub = (words: string) => new RegExp(String.raw`^(?:-\S+(?: [^-\s]\S*)? )*(?:${words})(?: |$)`);
/** Programs that go online with these arguments only (the words joined by a space). */
const ONLINE_ARGS: [RegExp, RegExp][] = [
  [/^(?:scp|rsync)$/, /(?:^| )[^-/ ][^/ ]*:/],
  [/^(?:npm|bun|pnpm|yarn)$/, sub("install|i|ci|add|update|upgrade|publish|dlx|create|view|info|show|search|outdated|audit|ping|login|logout|adduser|whoami|fetch")],
  [/^yarn$/, /^$/],
  [/^pip[\d.]*$/, sub("install|download|wheel|index|search")],
  [/^pipx$/, sub("install|install-all|inject|upgrade|upgrade-all|reinstall|reinstall-all")],
  [/^uv$/, sub(String.raw`(?:(?:pip|tool|python)(?: -\S+(?: [^-\s]\S*)?)* )?(?:install|download|upgrade|sync|compile)|add|lock|publish`)],
  [/^brew$/, sub("install|reinstall|upgrade|update|tap|fetch|search")],
  [/^(?:composer|bundle)$/, sub("install|update")],
  [/^go$/, sub("get|install|mod (?:download|tidy)")],
  [/^cargo$/, /^(?:\+\S+ )?(?:-\S+(?: [^-\s]\S*)? )*(?:install|add|update|fetch|search|publish|login|info)(?: |$)/],
  [/^gem$/, sub("install|update|push|fetch|search|outdated")],
  [/^apt(?:-get)?$/, sub("install|update|(?:dist-|full-)?upgrade|download|source")],
  [/^openssl$/, sub("s_client|s_time")],
];
const GIT_ONLINE = /^(?:clone|fetch|pull|push|send-pack|fetch-pack|ls-remote)$/;
/** Git subcommands that go online with these words only; git takes a long option by its first letters. */
const GIT_ONLINE_ARGS = new Map([
  ["remote", / (?:update|prune|show \S+)(?: |$)/], ["submodule", / (?:update|add)(?: |$)/], ["archive", / --r[a-z]*(?:[= ]|$)/],
]);

/** An address as a word of its own, for a program that is no reader: a URL or a git remote. */
const URL_WORD = /^(?:(?:https?|ftp|wss?|git|ssh):\/\/|git@[\w.-]{1,253}:)/i;
/** The shell opens these connections itself, for any program. */
const SHELL_NET = /\/dev\/(?:tcp|udp)\//;
const SCRIPT_FILE =/\.(?:[cm]?[jt]sx?|py|rb|pl|php)$/;
/** `-m`, also after other letters (`-Im`) or with the module attached (`-mpip`). */
const PY_MODULE = /^-[bBdEiIOPqsSuv]*m(.*)$/;
const PY_NET = String.raw`(?:\w*http\w*|urllib(?!\.parse)\d?|requests|ftplib|smtplib|imaplib|poplib|telnetlib|xmlrpc|websockets?|paramiko|webbrowser)`;
/** Python modules that go online when started with `-m`. */
const ONLINE_MODULE = new RegExp(String.raw`^(?:${PY_NET}|wsgiref|twine)(?:\.|$)`);
const QUOTE = "[\"'`]";
/** Code that goes online by itself. The counts are bounded, so a long input is still read once. */
const ONLINE_CODE = [
  // A network module is loaded: JavaScript and Ruby by its quoted name, Python, Perl, options (`-MLWP`, `-rsocket`).
  String.raw`\b(?:require|import|from|getBuiltinModule)\s{0,9}\(?\s{0,9}${QUOTE}(?:node:)?(?:https?|http2|net|tls|dgram|axios|undici|node-fetch|got|ws|socket|open-uri)(?:${QUOTE}|/)`,
  String.raw`\b(?:import|from)\s{1,9}(?:[\w.]{1,99}(?: as \w{1,99})?\s{0,9},\s{0,9}){0,20}(?:${PY_NET}|socket(?:server)?)\b(?!\s+from\b)`,
  String.raw`(?:__import__|import_module)\(\s{0,9}${QUOTE}(?:${PY_NET}|socket)\b`,
  String.raw`(?:\b|-M)(?:LWP|HTTP|Net|IO::Socket)::|(?:\buse\s{1,9}|-M)(?:LWP|Socket|IO::Socket)\b|\b(?:TCP|UDP)Socket\b`,
  String.raw`-r\s?(?:socket|open-uri|net/|https?\b)`,
  // A network call.
  String.raw`(?<![\w$.])fetch\s{0,9}(?:\?\.)?\(|\bfetch\.(?:call|apply|bind)\b|\b(?:globalThis|global|window|self|Bun)\.fetch\b|\[${QUOTE}fetch${QUOTE}\]`,
  String.raw`(?<![\w$.])(?:net|tls|dgram|https?|http2)\.(?:connect|create\w+|request|get|Socket)\s{0,9}\(|\b(?:Bun|Deno)\.connect|\bnew\s{1,9}(?:WebSocket|XMLHttpRequest|EventSource)\b`,
  String.raw`\b(?:p?fsockopen|urlopen|open_connection|create_connection|stream_socket_client|socket_connect|curl_init)\s{0,9}\(|\bURI\.open\b`,
  // A client is started: `execSync("curl …")`, `spawn("sh", ["-c", "curl …"])`, a command in backticks.
  String.raw`(?:(?:exec|spawn|system|popen|Popen|run|call|output|\$|qx|%x)\w{0,20}[\s(\[{]{0,9}(?:["'][\w/]{0,20}sh["'][\s,\[]{1,9}["']-\w{0,9}c["'][\s,]{1,9})?${QUOTE}?|${"`"})\s{0,9}(?:curl|wget|nc|ncat|netcat|socat|telnet|ssh|scp|sftp)\b`,
].map((source) => new RegExp(source));
/** A call with a URL as its first argument, and the functions that only take it as text. */
const URL_CALL = new RegExp(String.raw`(\w{1,40})\s{0,9}\(\s{0,9}(?:\w{1,40}\s{0,9}=\s{0,9})?[rbuf]{0,2}${QUOTE}(?:https?|ftp|wss?):`, "g");
const TEXT_CALL = /^(?:log|info|warn|error|debug|print\w*|puts|p|pp|echo|write|len|length|strlen|(?:starts?|ends?)_?[wW]ith|includes?|(?:last)?indexOf|r?index|r?find|count|r?split|join|concat|\w*replace\w*|g?sub|subn|match\w*|search|test|URL|URI|Url|parse\w*|url(?:parse|split|join)|canParse|stringify|dumps|String|str|repr|\w*encode\w*|\w*quote|escape|push|append|unshift|add|set|has|expect|to[A-Z]\w*|\w*[eE]qual\w*|assert\w*|if|while|return|and|or|not|in|typeof|switch|str_\w+|var_dump|compile|RegExp|format)$/;

const onlineCode = (code: string) =>
  ONLINE_CODE.some((x) => x.test(code)) || [...code.matchAll(URL_CALL)].some((m) => !TEXT_CALL.test(m[1]!));

function goesOnline(call: Call): boolean {
  const { argv, raw, docs = [] } = call;
  const before = raw.length - argv.length;
  if (/^-\w*[vV]/.test(raw[before - 1] ?? "") && baseName(raw[before - 2] ?? "") === "command") return false; // `command -v curl` only looks it up
  const [head = "", ...args] = argv;
  const name = baseName(head);
  const line = args.join(" ");
  if (CLIENTS.test(name) || ONLINE_ARGS.some(([program, words]) => program.test(name) && words.test(line))) return true;
  if (!reads(argv) && cliWords(argv)?.[0] !== "tools" && ownWords({ ...call, docs: [] }).some((w) => URL_WORD.test(w))) return true;
  if (name === "git") return GIT_ONLINE.test(gitSub(args)) || !!GIT_ONLINE_ARGS.get(gitSub(args))?.test(line);
  if (!INTERPRETERS.test(name)) return false;
  if (runsStdin(call) === "code" && docs.some((d) => onlineCode(d.text))) return true;
  const python = name.startsWith("python");
  const code = args.findIndex((w) => CODE_FLAG.test(w) || (python && PY_MODULE.test(w)));
  if (code < 0 || args.slice(0, code).some((w) => SCRIPT_FILE.test(w))) return false;
  const attached = python ? PY_MODULE.exec(args[code]!)?.[1] : undefined;
  if (attached === undefined) return onlineCode(line);
  const module = [...(attached ? [attached] : []), ...args.slice(code + 1)];
  return ONLINE_MODULE.test(module[0] ?? "") || goesOnline({ argv: module, raw: module, ins: [], outs: [] });
}

/** True when a shell command goes online by its own words, which carries no `web` cap of its own. */
export function fetchesWeb(input: HookInput): boolean {
  const { command } = record(input.tool_input);
  const tool = String(input.tool_name);
  if (!SHELLS.includes(tool) || typeof command !== "string") return false;
  return withScripts(shellCalls(command, tool === "PowerShell" ? "ps" : "sh"))
    .some((call) => [...ownWords(call), ...call.ins, ...call.outs].some((w) => SHELL_NET.test(w)) || goesOnline(call));
}

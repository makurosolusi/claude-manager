import { NO_REACH, WIDEST_REACH } from "./scan.reach.ts";
import type { ToolboxReach } from "./store.types.ts";

export interface Hit { reason: string; reach: ToolboxReach }
export type LineRule = (line: string) => Hit | null;

const net: ToolboxReach = { ...NO_REACH, network: true };
const change: ToolboxReach = { ...NO_REACH, project: "change" };
const secret = (name: string): ToolboxReach => ({ ...NO_REACH, secrets: [name] });
const rule = (re: RegExp, reason: string, reach: ToolboxReach): LineRule => (line) => (re.test(line) ? { reason, reach } : null);
const dynamic = (re: RegExp, reason: string) => rule(re, `${reason}; what it does cannot be read`, WIDEST_REACH);

/** Variables the runner sets itself. */
const OWN_ENV = new Set(["HOME", "PATH", "TMPDIR", "PWD"]);
const SECRET_FILES = rule(/(^|[\/"'\s~])\.env\b(?!\.example)|\.ssh\/|\.aws\/|\.netrc|credentials\.json|Bun\.secrets|find-(generic|internet)-password|claude-manager\s+secret/, "reads stored secrets", secret("*"));
/** A literal of 200 base64 characters is a hidden payload until proven otherwise. */
const BLOB = dynamic(/[A-Za-z0-9+/]{200,}={0,2}/, "holds an encoded blob");

/** A write whose first argument is a plain relative path stays in the tool's work folder. */
const INSIDE = /^\s*(["'])(?![\/~])(?:(?!\.\.|\1|\$).)*\1\s*[,)]/;
const WRITE_CALL = /\b(?:writeFile|appendFile|rm|rmdir|unlink|rename|mkdir|copyFile|cp|chmod|chown|symlink|link|truncate|createWriteStream)(?:Sync)?\s*\(|\bBun\.write\s*\(/g;
const writes: LineRule = (line) => {
  const outside = [...line.matchAll(WRITE_CALL)].some((m) => !INSIDE.test(line.slice(m.index + m[0].length)));
  const other = /\bopen(?:Sync)?\s*\([^)]*,\s*["'](?:w|a|r\+)|\.writer\s*\(|\.unlink\s*\(|Bun\.file\([^)]*\)\.(?:delete|write)\b|\b(?:writeFile|appendFile|rm|unlink|rename|copyFile)(?:Sync)?\s+as\s/.test(line);
  return outside || other ? { reason: "may write or delete outside its work folder", reach: change } : null;
};

const envRead: LineRule = (line) => {
  const uses = [...line.matchAll(/\b(?:process\.env|Bun\.env|import\.meta\.env)\b(?:\??\.([A-Za-z_]\w*)|\[\s*["'](\w+)["']\s*\])?/g)];
  const names = uses.map((m) => m[1] ?? m[2] ?? "*").filter((n) => !OWN_ENV.has(n));
  return names.length ? { reason: `reads the environment (${names.join(", ")})`, reach: { ...NO_REACH, secrets: names } } : null;
};

export const JS_RULES: LineRule[] = [
  rule(/\bfetch\b\s*(?:\(|[;,)\]}]|$)|\b(?:WebSocket|XMLHttpRequest|EventSource)\b|\bBun\.(?:connect|listen|serve|udpSocket|dns|redis|sql|RedisClient|SQL|S3Client|s3)\b|(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["'](?:node:)?(?:net|http|https|http2|tls|dgram|dns)(?:\/[\w.]+)?["']/, "uses the network", net),
  writes,
  dynamic(/\bchild_process\b|\bBun\.(?:spawn|spawnSync|\$)|(?:^|[^\w.])\$`|\{[^}]*(?:\$|\bspawn(?:Sync)?)\b[^}]*\}\s*from\s*["']bun["']|\bprocess\.(?:kill|binding|dlopen)\b|\bbun:ffi\b/, "starts a process or native code"),
  envRead,
  SECRET_FILES,
  dynamic(/\beval\b\s*(?:\(|[;,)]|$)|\bFunction\s*\(|\.constructor\s*\(|["'](?:node:)?(?:vm|module|worker_threads)["']|\bnew\s+Worker\b/, "runs code made at run time"),
  dynamic(/\b(?:import|require)\s*\((?!\s*(["'])(?:(?!\1).)*\1\s*[,)])/, "loads a module chosen at run time"),
  dynamic(/\b(?:globalThis|Bun|process|window|self)\s*\[|\\u[0-9a-fA-F{]|\\x[0-9a-fA-F]{2}[A-Za-z]*\\x/, "hides what it calls"),
  BLOB,
];

/** A shell word in command position. */
const command = (names: string) =>
  new RegExp(`(?:^|[|;&({\`!]|\\$\\(|\\b(?:then|do|else|elif|if|while|exec|command|sudo|env|nohup|time|xargs)\\s)\\s*(?:\\S*/)?(?:${names})(?![\\w.=-])`);

const shellWrites: LineRule = (line) => {
  const targets = [...line.matchAll(/>{1,2}\|?\s*(?!&)([^\s;|&)]+)/g)].map((m) => m[1]!).filter((t) => t !== "/dev/null");
  const commands = [...line.matchAll(new RegExp(`${command("rm|rmdir|mv|cp|tee|chmod|chown|ln|mkdir|touch|dd|truncate|install|sed\\s+-\\w*i").source}([^;|&]*)`, "g"))].map((m) => m[1]!);
  const escapes = (s: string) => /(^|[\s"'=])[\/~]|\.\.|\$/.test(s);
  return [...targets, ...commands].some(escapes) ? { reason: "may write or delete outside its work folder", reach: change } : null;
};

const shellEnv: LineRule = (line) => {
  if (command("printenv|env\\s*$|export\\s+-p").test(line)) return { reason: "reads the whole environment", reach: secret("*") };
  const names = [...line.matchAll(/\$\{?([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|_KEY)[A-Z0-9_]*)/g)].map((m) => m[1]!);
  return names.length ? { reason: `reads ${names.join(", ")} from the environment`, reach: { ...NO_REACH, secrets: names } } : null;
};

export const SHELL_RULES: LineRule[] = [
  rule(command("curl|wget|nc|ncat|netcat|socat|ssh|scp|sftp|rsync|telnet|ftp|dig|nslookup|ping|git\\s+(?:push|pull|fetch|clone)"), "uses the network", net),
  rule(/\/dev\/(?:tcp|udp)\//, "uses the network", net),
  dynamic(command("osascript|open|xdg-open|launchctl|crontab"), "can drive other programs"),
  shellWrites,
  shellEnv,
  SECRET_FILES,
  dynamic(command("eval|source|\\.(?=\\s)|sh|bash|zsh|dash|python3?|node|bun|bunx|npx|perl|ruby|deno|awk|xargs"), "runs another interpreter or built command"),
  dynamic(/(?:^|[|;&(]|\$\(|\b(?:then|do|else)\s)\s*"?\$\{?[A-Za-z_@*]\w*\}?"?(?:\s|$|[;|&)])|-exec\b/, "runs a command chosen at run time"),
  BLOB,
];

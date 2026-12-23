import type { Word } from "./approval.shell.ts";

// What one command does, in words. A rule answers only for the exact forms it knows and says null for everything else,
// so an odd flag or a variable where it matters ends in the neutral card, never in a guess.

/** What one step does. `verb` is the button. `rank` orders steps by what they can cost; `final` cannot be undone. */
export interface Act { say: string; verb: string; rank: number; final: boolean }
/** An act; `silent` (nothing worth a word: `cd`, `echo`); null = not known. */
export type Said = Act | "silent" | null;
/** The steps around it. `github`: another step uses GitHub's own tool. `moved`: a step before it changed the folder; `far`: to one whose name must not be hidden, or not known. */
export interface Around { piped: boolean; github: boolean; moved?: "near" | "far" }

/** Where the `cd`s among `steps` lead, after what came before. */
export function movedBy(steps: readonly { words: readonly Word[] }[], before?: Around["moved"]): Around["moved"] {
  return steps.filter((s) => s.words[0]?.text === "cd").reduce<Around["moved"]>((_, { words: [, to] }) =>
    !to || to.dynamic || to.glob || /^(-|~\/?|\/[^/]*\/?)$|(^|\/)\.\.(\/|$)/.test(to.text) ? "far" : "near", before);
}

const act = (say: string, verb: string, rank: number, final = false): Act => ({ say, verb, rank, final });
const look = (say: string): Act => act(say, "Allow", 5);

/** Scripts named like this do more than build or test. */
const FINAL_NAME = /deploy|release|publish|push|delete|destroy|drop|wipe|clean|purge|reset|prod|migrat|send/i;
/** Files whose content is a secret as a rule. */
const SECRET_NAME = /(^|\/)(\.env(\.[\w-]+)?|\.netrc|\.npmrc|\.pgpass|id_[a-z0-9]+|credentials[\w.-]*|secrets?[\w.-]*|[\w.-]+\.(pem|key|p12|pfx))$|(^|\/)\.(ssh|aws|gnupg)(\/|$)/i;
const SAFE_NAME = /^[\p{L}\p{N} ._@+-]{1,60}$/u;
const HOST = /^[a-z0-9][a-z0-9.-]{0,80}$/i;
const PACKAGE = /^@?[a-z0-9][\w.-]*(\/[\w.-]+)?(@[\w.^~-]+)?$/i;

const texts = (ws: readonly Word[]) => ws.map((w) => w.text);
const flagsOf = (ws: readonly Word[]) => texts(ws).filter((t) => t.startsWith("-") && t !== "-");
const argsOf = (ws: readonly Word[]) => ws.filter((w) => !w.text.startsWith("-") || w.text === "-");
/** Every flag is known; "-rf" counts as "-r" and "-f". */
const only = (flags: readonly string[], known: RegExp) => flags.every((f) => (/^-[A-Za-z]{2,}$/.test(f) ? [...f.slice(1)].every((c) => known.test(`-${c}`)) : known.test(f)));
const has = (flags: readonly string[], letter: string, long?: string) => flags.some((f) => (/^-[A-Za-z]+$/.test(f) ? f.includes(letter, 1) : !!long && f.startsWith(long)));

/** The last part of a path, when it can be read as one plain name; else null (a variable, a pattern, "..", odd letters). */
function nameOf(w: Word): string | null {
  if (w.dynamic || w.glob || w.text.split("/").includes("..")) return null;
  const last = w.text.replace(/\/+$/, "").split("/").at(-1) ?? "";
  return SAFE_NAME.test(last) && last !== "." && last !== "~" ? last : null;
}
/** "the file a.ts", "3 files", or "files" when they cannot be named or counted. */
export function filesWords(ws: readonly Word[]): string {
  if (ws.length === 1) { const n = nameOf(ws[0]!); return n ? `the file ${n}` : "files"; }
  return ws.length && ws.every((w) => !w.dynamic && !w.glob) ? `${ws.length} files` : "files";
}
export const isSecretPath = (path: string): boolean => SECRET_NAME.test(path);

function readFiles(ws: readonly Word[]): Act {
  if (ws.length === 0) return look("Read files");
  if (ws.some((w) => isSecretPath(w.text))) return act(`Read ${filesWords(ws)}, which may hold secrets`, "Read", 45);
  return look(`Read ${filesWords(ws)}`);
}

/** Deleting for good (`rm`). Places that hold more than their name says are named in full. */
function removes(ws: readonly Word[], moved: Around["moved"]): Act {
  const targets = argsOf(ws);
  const gone = (what: string) => act(`Delete ${what}`, "Delete", 80, true);
  if (targets.length !== 1) return gone(targets.length && targets.every((w) => !w.dynamic && !w.glob) ? `${targets.length} files or folders` : "files or folders");
  const [t] = targets as [Word];
  const path = t.text.replace(/(.)\/+$/, "$1");
  if (path === "/" || path === "/*") return gone("everything on this computer");
  if (/^(~|\$HOME|\$\{HOME\}|\/Users\/[^/]+|\/home\/[^/]+)(\/\*)?$/.test(path)) return gone("a whole home folder");
  if (/^(\.|\.\/\*|\*|\$PWD|\$\{PWD\})$/.test(path)) return gone(moved ? "files or folders" : "everything in the current folder");
  const name = moved === "far" && !path.startsWith("/") ? null : nameOf(t); // "usr" after "cd /" is not a folder of the project
  if (!name) return gone("files or folders");
  if (/^\/[^/]+$/.test(path)) return gone(`the folder ${path}`); // "/etc": the short name would hide where it is
  return gone(has(flagsOf(ws), "r", "--recursive") || has(flagsOf(ws), "R") ? (/.\.[A-Za-z0-9]+$/.test(name) ? name : `the folder ${name}`) : `the file ${name}`);
}

const PUSH_FLAGS = /^(-[uqvfnd]|--(set-upstream|quiet|verbose|progress|porcelain|atomic|all|tags|follow-tags|no-verify|force|force-with-lease(=.*)?|force-if-includes|delete|mirror|prune))$/;
function push(ws: readonly Word[], near: Around): Said {
  const flags = flagsOf(ws);
  const args = argsOf(ws);
  if (ws.some((w) => w.dynamic || w.glob) || !only(flags, PUSH_FLAGS) || has(flags, "n", "--dry-run")) return null;
  const [remote, ...refs] = texts(args);
  const place = near.github || /github\.com[:/]/.test(remote ?? "") ? "GitHub" : `the shared repository${remote && SAFE_NAME.test(remote) ? ` (${remote})` : ""}`;
  if (flags.some((f) => /^--(delete|mirror|prune)$/.test(f)) || has(flags, "d") || refs.some((r) => r.startsWith(":"))) return act(`Delete branches or tags on ${place}`, "Delete", 86, true);
  if (has(flags, "f", "--force") || refs.some((r) => r.startsWith("+"))) return act(`Replace the history on ${place}`, "Replace", 88, true);
  return act(`Send commits${flags.some((f) => /tags$/.test(f)) ? " and tags" : ""} to ${place}`, "Send", 70, true);
}

const GIT_LOOK = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "ls-remote", "blame", "describe", "shortlog", "reflog", "merge-base", "cat-file", "rev-list"]);
function git(ws: readonly Word[], near: Around): Said {
  let rest = [...ws];
  while (rest[0]?.text === "-C") rest = rest.slice(2);
  const [sub, ...args] = rest;
  if (!sub || sub.dynamic || sub.text.startsWith("-")) return null;
  const flags = flagsOf(args);
  const names = argsOf(args);
  const first = names[0];
  const branch = first ? nameOf(first) : null;
  if (GIT_LOOK.has(sub.text)) return sub.text === "reflog" && names.length ? null : flags.some((f) => /^--(output|ext-diff|textconv|upload-pack|exec)/.test(f)) || args.some((w) => w.dynamic) ? null : look("Look at the project's history or changes");
  switch (sub.text) {
    case "push": return push(args, near);
    case "add": return act("Mark changes for the next commit", "Allow", 15);
    case "commit": return args.some((w) => w.text === "--amend") ? act("Change the last commit", "Commit", 28) : act("Save the changes as a commit", "Commit", 25);
    case "fetch": return args.some((w) => w.dynamic) || !only(flags, /^(-[apqtv]|--(all|prune|tags|quiet|verbose))$/) ? null : act("Get the newest commits, without changing files", "Allow", 10);
    case "pull": return args.some((w) => w.dynamic) || !only(flags, /^(-[qvr]|--(rebase|ff-only|no-rebase|quiet|verbose|ff|no-ff))$/) ? null : act("Bring the newest commits into this folder", "Allow", 26);
    case "clone": return args.some((w) => w.dynamic) || !only(flags, /^(-[q]|--(depth(=\d+)?|quiet|single-branch))$/) ? null : act("Download a copy of a repository", "Download", 20);
    case "merge": return flags.length || names.length !== 1 ? null : act("Merge another branch into this one", "Merge", 27);
    case "switch": return names.length === 1 && branch && only(flags, /^(-c|--create)$/) ? act(`${flags.length ? "Start" : "Switch to"} the branch ${branch}`, "Switch", 20) : null;
    case "checkout":
      if (names.length === 1 && branch && flags.length === 1 && flags[0] === "-b") return act(`Start the branch ${branch}`, "Switch", 20);
      return args.some((w) => w.text === "--") || first?.text === "." ? act("Throw away changes that are not committed", "Throw away", 78, true) : null;
    case "restore": return flags.length === 1 && flags[0] === "--staged" ? act("Unmark changes for the next commit", "Allow", 15) : flags.length ? null : act("Throw away changes that are not committed", "Throw away", 78, true);
    case "reset": return flags.includes("--hard") ? act("Go back to a saved state and throw away what changed since", "Throw away", 79, true) : null;
    case "clean": return has(flags, "n", "--dry-run") || !has(flags, "f", "--force") ? null : act("Delete every file git does not know", "Delete", 81, true);
    case "stash":
      if (!first || first.text === "push") return act("Set the open changes aside", "Allow", 24);
      return first.text === "list" || first.text === "show" ? look("Look at changes set aside") : first.text === "drop" || first.text === "clear" ? act("Delete changes set aside", "Delete", 77, true) : first.text === "pop" || first.text === "apply" ? act("Bring back the changes set aside", "Allow", 24) : null;
    case "tag":
      if (has(flags, "d", "--delete")) return act("Delete a tag", "Delete", 60, true);
      return !names.length && only(flags, /^(-l|--list)$/) ? look("Look at the project's history or changes") : branch && only(flags, /^(-[am]|--(annotate|message))$/) ? act(`Mark this version as ${branch}`, "Allow", 28) : null;
    case "branch":
      if (has(flags, "D") || has(flags, "d", "--delete")) return act(branch && names.length === 1 ? `Delete the branch ${branch}` : "Delete branches", "Delete", 60, true);
      return !names.length && only(flags, /^(-[avr]|--(all|list|show-current|remotes))$/) ? look("Look at the project's history or changes") : names.length === 1 && branch && !flags.length ? act(`Make the branch ${branch}`, "Allow", 15) : null;
    default: return null;
  }
}

function gh(ws: readonly Word[]): Said {
  const [a, b] = texts(argsOf(ws));
  const flags = flagsOf(ws);
  const what = `${a ?? ""} ${b ?? ""}`;
  if (/^(pr|issue|run|release|repo|workflow) (view|list|status|checks|diff|watch)$/.test(what)) return look("Look at the project on GitHub");
  switch (what) {
    case "release create": return flags.some((f) => /^(-d|--draft)(=|$)/.test(f)) ? act("Make a draft of a release on GitHub", "Allow", 50) : act("Publish a release", "Publish", 90, true);
    case "release delete": return act("Delete a release on GitHub", "Delete", 87, true);
    case "repo delete": return act("Delete a whole repository on GitHub", "Delete", 95, true);
    case "pr create": return act("Open a pull request on GitHub", "Open", 55);
    case "pr merge": return act("Merge a pull request on GitHub", "Merge", 85, true);
    case "pr close": case "issue close": return act("Close a request on GitHub", "Close", 50);
    case "pr comment": case "issue comment": case "issue create": return act("Write on GitHub, where others see it", "Send", 65, true);
    case "workflow run": return act("Start a job on GitHub", "Start", 75, true);
    default: return null;
  }
}

/** A project's own script by name; what it does is up to the project. */
const script = (name: string | null, kind = "the project's script"): Act => act(name ? `Run ${kind} ${name}` : `Run ${kind}`, "Run", name && !FINAL_NAME.test(name) ? 40 : 60, !name || FINAL_NAME.test(name));

/** Flags that change neither what is installed nor from where. */
const INSTALL_FLAGS = /^(-[DdEgfqyU]|--(save|save-dev|dev|save-exact|exact|global|force|quiet|silent|yes|upgrade|user|cask|frozen-lockfile|legacy-peer-deps|ignore-scripts|no-save|no-audit|no-fund))$/;
const SCRIPT_FILE =/\.(m?[jt]sx?|cjs|py|sh|bash|zsh|rb|php|pl)$/;
function packages(tool: string, ws: readonly Word[]): Said {
  const [sub, ...args] = ws;
  if (!sub || sub.dynamic) return null;
  const flags = flagsOf(args);
  const names = argsOf(args);
  if (flags.some((f) => /^--dry-run/.test(f))) return null;
  switch (sub.text) {
    case "publish": return act("Publish a package for everyone", "Publish", 92, true);
    case "test": case "t": return args.some((w) => w.dynamic) ? null : act("Run the project's tests", "Run", 30);
    case "run": case "run-script": return names[0] && SCRIPT_FILE.test(names[0].text) ? file(names[0]) : names[0] ? script(nameOf(names[0])) : null;
    case "install": case "i": case "ci": case "add": case "remove": case "uninstall": case "rm": {
      if (args.some((w) => w.dynamic) || !only(flags, INSTALL_FLAGS) || !names.every((w) => PACKAGE.test(w.text))) return null;
      const away = /^(remove|uninstall|rm)$/.test(sub.text);
      const place = has(flags, "g", "--global") ? " for the whole computer" : "";
      if (!names.length) return away ? null : act(`Install the project's packages${place}`, "Install", 35);
      return act(`${away ? "Remove" : "Install"} ${names.length === 1 ? `the package ${names[0]!.text}` : `${names.length} packages`}${place}`, away ? "Remove" : "Install", 36);
    }
    default: return tool === "bun" && SCRIPT_FILE.test(sub.text) ? file(sub) : null;
  }
}
/** A script file, by name. */
const file = (w: Word): Act => script(nameOf(w), "the script");

const READ_FLAGS = /^(-[sSfLIivk4]|--(silent|show-error|fail|location|head|include|verbose|compressed|insecure))$/;
/** `curl`: only its common forms, each flag known. */
function curl(ws: readonly Word[]): Said {
  let sends = false, deletes = false, saves = false, url: string | null = null;
  for (let i = 0; i < ws.length; i++) {
    const t = ws[i]!.text;
    if (/^(-X|--request)$/.test(t)) {
      const method = (ws[++i]?.text ?? "").toUpperCase();
      if (method === "DELETE") deletes = true;
      else if (method !== "GET" && method !== "HEAD") sends = true;
    } else if (/^(-d|-F|-T|--data|--data-raw|--data-binary|--data-urlencode|--json|--form|--upload-file)$/.test(t)) { sends = true; i++; }
    else if (/^(-H|--header|-A|--user-agent|-m|--max-time|-w|--write-out|--connect-timeout|--retry)$/.test(t)) i++;
    else if (/^(-o|--output)$/.test(t)) saves = ws[++i]?.text !== "/dev/null" || saves;
    else if (/^(-O|--remote-name)$/.test(t)) saves = true;
    else if (t.startsWith("-")) { if (!only([t], READ_FLAGS)) return null; }
    else if (url !== null) return null;
    else url = t;
  }
  const host = /^(?:https?:\/\/)?([^/:?#@]+)(?::\d+)?(?:[/?#]|$)/i.exec(url ?? "")?.[1];
  if (!host || !HOST.test(host)) return null;
  const here = /^(localhost|127\.0\.0\.1)$/.test(host);
  const place = here ? "a page on this computer" : host;
  if (deletes) return act(`Ask ${place} to delete something`, "Delete", 82, true);
  if (sends) return act(`Send data to ${place}`, "Send", 68, !here);
  return saves ? act(`Download a file from ${place}`, "Download", 22) : look(`Get a page from ${place}`);
}

/** Tools that only read what they are given. */
const SHOW = new Set(["cat", "head", "tail", "less", "wc", "nl", "file", "stat", "md5", "shasum"]);
const FILTER = new Set([...SHOW, "grep", "egrep", "fgrep", "cut", "tr", "jq", "uniq", "column", "rev", "cat"]);
const SYSTEM = new Set(["ps", "df", "du", "uname", "whoami", "uptime", "id", "which", "lsof"]);
const FOLDER_LOOK = new Set(["ls", "pwd", "basename", "dirname", "realpath"]);
const SILENT = new Set(["cd", "echo", "printf", "true", "false", ":", "sleep", "test", "[", "wait", "set"]);

/** What `name args` does, or null. `args` may hold variables: each rule decides whether they matter. */
export function commandWords(name: string, args: readonly Word[], near: Around): Said {
  const flags = flagsOf(args);
  const names = argsOf(args);
  if (SILENT.has(name)) return "silent";
  if (/^([ef]?grep|rg)$/.test(name) && names.some((w) => isSecretPath(w.text))) return act("Search files that may hold secrets", "Read", 45);
  if (near.piped && FILTER.has(name) && !(name === "uniq" && names.length > 1)) return "silent";
  if (near.piped && name === "sort" && !has(flags, "o", "--output")) return "silent";
  if (near.piped && name === "tee") return names.length ? act(`Write ${filesWords(names)}`, "Write", 32) : "silent";
  if (SHOW.has(name)) return name === "tail" || name === "head" ? readFiles(names.filter((w) => !/^\d+$/.test(w.text))) : readFiles(names);
  if (FOLDER_LOOK.has(name)) return look("Look at what is in a folder");
  if (SYSTEM.has(name)) return look("Look at the state of this computer");
  switch (name) {
    case "grep": case "rg": return args.some((w) => w.dynamic) || flags.some((f) => /^--pre/.test(f)) ? null : look("Search the files");
    case "find":
      if (args.some((w) => w.dynamic) || flags.some((f) => /^-(exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(f))) return null;
      return flags.includes("-delete") ? act("Delete every file it finds", "Delete", 81, true) : look("Search the files");
    case "git": return git(args, near);
    case "gh": return gh(args);
    case "rm": return names.length ? removes(args, near.moved) : null;
    case "rmdir": return act("Remove empty folders", "Remove", 20);
    case "trash": return names.length ? act("Move files to the trash", "Move", 30) : null;
    case "xargs": return names[0]?.text === "rm" ? act("Delete every file it finds", "Delete", 81, true) : null;
    case "mkdir": return act(names.length === 1 && nameOf(names[0]!) ? `Make the folder ${nameOf(names[0]!)}` : "Make folders", "Allow", 12);
    case "touch": return act(`Make ${filesWords(names)}`, "Allow", 12);
    case "cp": return names.length < 2 ? null : names.some((w) => isSecretPath(w.text)) ? act("Copy files that may hold secrets", "Copy", 45) : act("Copy files", "Copy", 30);
    case "mv": return names.length < 2 ? null : names.at(-1)!.text.includes(".Trash") ? act("Move files to the trash", "Move", 30) : act("Move or rename files", "Move", 33);
    case "chmod": case "chown": return act("Change who may use files", "Change", 38);
    case "sed": { // only `sed -i 's/a/b/' files`: other sed scripts can write files or run commands
      const [rule, ...files] = names.filter((w) => w.text !== "");
      return flags.length === 1 && flags[0] === "-i" && rule && !rule.dynamic && /^s([/|#,])(?:(?!\1).)*\1(?:(?!\1).)*\1[gI\d]*$/.test(rule.text) && files.length ? act(`Edit ${filesWords(files)}`, "Edit", 34) : null;
    }
    case "tsc": return flags.includes("--noEmit") ? look("Check the code for type errors") : null;
    case "npm": case "pnpm": case "yarn": case "bun": return packages(name, args);
    case "npx": case "bunx": return args[0]?.text === "tsc" ? commandWords("tsc", args.slice(1), near) : null;
    case "pip": case "pip3": case "brew": return args[0]?.text === "install" ? packages("pip", args) : null;
    case "node": case "python": case "python3": case "ruby": return args[0] && SCRIPT_FILE.test(args[0].text) ? file(args[0]) : null;
    case "make": return args.some((w) => w.dynamic || w.text.startsWith("-")) || args.length > 1 ? null : script(args[0] ? nameOf(args[0]) : "make", "the project's make task");
    case "docker": return args[0]?.text === "push" ? act("Upload an image others can use", "Publish", 89, true) : null;
    case "curl": return curl(args);
    case "ssh": { // with options the first plain word may be an option's value, so no computer is named
      const host = !flags.length && names[0] && !names[0].dynamic ? names[0].text.split("@").at(-1)! : "";
      return act(`Run a command on another computer${HOST.test(host) ? ` (${host})` : ""}`, "Run", 66, true);
    }
    case "kill": case "pkill": case "killall": return act("Stop a running program", "Stop", 42);
    default: return null;
  }
}
export { SCRIPT_FILE, file as scriptFile };

import type { Approval } from "../../host/approvals.ts";
import { currentLang, words, type Lang } from "../../lang/lang.ts";
import { commandWords, filesWords, internetScript, isSecretPath, movedBy, sayIn, SCRIPT_FILE, scriptFile, writeFiles, type Act, type Around, type Phrase, type Said } from "./approval.rules.ts";
import { fmtInt } from "./format.ts";
import { parseShell, type Step, type Word } from "./approval.shell.ts";
import { VERB, type Verb } from "./approval.codes.ts";
import { composeDown } from "./approval.compose.ts";

// The approval card's sentence, by fixed rules (no model): what a tool call or command does, the words on its two buttons, and
// whether it can be undone. What the rules do not know stays neutral ("Run a command"): never a guess.

export interface ActionWords {
  title: string;
  allow: string;
  deny: string;
  /** It cannot be undone (or may not be): the card asks twice. */
  twice: boolean;
  /** The rules do not know it: the card shows the command itself. */
  neutral: boolean;
  /** What the Allow button does, the same in every language. */
  verb: Verb;
}

/** `bash -c "bash -c …"` is followed this deep. */
const NEST_MAX = 3;
/** Variables that change neither which program runs nor what it does to files. */
const SAFE_ENV = /^(CI|NODE_ENV|DEBUG|LANG|LC_ALL|TZ|TERM|NO_COLOR|FORCE_COLOR|PORT|TMPDIR|HUSKY)$/;
const ASSIGN = /^([A-Za-z_]\w*)\+?=/;
const SHELL = /^(ba|z|da)?sh$/;
const BIN = /^\/(usr\/(local\/)?|opt\/homebrew\/)?s?bin\/([\w.-]+)$/;
/** Words that make an unknown command ask twice. A false hit costs one press. */
const MAYBE_FINAL = /\b(sudo|rm|rmdir|unlink|rmtree|rimraf|shred|dd|mkfs\w*|diskutil|truncate|push|publish|release|deploy|delete|drop|destroy|prune|purge|wipe|erase|reset|clean|checkout|discard|force|send|mail|sendmail|ssh|scp|rsync|curl|wget|kubectl|terraform|aws|gcloud|eval|sh|bash|zsh|osascript|launchctl|crontab)\b/i;

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The two buttons of each `Act.verb`, and every sentence that no rule of approval.rules.ts makes. */
const SAY = words(
  {
    verbs: { Allow: "Allow", Read: "Read", Delete: "Delete", Send: "Send", Replace: "Replace", Commit: "Commit", Download: "Download", Merge: "Merge", Switch: "Switch", "Throw away": "Throw away",
      Publish: "Publish", Open: "Open", Close: "Close", Start: "Start", Run: "Run", Install: "Install", Remove: "Remove", Write: "Write", Move: "Move", Copy: "Copy", Change: "Change", Edit: "Edit", Stop: "Stop" },
    deny: "Deny", dont: (verb: string) => `Don't ${lower(verb)}`,
    runCommand: "Run a command", runAsAdmin: "Run a command as administrator", asAdmin: (say: string) => `${say} as administrator`,
    moreSteps: (named: string, more: number) => `${named} and ${more} more ${more === 1 ? "step" : "steps"}`, and: " and ",
    unnamed: (named: string, n: number) => `${named} and ${n} ${n === 1 ? "step" : "steps"} this summary can't name`,
    searchWeb: "Search the web", openOn: (host: string) => `Open a page on ${host}`, openWeb: "Open a page on the web",
    helper: "Start a helper", stopBackground: "Stop a background command", useToolFrom: (tool: string, server: string) => `Use the tool ${tool} from ${server}`, useTool: (tool: string) => `Use the tool ${tool}`,
    mayNotUndo: "This may not be undoable.", notUndo: "This cannot be undone.",
    allowAll: (allow: string, n: number) => `${allow} all ${n}`, denyAll: (n: number) => `Deny all ${n}`, denyAny: (deny: string) => `${deny} any`,
    soon: "any moment now", underMinute: "in less than a minute", inMinutes: (n: number) => `in ${n} min`,
  },
  {
    verbs: { Allow: "Izinkan", Read: "Baca", Delete: "Hapus", Send: "Kirim", Replace: "Ganti", Commit: "Commit", Download: "Download", Merge: "Gabungkan", Switch: "Beralih", "Throw away": "Buang",
      Publish: "Terbitkan", Open: "Buka", Close: "Tutup", Start: "Mulai", Run: "Jalankan", Install: "Pasang", Remove: "Hapus", Write: "Tulis", Move: "Pindahkan", Copy: "Salin", Change: "Ubah", Edit: "Edit", Stop: "Hentikan" },
    deny: "Tolak", dont: (verb) => `Jangan ${lower(verb)}`,
    runCommand: "Jalankan perintah", runAsAdmin: "Jalankan perintah sebagai administrator", asAdmin: (say) => `${say} sebagai administrator`,
    moreSteps: (named, more) => `${named} dan ${fmtInt(more)} langkah lagi`, and: " dan ",
    unnamed: (named, n) => `${named} dan ${fmtInt(n)} langkah yang tidak bisa diringkas`,
    searchWeb: "Cari di web", openOn: (host) => `Buka halaman di ${host}`, openWeb: "Buka halaman di web",
    helper: "Mulai helper", stopBackground: "Hentikan perintah di latar belakang", useToolFrom: (tool, server) => `Pakai tool ${tool} dari ${server}`, useTool: (tool) => `Pakai tool ${tool}`,
    mayNotUndo: "Ini mungkin tidak bisa dibatalkan.", notUndo: "Ini tidak bisa dibatalkan.",
    allowAll: (allow, n) => `${allow} semua (${fmtInt(n)})`, denyAll: (n) => `Tolak semua (${fmtInt(n)})`, denyAny: (deny) => `${deny} satu pun`,
    soon: "sebentar lagi", underMinute: "dalam kurang dari semenit", inMinutes: (n) => `dalam ${fmtInt(n)} mnt`,
  },
);

/** `tsc` fails here when `verbs` lacks a verb of approval.verbs.ts. */
const buttons = (verb: Verb, lang: Lang): Pick<ActionWords, "allow" | "deny"> => {
  const allow = SAY(lang).verbs[verb];
  return { allow, deny: verb === VERB.allow ? SAY(lang).deny : SAY(lang).dont(allow) };
};
const neutral = (title: string, twice: boolean, lang: Lang): ActionWords => ({ title, ...buttons(VERB.allow, lang), twice, neutral: true, verb: VERB.allow });

/** One step's act and whether it runs as administrator. */
interface Read { said: Said; admin: boolean }
const unknown: Read = { said: null, admin: false };

/** What one step does: prefixes (`FOO=1`, `sudo`, `timeout 5`) are taken off, and `sh -c "…"` is read as the script it runs. */
function readStep(step: Step, before: Step | undefined, near: Omit<Around, "piped">, depth: number): Read[] {
  let rest: Word[] = step.words;
  let admin = false;
  let odd = false; // set up in a way the rules do not know: only what is final anyway keeps its words
  for (;;) {
    const w = rest[0];
    if (!w) return [{ said: admin ? null : "silent", admin }];
    const name = ASSIGN.exec(w.text)?.[1];
    if (name) { odd ||= rest.length > 1 && !SAFE_ENV.test(name); rest = rest.slice(1); continue; }
    if (w.dynamic || w.glob) return [unknown];
    if (/^(time|nohup|command|exec|env|sudo)$/.test(w.text)) {
      if (rest[1]?.text.startsWith("-")) return [{ said: null, admin: admin || w.text === "sudo" }];
      admin ||= w.text === "sudo";
      rest = rest.slice(1);
      continue;
    }
    if (w.text === "timeout" && /^\d+[smh]?$/.test(rest[1]?.text ?? "")) { rest = rest.slice(2); continue; }
    break;
  }
  const [head, ...args] = rest as [Word, ...Word[]];
  const name = BIN.exec(head.text)?.[3] ?? head.text;
  const done = (said: Said): Read[] => [{ said: odd && said !== null && !(said !== "silent" && said.final) ? null : said, admin }];
  if (SHELL.test(name)) {
    const [flag, inner] = args;
    if (flag && /^-[a-z]*c$/.test(flag.text)) {
      const steps = inner && !inner.dynamic && depth < NEST_MAX ? parseShell(inner.text) : null;
      return steps ? steps.flatMap((s, i) => readStep(s, steps[i - 1], { ...near, moved: movedBy(steps.slice(0, i), near.moved) }, depth + 1)).map((r) => ({ said: odd ? done(r.said)[0]!.said : r.said, admin: admin || r.admin })) : done(null);
    }
    if (step.piped && (!flag || flag.text === "-s") && /^(curl|wget)$/.test(before?.words[0]?.text ?? "")) {
      return done(internetScript());
    }
    return done(flag && !flag.text.startsWith("-") ? scriptFile(flag) : null);
  }
  if (name.includes("/")) return done(SCRIPT_FILE.test(name) ? scriptFile(head) : null);
  return done(composeDown(name, args) ?? commandWords(name, args, { ...near, piped: step.piped }));
}

/** Final, and what is gone with it is data: deleted, thrown away or overwritten. */
const loses = (a: Act): boolean => a.final && (a.verb === VERB.delete || a.verb === VERB.throwAway || a.verb === VERB.replace);

/** What each step does, in order. */
function readSteps(steps: readonly Step[]): Read[] {
  const github = steps.some((s) => s.words[0]?.text === "gh");
  return steps.flatMap((s, i): Read[] => {
    const files = s.writes.filter((w) => w.text !== "/dev/null");
    const saves: Read[] = !files.length ? [] : files.some((w) => w.text.startsWith("/dev/")) ? [unknown] : [{ said: writeFiles(files), admin: false }];
    return [...(s.words.length ? readStep(s, steps[i - 1], { github, moved: movedBy(steps.slice(0, i)) }, 0) : []), ...saves];
  });
}

/** The steps of `command` the rules know; those they do not are left out. */
export const knownActs = (command: string): Act[] => readSteps(parseShell(command) ?? []).flatMap((r) => (r.said && r.said !== "silent" ? [r.said] : []));

function shellWords(command: string, lang: Lang): ActionWords {
  const t = SAY(lang);
  const sayOf = (a: Act) => (lang === "id" ? a.id : a.say);
  const steps = parseShell(command);
  const plain = (as: boolean) => neutral(as ? t.runAsAdmin : t.runCommand, as || MAYBE_FINAL.test(command) || steps?.some((s) => s.words[0]?.dynamic) === true, lang); // a variable as the program could be anything
  if (!steps?.length) return plain(false);
  const read = readSteps(steps);
  const as = read.some((r) => r.admin);
  const known = read.flatMap((r) => (r.said && r.said !== "silent" ? [r.admin ? { ...r.said, say: SAY("en").asAdmin(r.said.say), id: SAY("id").asAdmin(r.said.id) } : r.said] : []));
  const unread = read.filter((r) => r.said === null).length;
  const finals = known.filter((a) => a.final);
  // A calm sentence over a step nobody understood is worse than none; one that names something final is not calm.
  if (!known.length || (unread && !finals.length)) return plain(as);
  // The same words once ("Read files" twice is one thing to decide).
  const all = [...new Map(known.map((a) => [a.say, a])).values()];
  const byRank = [...all].sort((a, b) => Number(b.final) - Number(a.final) || Number(loses(b)) - Number(loses(a)) || b.rank - a.rank);
  // Where something cannot be undone the worst is said first; calm steps keep the order they run in.
  const picked = all.length === 2 && !unread ? all : byRank.slice(0, Math.max(1, Math.min(2, finals.length)));
  const named = finals.length ? byRank.filter((a) => picked.includes(a)) : all.filter((a) => picked.includes(a));
  const more = all.length - named.length;
  const say = named.map((a, i) => (i ? lower(sayOf(a)) : sayOf(a)));
  const counted = more ? t.moreSteps(say.join(", "), more) : say.join(unread ? ", " : t.and);
  // A step nobody understood is never counted among the known ones: it could be the worst.
  const title = unread ? t.unnamed(counted, unread) : counted;
  return { title, ...buttons(byRank[0]!.verb, lang), twice: as || finals.length > 0, neutral: false, verb: byRank[0]!.verb };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const word = (text: string): Word => ({ text, dynamic: false, glob: false });
/** What a tool other than the shell does. */
function toolWords(tool: string, input: Record<string, unknown>, lang: Lang): ActionWords {
  const t = SAY(lang);
  const calm = (title: string, verb: Verb = VERB.allow): ActionWords => ({ title, ...buttons(verb, lang), twice: false, neutral: false, verb });
  const path = str(input.file_path) || str(input.notebook_path) || str(input.path);
  const file: Phrase = path ? filesWords([word(path)]) : (s) => s.aFile;
  const ruled = (say: (s: Parameters<Phrase>[0], named: string) => string) => sayIn((s) => say(s, file(s)), lang);
  switch (tool) {
    case "Edit": case "MultiEdit": case "NotebookEdit": return calm(ruled((s, n) => s.edit(n)), VERB.edit);
    case "Write": return calm(ruled((s, n) => s.write(n)), VERB.write);
    case "Read": return isSecretPath(path) ? calm(ruled((s, n) => s.readSecret(n)), VERB.read) : calm(ruled((s, n) => s.read(n)));
    case "Grep": case "Glob": case "LS": return calm(ruled((s) => s.searchFiles));
    case "WebSearch": return calm(t.searchWeb);
    case "WebFetch": {
      const host = URL.canParse(str(input.url)) ? new URL(str(input.url)).hostname : "";
      return host ? calm(t.openOn(host)) : calm(t.openWeb);
    }
    case "Agent": case "Task": return calm(t.helper);
    case "KillShell": case "TaskStop": return calm(t.stopBackground, VERB.stop);
    default: {
      const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
      return neutral(name ? t.useToolFrom(name, server!) : t.useTool(tool), /send|delete|remove|publish|push|merge|deploy|release|drop|pay|buy/i.test(name ?? tool), lang);
    }
  }
}

/** The card's words for a pending tool approval. What it asks (`twice`, `neutral`) is the same in every language. */
export const actionWords = (a: Pick<Approval, "tool" | "input">, lang: Lang = currentLang()): ActionWords =>
  a.tool === "Bash" ? shellWords(str(a.input.command), lang) : toolWords(a.tool, a.input, lang);

/** Said above the buttons of what asks twice. */
export const warningOf = (w: ActionWords): string | undefined => (!w.twice ? undefined : w.neutral ? SAY().mayNotUndo : SAY().notUndo);

/** The two buttons of `n` equal requests answered together: "Publish all 3", "Don't publish any". */
export const groupLabels = (w: ActionWords, n: number): { allow: string; deny: string } => {
  const t = SAY();
  return n < 2 ? w : { allow: t.allowAll(w.allow, n), deny: w.deny === t.deny ? t.denyAll(n) : t.denyAny(w.deny) };
};

const DETAIL_KEYS =["command", "file_path", "path", "notebook_path", "url", "pattern", "query"];
/** Everything the request asks for, uncut: the command (or file, or address) first, then each other field on its own lines. */
export function requestDetails(input: Record<string, unknown>): string {
  const main = DETAIL_KEYS.find((k) => str(input[k]).trim());
  const rest = Object.entries(input).filter(([k, v]) => k !== main && v !== undefined);
  return [...(main ? [str(input[main])] : []), ...rest.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v, null, 2)}`)].join("\n");
}

const MINUTE_MS = 60_000;
/** "in 12 min" until `expiresAt`; null without one. */
export function endsIn(expiresAt: string | null, now: number): string | null {
  const left = expiresAt ? Date.parse(expiresAt) - now : NaN;
  if (Number.isNaN(left)) return null;
  const t = SAY();
  return left <= 0 ? t.soon : left < MINUTE_MS ? t.underMinute : t.inMinutes(Math.round(left / MINUTE_MS));
}

/** The second press counts from here (a double click is one press) and until here. */
export const ARM_FROM_MS = 500;
export const ARM_UNTIL_MS = 6_000;
/** What a press on a button that asks twice does; `armedAt` is the first press. */
export const pressTwice = (armedAt: number | null, now: number): "arm" | "wait" | "go" =>
  armedAt === null || now - armedAt > ARM_UNTIL_MS ? "arm" : now - armedAt < ARM_FROM_MS ? "wait" : "go";

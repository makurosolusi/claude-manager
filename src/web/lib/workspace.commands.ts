import { words } from "../../lang/lang.ts";
import { MODEL_CHOICES } from "./budget.model.ts";
import { claudeHref, type ClaudeTab } from "./claude.params.ts";
import { editDistance, typoBudget } from "./palette.match.ts";
import { settingsHref } from "./settings.routes.ts";
import { TASKS_ROUTE } from "./tasks.route.ts";
import { effortChoices } from "./workspace.effort.ts";
import type { ChatMeta } from "./workspace.meta.ts";
import type { SlashItem } from "./workspace.slash.ts";

// The slash commands of the message box: which ones are the dashboard's own, which go to Claude, and which cannot work here.
// Pure, no React: the box runs what `decide` says (workspace.commands.use.ts).

/** An option of the box (Options on a phone) a command opens. */
export type Picker = "model" | "effort" | "mode";
/** A command the page around the box carries out. */
export type Deed = "model" | "effort" | "plan" | "rename" | "status";
/** `say`: the confirmation shown under the box; `why`: the whole sentence shown when it failed. */
export type Done = { ok: true; say?: string } | { ok: false; why: string };
/** What the page around the box can do. `null` as value: the default (model) or Auto (effort); `plan` and `status` always get null. */
export type Handlers = Partial<Record<Deed, (value: string | null) => Promise<Done>>>;

/** `send`: words that go to Claude once the deed is done. `unknown` may still go: sending the same text again does it. `ours`: the name is known, what follows it is not. */
export type Decision =
  | { to: "claude" } | { to: "open"; picker: Picker } | { to: "go"; href: string }
  | { to: "run"; deed: Deed; value: string | null; send?: string }
  | { to: "box"; act: BoxAct; arg: string }
  | { to: "refuse"; say: string } | { to: "unknown"; say: string; ours?: true };
type BoxAct = "clear" | "help" | "shortcuts" | "aside";

const SAY = words(
  {
    about: {
      clear: "Start a new chat", effort: "How hard Claude thinks", model: "Which model answers", permissions: "What Claude may do without asking", plan: "Plan first, change nothing yet",
      rename: "Give this chat another name", status: "Show this chat's Overview", btw: "Ask on the side while the work goes on", help: "Show every command", keybindings: "Show the keyboard shortcuts",
      tasks: "Open the tasks", resume: "Open past chats", config: "Open Claude's settings", mcp: "Open the MCP servers", hooks: "Open the hooks", skills: "Open the skills", plugin: "Open the plugins",
      memory: "Open CLAUDE.md, which Claude always reads", agents: "Open the agents", login: "See how Claude is signed in",
      context: "Show how full this chat is", compact: "Summarize this chat to make room", init: "Write a CLAUDE.md for this project", review: "Review code changes", "security-review": "Check the changes for security problems",
      usage: "Show what your plan has used", cost: "Show what this chat cost", doctor: "Check the Claude Code setup",
    } as Readonly<Record<string, string>>,
    takes: { level: "[level]", model: "[haiku|sonnet|opus|default]", text: "[text]", name: "<name>", question: "<question>" },
    levels: (choices: string) => `That is not an effort level. Choose one of: ${choices}.`, models: (choices: string) => `That model is not known here. Choose one of: ${choices}, or a full claude-… name.`,
    noName: "Write the new name after /rename.", noQuestion: "Write your question after /btw.",
    alone: (name: string) => `/${name} takes nothing after it. Send it alone, or start your message without the slash.`, notHere: (name: string) => `/${name} does not work in this chat.`,
    unknown: (name: string, closest: string) => `No command /${name}${closest && `; closest: ${closest}`}.`,
    fast: "/fast does not work here. Try /effort low or /model haiku.", export: "/export does not work here. Ask Claude to write the chat to a file.", copy: "/copy does not work here. Select the answer and copy it.",
    rewind: "/rewind does not work here. Ask Claude to put back what it changed.", leave: "Not needed here: just leave the page. The chat stays.", logout: "Sign out in the terminal: claude auth logout.",
    terminal: (name: string) => `/${name} works only in the terminal.`,
  },
  {
    about: {
      clear: "Mulai chat baru", effort: "Seberapa dalam Claude berpikir", model: "Model yang menjawab", permissions: "Yang boleh dilakukan Claude tanpa bertanya", plan: "Buat rencana dulu, belum mengubah apa pun",
      rename: "Ganti nama chat ini", status: "Tampilkan Overview chat ini", btw: "Tanya di samping selagi pekerjaan berjalan", help: "Tampilkan semua perintah", keybindings: "Tampilkan shortcut keyboard",
      tasks: "Buka halaman tugas", resume: "Buka chat yang lalu", config: "Buka pengaturan Claude", mcp: "Buka server MCP", hooks: "Buka hook", skills: "Buka skill", plugin: "Buka plugin",
      memory: "Buka CLAUDE.md, yang selalu dibaca Claude", agents: "Buka halaman agen", login: "Lihat cara Claude masuk ke akun",
      context: "Tampilkan seberapa penuh chat ini", compact: "Ringkas chat ini supaya lega", init: "Tulis CLAUDE.md untuk proyek ini", review: "Tinjau perubahan kode", "security-review": "Periksa masalah keamanan pada perubahan",
      usage: "Tampilkan pemakaian paket Anda", cost: "Tampilkan biaya chat ini", doctor: "Periksa pemasangan Claude Code",
    },
    takes: { level: "[tingkat]", model: "[haiku|sonnet|opus|default]", text: "[teks]", name: "<nama>", question: "<pertanyaan>" },
    levels: (choices) => `Tingkat effort itu tidak ada. Pilih salah satu: ${choices}.`, models: (choices) => `Model itu tidak dikenal di sini. Pilih salah satu: ${choices}, atau nama lengkap claude-….`,
    noName: "Tulis nama barunya setelah /rename.", noQuestion: "Tulis pertanyaan Anda setelah /btw.",
    alone: (name) => `/${name} tidak memakai kata tambahan. Kirim perintahnya saja, atau mulai pesan tanpa garis miring.`, notHere: (name) => `/${name} tidak bisa dipakai di chat ini.`,
    unknown: (name, closest) => `Tidak ada perintah /${name}${closest && `; yang mirip: ${closest}`}.`,
    fast: "/fast tidak bisa dipakai di sini. Coba /effort low atau /model haiku.", export: "/export tidak bisa dipakai di sini. Minta Claude menulis chat ini ke file.", copy: "/copy tidak bisa dipakai di sini. Pilih jawabannya lalu salin.",
    rewind: "/rewind tidak bisa dipakai di sini. Minta Claude mengembalikan perubahannya.", leave: "Tidak perlu di sini: tinggalkan saja halamannya. Chat tetap ada.", logout: "Keluar dari akun lewat terminal: claude auth logout.",
    terminal: (name) => `/${name} hanya bisa dipakai di terminal.`,
  },
);
type Words = ReturnType<typeof SAY>;

interface Own {
  name: string;
  /** Other names for it. */
  as?: readonly string[];
  takes?: keyof Words["takes"];
  /** Says nothing without its argument. */
  needs?: true;
  /** What the page must offer for it. */
  deed?: Deed;
  /** What it does alone. */
  open?: Picker;
  act?: BoxAct;
  href?: () => string;
}
const claude = (tab: ClaudeTab) => () => claudeHref(tab);
/** The dashboard's own, in the order of the menu. */
const OWN: readonly Own[] = [
  { name: "clear", as: ["new", "reset"], act: "clear" },
  { name: "effort", takes: "level", deed: "effort", open: "effort" },
  { name: "model", takes: "model", deed: "model", open: "model" },
  { name: "permissions", deed: "plan", open: "mode" },
  { name: "plan", takes: "text", deed: "plan" },
  { name: "rename", takes: "name", needs: true, deed: "rename" },
  { name: "status", deed: "status" },
  { name: "btw", takes: "question", needs: true, act: "aside" },
  { name: "help", act: "help" },
  { name: "tasks", href: () => `#${TASKS_ROUTE}` },
  { name: "resume", as: ["continue"], href: () => "#/sessions" },
  { name: "config", href: claude("settings") },
  { name: "mcp", href: claude("mcp") },
  { name: "hooks", href: claude("hooks") },
  { name: "skills", href: claude("skills") },
  { name: "plugin", href: claude("plugins") },
  { name: "memory", href: claude("memory") },
  { name: "agents", href: () => "#/agents" },
  { name: "keybindings", act: "shortcuts" },
  // The "Connections" card (claude.connection.tsx) says how Claude is signed in.
  { name: "login", href: () => settingsHref("claude-code", { focus: "claude-connections" }) },
];
const ownOf = (name: string): Own | undefined => OWN.find((o) => o.name === name || o.as?.includes(name));
export const isOwn = (name: string): boolean => !!ownOf(name);

/** Claude's own that answer in a chat. */
const CLAUDES: readonly string[] = ["context", "compact", "init", "review", "security-review", "usage", "cost", "doctor"];
const ONLY_TERMINAL: readonly string[] = ["add-dir", "vim", "theme", "ide", "terminal-setup", "statusline", "sandbox"];
/** Why a command cannot work here; null = not one of those. */
function refusalOf(name: string): string | null {
  const t = SAY();
  if (ONLY_TERMINAL.includes(name)) return t.terminal(name);
  switch (name) {
    case "fast": case "export": case "copy": case "rewind": case "logout": return t[name];
    case "exit": case "quit": return t.leave;
    default: return null;
  }
}
/** A name this page knows, whoever it is for: the menu never turns it into another one. */
export const isKnown = (name: string): boolean => isOwn(name) || CLAUDES.includes(name) || refusalOf(name) !== null;
/** What a command of ours or a built-in of Claude does, in a few words. */
export const aboutOf = (name: string): string | undefined => (Object.hasOwn(SAY().about, name) ? SAY().about[name] : undefined);

/** Our rows of the menu, only those that work: what the page cannot do, or a read-only dashboard may not, is left out. */
export function ownItems(s: { can: Handlers; aside: boolean; readOnly: boolean }): SlashItem[] {
  return OWN.filter((o) => (o.act === "aside" ? s.aside && !s.readOnly : !o.deed || (!!s.can[o.deed] && (!s.readOnly || o.deed === "status"))))
    .map((o) => ({ name: o.name, kind: "command", own: true, about: aboutOf(o.name), takes: o.takes && SAY().takes[o.takes], needs: o.needs, as: o.as }));
}

/** First words of a path on disk: "/tmp is full" is a sentence. */
const ROOTS = new Set(["tmp", "etc", "usr", "var", "opt", "home", "bin", "dev", "users", "applications", "library", "volumes", "private"]);
/** Longest line that can be a command of ours: more is a message that happens to start like one. */
const LINE_MAX = 200;
const NEAR_MAX = 3;

function nearest(name: string, names: readonly string[]): string {
  const max = typoBudget(name.length);
  return [...new Set(names)].map((n) => ({ n, far: editDistance(name, n, max) })).filter((x) => x.far <= max).sort((a, b) => a.far - b.far).slice(0, NEAR_MAX).map((x) => `/${x.n}`).join(", ");
}

function decideOwn(own: Own, typed: string, arg: string, can: Handlers): Decision {
  const t = SAY();
  if (own.deed && !can[own.deed]) return { to: "refuse", say: t.notHere(typed) };
  if (own.act === "aside") return arg ? { to: "box", act: "aside", arg } : { to: "refuse", say: t.noQuestion };
  if (own.act) return { to: "box", act: own.act, arg: "" };
  if (own.href) return { to: "go", href: own.href() };
  if (own.open && !arg) return { to: "open", picker: own.open };
  const low = arg.toLowerCase();
  switch (own.deed) {
    case "plan": return { to: "run", deed: "plan", value: null, ...(arg && { send: arg }) };
    case "rename": return arg ? { to: "run", deed: "rename", value: arg } : { to: "refuse", say: t.noName };
    case "effort": {
      const levels = effortChoices(undefined).flatMap((c) => c.value ?? []);
      if (low === "auto" || low === "default") return { to: "run", deed: "effort", value: null };
      // Claude's own switch, not a level.
      if (/^ultracode(\s|$)/.test(low)) return { to: "claude" };
      return levels.some((l) => l === low) ? { to: "run", deed: "effort", value: low } : { to: "unknown", ours: true, say: t.levels([...levels, "auto"].join(", ")) };
    }
    case "model": {
      const models = MODEL_CHOICES.flatMap((c) => c.value ?? []);
      if (low === "default") return { to: "run", deed: "model", value: null };
      return models.some((m) => m === low) || /^claude-\S+$/.test(low) ? { to: "run", deed: "model", value: low } : { to: "unknown", ours: true, say: t.models([...models, "default"].join(", ")) };
    }
    default: return { to: "run", deed: own.deed!, value: null };
  }
}

/** What to do with a message that starts with "/"; null = it is no command (a path, a sentence), so it is sent as it is. */
export function decide(text: string, meta: Pick<ChatMeta, "slashCommands" | "skills">, can: Handlers): Decision | null {
  const line = text.trim();
  const name = /^\/([a-z0-9][\w:.-]*)(?=\s|$)/i.exec(line)?.[1]?.toLowerCase();
  if (!name) return null;
  const arg = line.slice(name.length + 1).trim();
  const listed = [...meta.slashCommands, ...meta.skills].map((n) => n.replace(/^\//, "").toLowerCase());
  const isListed = listed.includes(name);
  if (ROOTS.has(name) && !isListed) return null;
  const short = !line.includes("\n") && line.length <= LINE_MAX;
  const own = ownOf(name);
  if (own) {
    if (!short && own.name !== "plan" && own.act !== "aside") return { to: "claude" };
    // Claude may read `/clear the cache` as `/clear` and forget the whole chat, so that one is never sent.
    if (arg && own.act === "clear") return { to: "refuse", say: SAY().alone(name) };
    // Claude's own form of the command may take words ours does not (`/mcp enable x`).
    if (arg && !own.takes) return isListed ? { to: "claude" } : { to: "unknown", ours: true, say: SAY().alone(name) };
    return decideOwn(own, name, arg, can);
  }
  if (isListed || CLAUDES.includes(name) || !short) return { to: "claude" };
  const no = refusalOf(name);
  if (no) return { to: "refuse", say: no };
  // Before Claude has said what it has, nothing can be called unknown.
  if (!listed.length) return { to: "claude" };
  const offered = OWN.filter((o) => !o.deed || can[o.deed]).flatMap((o) => [o.name, ...(o.as ?? [])]);
  return { to: "unknown", say: SAY().unknown(name, nearest(name, [...offered, ...CLAUDES, ...listed])) };
}

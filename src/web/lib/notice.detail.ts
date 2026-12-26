import type { Capability } from "../../policy/policy.types.ts";
import type { AuditDetail, AuditRow, LogDetail } from "../../server/policy.types.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { fmtTime } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { botName, isDivisionManager } from "@/lib/bot.persona.ts";
import { settingLabel } from "@/lib/claude.settings.catalog.ts";
import { ENTRIES, keysOf } from "@/lib/settings.registry.ts";
import { agentLabel, CAP_PLAIN, changeWho, noticeText } from "@/lib/protection.text.ts";
import { type Lang, words } from "../../lang/lang.ts";

// "What happened" rows in plain words (v3.13.0): who, what on which target, the outcome and the rule behind it.

const SAY = words(
  {
    notRecorded: "Details weren't recorded for this event (before this version).",
    intro: "For your information; nothing here waits for you.",
    detailNote: {
      full: "The project, file or folder and the command are recorded on this computer only, with passwords and keys removed.",
      basic: "File and folder names are recorded on this computer only; commands are not.",
      off: "Commands and paths are not recorded (setting logDetail is off).",
    } satisfies Record<LogDetail, string>,
    unknownAgent: "An agent claude-manager didn't recognise", notInAgents: "not in your agents",
    /** [after it happened, as asked or tried] per capability. */
    action: {
      read: ["Read", "read"], edit: ["Edited", "edit"], test: ["Ran tests", "run tests"], shell: ["Ran", "run"], web: ["Opened", "open"],
      agents: ["Started agent", "start agent"], git: ["Ran git", "run git"], push: ["Pushed or published", "push or publish"],
      mcp: ["Used", "use"], secrets: ["Used secret file", "use secret file"], control: ["Changed the protection", "change the protection"], delete: ["Deleted folder", "delete folder"],
    } satisfies Record<Capability, [done: string, base: string]>,
    askedTo: (base: string) => `Asked to ${base}`, triedTo: (base: string) => `Tried to ${base}`, mcpTools: " MCP tools",
    inProject: "in",
    outcome: { toManager: "Sent to its manager", blocked: "Blocked", asked: "Asked you", allowed: "Allowed", kept: "Kept working", failed: "Failed" },
    rule: {
      role: { by: "Your rule on the Protection page" },
      protect: { chip: (cap: string) => `Protection · ${cap}`, by: "Protection mode (no rule of yours)" },
      notice: { chip: "Noted only", by: "Nothing decided it; noted for you" },
      grant: { chip: "Manager's grant", by: "A manager's time-limited grant" },
      order: { chip: "Your order", by: "You, in chat" },
      toManager: { chip: "Manager decides", by: "Protection: let the manager decide" },
      unattended: { chip: "Scheduled run", by: "Autopilot: nobody to ask in a scheduled run" },
      sleep: { chip: "Sleep mode", by: "Autopilot (sleep mode)" },
      cmTools: { chip: "Manager tools", by: "Built in: a manager may use its own tools" },
      change: { chip: "Manager change", by: "A manager, through claude-manager" },
      builtIn: { chip: "Built-in rule", by: "claude-manager" },
    },
    /** Rules recorded outside the protection matrix (tools, guards, errors), by their head. */
    other: {
      "secret-exec": { chip: "Secret used", by: "You: a stored secret, through secret exec" },
      "telegram-send": { chip: "Telegram", by: "Your Telegram link" },
      browser: { chip: "Browser", by: "The browser tool" },
      "process-stop": { chip: "Process stop", by: "The Machine page" },
      "app-quit": { chip: "App quit", by: "The Machine page" },
      "hook-error": { chip: "Hook error", by: "claude-manager's hook failed; nothing was decided" },
      worker: { chip: "Built-in guard", by: "Built in: only the manager's own session may do this" },
      agent: { chip: "Built-in guard", by: "Built in: only you may use this channel" },
      owner: { chip: "Built-in guard", by: "Built in: only you may do this" },
      "unknown-tool": { chip: "Unknown tool", by: "No rule names this tool" },
    },
    field: {
      agent: "Agent", role: "Role", action: "Action", target: "Target", command: "Command", tool: "Tool", project: "Project", chat: "Chat", manager: "Manager",
      outcome: "Outcome", rule: "Rule", by: "Decided by", mode: "Mode", time: "Time", repeated: "Repeated",
    },
    times: (n: number) => `${n} times in a row`,
    openChat: "Open chat", copy: "Copy details",
  },
  {
    notRecorded: "Rincian kejadian ini tidak dicatat (terjadi sebelum versi ini).",
    intro: "Sekadar informasi; tidak ada yang menunggu Anda di sini.",
    detailNote: {
      full: "Proyek, file atau folder, dan perintahnya dicatat hanya di komputer ini, tanpa password dan kunci.",
      basic: "Nama file dan folder dicatat hanya di komputer ini; perintahnya tidak.",
      off: "Perintah dan lokasi file tidak dicatat (pengaturan logDetail bernilai off).",
    },
    unknownAgent: "Agent yang tidak dikenali claude-manager", notInAgents: "tidak ada di list agent Anda",
    action: {
      read: ["Membaca", "membaca"], edit: ["Mengubah", "mengubah"], test: ["Menjalankan tes", "menjalankan tes"], shell: ["Menjalankan", "menjalankan"], web: ["Membuka", "membuka"],
      agents: ["Memulai agent", "memulai agent"], git: ["Menjalankan git", "menjalankan git"], push: ["Melakukan push atau publish", "melakukan push atau publish"],
      mcp: ["Memakai", "memakai"], secrets: ["Memakai file rahasia", "memakai file rahasia"], control: ["Mengubah perlindungan", "mengubah perlindungan"], delete: ["Menghapus folder", "menghapus folder"],
    },
    askedTo: (base) => `Meminta izin untuk ${base}`, triedTo: (base) => `Mencoba ${base}`, mcpTools: " tool MCP",
    inProject: "di",
    outcome: { toManager: "Diteruskan ke managernya", blocked: "Diblokir", asked: "Bertanya kepada Anda", allowed: "Diizinkan", kept: "Disuruh lanjut", failed: "Gagal" },
    rule: {
      role: { by: "Aturan Anda di halaman Protection" },
      protect: { chip: (cap) => `Protection · ${cap}`, by: "Mode Protection (bukan aturan Anda)" },
      notice: { chip: "Hanya dicatat", by: "Tidak ada yang memutuskan; dicatat untuk Anda" },
      grant: { chip: "Izin dari manager", by: "Izin berbatas waktu dari manager" },
      order: { chip: "Perintah Anda", by: "Anda, lewat chat" },
      toManager: { chip: "Manager memutuskan", by: "Protection: manager yang memutuskan" },
      unattended: { chip: "Jalan terjadwal", by: "Autopilot: tidak ada yang bisa ditanya saat jalan terjadwal" },
      sleep: { chip: "Mode tidur", by: "Autopilot (mode tidur)" },
      cmTools: { chip: "Tool manager", by: "Bawaan: manager boleh memakai tool-nya sendiri" },
      change: { chip: "Perubahan oleh manager", by: "Manager, lewat claude-manager" },
      builtIn: { chip: "Aturan bawaan", by: "claude-manager" },
    },
    other: {
      "secret-exec": { chip: "Rahasia dipakai", by: "Anda: rahasia tersimpan, lewat secret exec" },
      "telegram-send": { chip: "Telegram", by: "Sambungan Telegram Anda" },
      browser: { chip: "Browser", by: "Tool browser" },
      "process-stop": { chip: "Proses dihentikan", by: "Halaman Machine" },
      "app-quit": { chip: "Aplikasi dikeluarkan", by: "Halaman Machine" },
      "hook-error": { chip: "Kesalahan hook", by: "Hook claude-manager gagal; tidak ada yang diputuskan" },
      worker: { chip: "Penjaga bawaan", by: "Bawaan: hanya sesi manager sendiri yang boleh" },
      agent: { chip: "Penjaga bawaan", by: "Bawaan: hanya Anda yang boleh memakai jalur ini" },
      owner: { chip: "Penjaga bawaan", by: "Bawaan: hanya Anda yang boleh" },
      "unknown-tool": { chip: "Tool tak dikenal", by: "Tidak ada aturan yang menyebut tool ini" },
    },
    field: {
      agent: "Agent", role: "Peran", action: "Tindakan", target: "Sasaran", command: "Perintah", tool: "Tool", project: "Proyek", chat: "Chat", manager: "Manager",
      outcome: "Hasil", rule: "Aturan", by: "Diputuskan oleh", mode: "Mode", time: "Waktu", repeated: "Diulang",
    },
    times: (n) => `${n} kali berturut-turut`,
    openChat: "Buka chat", copy: "Salin rincian",
  },
);

/** The words of a "What happened" row that the row itself draws. */
export const noticeWords = () => SAY();
export const notRecorded = (lang?: Lang): string => SAY(lang).notRecorded;
const detailNote = (level: LogDetail): string => `${SAY().intro} ${SAY().detailNote[level]}`;
/** Page subtitle for the `logDetail` level in effect. */
export const LOG_DETAIL_NOTE: Record<LogDetail, string> = {
  get full() { return detailNote("full"); },
  get basic() { return detailNote("basic"); },
  get off() { return detailNote("off"); },
};

/** An agent the policy did not know: row "unknown" and no name of its own. */
export const unknownAgent = (lang?: Lang): string => SAY(lang).unknownAgent;

/** Who did it: the persona nickname of the agent's own name when recorded, else of the policy row; `role` is the row when it differs. */
export function whoOf(r: Pick<AuditRow, "role" | "detail"> & { rule?: string }): { name: string; face: string; role?: string } {
  const own = r.detail?.agent;
  if (r.rule?.startsWith("manager-change:")) return { name: changeWho(own), face: own && isDivisionManager(own) ? own : "manager" };
  if (own) return { name: botName(own), face: own, ...(own !== r.role ? { role: r.role === "unknown" ? SAY().notInAgents : agentLabel(r.role) } : {}) };
  return { name: r.role === "unknown" ? unknownAgent() : r.role === "main" ? agentLabel(r.role) : botName(r.role), face: r.role };
}

const isCap = (c: string | null): c is Capability => !!c && Object.hasOwn(SAY().action, c);
const projectName = (p: string | undefined) => (p ? p.replace(/\/+$/, "").split("/").at(-1) || p : undefined);

/** One action as parts: the verb, its object (a path, command or tool, shown as code) and the project's name. */
export interface Action { verb: string; object?: string; project?: string }

/** The config key a manager's setting change is about. */
const settingKey = (rule: string): string | undefined => /^manager-change:config\.(.+)$/.exec(rule)?.[1];

/** A changed setting is called what Settings calls it, not by its config key. */
function namedSetting(what: string, rule: string): string {
  const key = settingKey(rule);
  return key ? what.replace(key, ENTRIES.find((e) => keysOf(e).includes(key))?.label ?? settingLabel(key)) : what;
}

/** The action of a row in plain words; rows that are not one call (a manager's change, an order, sleep) keep their sentence. */
export function actionOf(r: Pick<AuditRow, "role" | "cap" | "decision" | "rule" | "detail">): Action {
  const d = r.detail;
  const special = /^(?:manager-change:|notice:two-writers|worker:drain|order|revoke|owner-order|sleep:|asleep:ask-user|hook-error:)/.test(r.rule);
  if (!d || !isCap(r.cap) || special || !["notice", "allow", "ask", "deny"].includes(r.decision)) return { verb: namedSetting(noticeText(r), r.rule), project: projectName(d?.project) };
  const t = SAY();
  const [done, base] = t.action[r.cap];
  const verb = r.decision === "ask" ? t.askedTo(base) : r.decision === "deny" ? t.triedTo(base) : done;
  const object = r.cap === "mcp" ? d.tool : r.cap === "delete" || r.cap === "secrets" ? d.target ?? d.command : d.command ?? d.target ?? (r.cap === "web" ? d.tool : undefined);
  return { verb: object ? verb : `${verb}${r.cap === "mcp" ? t.mcpTools : ""}`, object, project: projectName(d.project) };
}

/** The action as one line: "Deleted folder `dist/qa` in claude-smart-model". */
export function actionSentence(r: Parameters<typeof actionOf>[0]): string {
  const a = actionOf(r);
  return `${a.verb}${a.object ? ` \`${a.object}\`` : ""}${a.project ? ` ${SAY().inProject} ${a.project}` : ""}`;
}

/** Outcome badge. A notice is a call nothing stopped; an Ask's answer is given in Claude Code or the dashboard, not in this record. */
export function outcomeOf(r: Pick<AuditRow, "decision" | "rule">): { label: string; tone: ToneKey } {
  const t = SAY().outcome;
  if (r.decision === "deny") return r.rule.startsWith("to-manager:") ? { label: t.toManager, tone: "warning" } : { label: t.blocked, tone: "danger" };
  if (r.decision === "ask") return { label: t.asked, tone: "warning" };
  if (r.decision === "allow" || r.decision === "notice") return { label: t.allowed, tone: "success" };
  if (r.decision === "block") return { label: t.kept, tone: "info" };
  if (r.decision === "error") return { label: t.failed, tone: "danger" };
  return { label: r.decision, tone: "neutral" };
}

const capName = (c: string | undefined) => (isCap(c ?? null) ? CAP_PLAIN[c as Capability] : c ?? "");

/** The rule behind the outcome, and who decided: policy, the owner, a manager or autopilot. */
export function ruleOf(rule: string): { chip: string; by: string } {
  const [head = "", rest = ""] = rule.split(/:(.*)/s);
  const cell = /^([^.]+)\.(.+)$/.exec(rest);
  const t = SAY().rule;
  if (head === "role" && cell) return { chip: `${agentLabel(cell[1]!)} · ${capName(cell[2])}`, by: t.role.by };
  if (head === "protect") return { chip: t.protect.chip(capName(rest)), by: t.protect.by };
  if (head === "notice") return t.notice;
  if (head === "overlay" || head === "delegated") return t.grant;
  if (head === "owner-order" || head === "order-worker" || head === "order" || head === "revoke") return t.order;
  if (head === "to-manager") return t.toManager;
  if (head === "unattended") return t.unattended;
  if (head === "sleep" || head === "asleep") return t.sleep;
  if (head === "main" && rest === "cm-tools") return t.cmTools;
  if (head === "manager-change") return t.change;
  return (SAY().other as Record<string, { chip: string; by: string }>)[head] ?? t.builtIn; // never the raw rule id
}

/** Where "Open chat" goes: the manager when the call ran under one, else the session. */
export function chatHref(r: Pick<AuditRow, "session_id" | "detail">): string | null {
  if (r.detail?.manager) return hashHref(`/managers/${encodeURIComponent(r.detail.manager)}`, {});
  return r.session_id ? hashHref(`/sessions/${encodeURIComponent(r.session_id)}`, {}) : null;
}

/** A label, its value and, for a renamed setting, the raw key as the value's title. */
export type DetailField = [label: string, value: string, title?: string];

/** Every recorded field as label/value pairs, in reading order; absent fields are left out. */
export function detailFields(r: AuditRow): DetailField[] {
  const d: AuditDetail = r.detail ?? {};
  const who = whoOf(r);
  const { chip, by } = ruleOf(r.rule);
  const f = SAY().field;
  const out: [string, string | null | undefined, string?][] = [
    [f.agent, who.name], [f.role, who.role], [f.action, actionSentence(r), settingKey(r.rule)],
    [f.target, d.target], [f.command, d.command], [f.tool, d.tool ?? r.tool], [f.project, d.project], [f.chat, r.session_id], [f.manager, d.manager],
    [f.outcome, outcomeOf(r).label], [f.rule, chip], [f.by, by], [f.mode, r.mode], [f.time, fmtTime(r.ts)],
  ];
  return out.filter((x): x is DetailField => !!x[1]);
}

/** "Copy details": the fields as `Label: value` lines. */
export const detailsText = (r: AuditRow): string =>
  [...detailFields(r).map(([k, v]) => `${k}: ${v}`), ...(r.detail ? [] : [notRecorded()])].join("\n");

/** Rows that read the same (who, outcome, rule, target, command, chat) next to each other; `count` = how many. */
export interface NoticeGroup { row: AuditRow; count: number; ids: string[] }
const sameKey = (r: AuditRow) =>
  JSON.stringify([r.role, r.decision, r.rule, r.cap, r.session_id, r.detail?.agent, r.detail?.target, r.detail?.command, r.detail?.tool]);

/** Groups identical consecutive rows (a page is newest first, so the group shows its newest row). */
export function groupNotices(rows: readonly AuditRow[]): NoticeGroup[] {
  const out: NoticeGroup[] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last && sameKey(last.row) === sameKey(r)) {
      last.count++;
      last.ids.push(r.id);
    } else out.push({ row: r, count: 1, ids: [r.id] });
  }
  return out;
}

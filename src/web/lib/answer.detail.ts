import type { Approval } from "../../host/approvals.ts";
import type { Capability, PolicyChange } from "../../policy/policy.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { decidedByManager, summarizeInput, whoAnswered } from "@/lib/approval.summary.ts";
import { fmtProject, fmtTime } from "@/lib/format.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { notRecorded as notRecordedText, unknownAgent } from "@/lib/notice.detail.ts";
import { agentLabel, CAP_VERB, DECISION_EN } from "@/lib/protection.text.ts";
import { currentLang, words } from "../../lang/lang.ts";

// "Your answers" rows in plain words (v3.13.0): who asked, what for, your answer, where it applies and whether it still does.

/** Where an answer is changed or revoked: Settings › Protection. */
export const PROTECTION_HREF = settingsHref("protection");
/** Where an "Always allow" rule (a Claude Code permission rule of the project) is seen and removed. */
export const CLAUDE_RULES_HREF = settingsHref("claude-code");

/**
 * What a capability lets an agent do, a bit more spelled out than CAP_VERB where the short form is unclear. English only, so this
 * file is not on web.lang.test.ts's DONE list.
 */
const LET: Partial<Record<Capability, string>> = { agents: "start other agents (helpers)",mcp: "use MCP tools (other apps' tools)", control: "change this protection" };
const verbOf = (c: Capability): string => (currentLang() === "id" ? SAY().verb[c] : LET[c] ?? CAP_VERB[c]) ?? c;

const SAY = words(
  {
    verb: CAP_VERB,
decision: DECISION_EN, session: agentLabel("main", "en"), otherAgent: agentLabel("unknown", "en"), unrecognised: "an unrecognised agent",
    unknownAgent: unknownAgent("en"), notRecorded: notRecordedText("en"),
    allow: (who: string, verb: string) => `Let ${who} ${verb}`, stop: (who: string, verb: string) => `Stop ${who} from being able to ${verb}`,
    ask: (who: string, verb: string) => `Ask you before ${who} may ${verb}`, back: (who: string, verb: string) => `Go back to the default for ${who}: ${verb}`,
    notKnown: (worker: string) => `Not recognised: ${worker} is not one of your agents, so the rule for any other agent applies`,
    revoke: "Change or revoke in Protection", nothing: "Nothing was changed", expiredNothing: "Expired before an answer; nothing was changed",
    ended: (at: string) => `Ended ${at}`, checking: "Checking…", stillIn: (until: string | null) => `Still in effect${until ? ` until ${until}` : ""}`, noLonger: "No longer in effect: changed since",
    denied: "Denied", notAnswered: "Not answered", forDay: "Allowed for 24 h", always: "Always", once: "Allowed once", timedOut: "Timed out", away: "Not answered (away)", chatStopped: "Chat stopped",
    thisChat: "This chat", thisProject: "This project", everywhere: "Everywhere",
    watcher: "claude-manager (you kept being asked for this)", itsManager: "Its manager", projectAt: (dir: string) => `This project (${dir})`, changeIt: "Change the protection",
    question: "Ask you a question", plan: "Go ahead with its plan", use: (tool: string, object: string) => `Use ${tool}${object ? `: ${object}` : ""}`,
    saved: "Saved as a Claude Code permission rule of this project", seeRule: "See or remove it on the Claude page", usedOnce: "Used once; nothing stays allowed", nothingAllowed: "Nothing was allowed",
    workerOf: "A helper of this manager", theManager: "The manager", aWorker: "A helper",
    agent: "Agent", why: "Why unrecognised", askedBy: "Asked by", what: "What", rule: "Rule", blocked: "Blocked tool", reason: "Reason given", times: "Times asked",
    decided: "Answer", yours: "Your answer", applies: "Applies to", note: "Your note", manager: "Manager", worker: "Helper", tool: "Tool", answeredBy: "Answered by", asked: "Asked", answered: "Answered",
    chat: "Chat", status: "Status",
  },
  {
    verb: {
      read: "membaca file", edit: "mengubah file", test: "menjalankan tes", shell: "menjalankan perintah shell", web: "memakai web", agents: "memulai agent lain (helper)", git: "memakai git",
      push: "melakukan push", mcp: "memakai tool MCP (tool aplikasi lain)", secrets: "memakai file rahasia", control: "mengubah perlindungan ini", delete: "menghapus folder",
    },
    decision: { allow: "Izinkan", ask: "Tanya", deny: "Blokir", default: "Bawaan" }, session: "Sesi Anda", otherAgent: "Agent lain mana pun", unrecognised: "agent yang tidak dikenali",
    unknownAgent: "Agent yang tidak dikenali claude-manager", notRecorded: "Rincian kejadian ini tidak tercatat (sebelum versi ini).",
    allow: (who, verb) => `Izinkan ${who} ${verb}`, stop: (who, verb) => `Hentikan ${who} agar tidak bisa ${verb}`,
    ask: (who, verb) => `Tanya Anda dulu sebelum ${who} boleh ${verb}`, back: (who, verb) => `Kembali ke bawaan untuk ${who}: ${verb}`,
    notKnown: (worker) => `Tidak dikenali: ${worker} bukan salah satu agent Anda, jadi yang berlaku aturan untuk agent lain`,
    revoke: "Ubah atau cabut di Protection", nothing: "Tidak ada yang diubah", expiredNothing: "Kedaluwarsa sebelum dijawab; tidak ada yang diubah",
    ended: (at) => `Berakhir ${at}`, checking: "Memeriksa…", stillIn: (until) => `Masih berlaku${until ? ` sampai ${until}` : ""}`, noLonger: "Tidak berlaku lagi: sudah diubah",
    denied: "Ditolak", notAnswered: "Tidak dijawab", forDay: "Diizinkan 24 jam", always: "Selalu", once: "Diizinkan sekali", timedOut: "Waktunya habis", away: "Tidak dijawab (tidak di tempat)", chatStopped: "Chat berhenti",
    thisChat: "Chat ini", thisProject: "Proyek ini", everywhere: "Di mana saja",
    watcher: "claude-manager (Anda terus ditanya soal ini)", itsManager: "Manager-nya", projectAt: (dir) => `Proyek ini (${dir})`, changeIt: "Ubah perlindungan",
    question: "Mengajukan pertanyaan kepada Anda", plan: "Lanjut dengan rencananya", use: (tool, object) => `Memakai ${tool}${object ? `: ${object}` : ""}`,
    saved: "Disimpan sebagai aturan izin Claude Code di proyek ini", seeRule: "Lihat atau hapus di halaman Claude", usedOnce: "Dipakai sekali; tidak ada yang tetap diizinkan", nothingAllowed: "Tidak ada yang diizinkan",
    workerOf: "Helper dari manager ini", theManager: "Manager", aWorker: "Helper",
    agent: "Agent", why: "Kenapa tidak dikenali", askedBy: "Diminta oleh", what: "Apa", rule: "Aturan", blocked: "Tool yang diblokir", reason: "Alasan yang diberikan", times: "Berapa kali ditanya",
    decided: "Jawaban", yours: "Jawaban Anda", applies: "Berlaku untuk", note: "Catatan Anda", manager: "Manager", worker: "Helper", tool: "Tool", answeredBy: "Dijawab oleh", asked: "Ditanyakan", answered: "Dijawab",
    chat: "Chat", status: "Status",
  },
);

/** The labels of the expanded row that the page draws or matches: one source for both ends. */
export const answerLabels = (): { chat: string; status: string; mono: string[] } => {
  const t = SAY();
  return { chat: t.chat, status: t.status, mono: [t.manager, t.worker] };
};
/** The line of an old record that lacks details. */
export const notRecorded = (): string => SAY().notRecorded;

export type Scope = string;
/** null = unknown (the policy has not loaded, or nothing remains to check). */
export interface Effect { text: string; active: boolean | null; href?: string; linkText?: string }

export interface AnswerRow {
  id: string;
  kind: "policy" | "approval";
  /** Agent face key, its shown name and, for one the policy did not know, why. */
  who: { face: string; name: string; why?: string };
  /** Plain words, with the agent in `name` slots: "Let coder start other agents (helpers)". */
  what: string;
  answer: string;
  answerTone: "success" | "danger" | "warning" | "neutral";
  scope: Scope;
  effect: Effect;
  managerId: string | null;
  at: string | undefined;
  askedAt: string | undefined;
  /** Label/value pairs for the expanded row. */
  fields: [string, string][];
  /** Old record that lacks who or what exactly: the row says so. */
  partial: boolean;
  /** A policy request answered "Allow for 24 h": the row offers "Revoke now" while it runs. */
  temporary?: NonNullable<RequestView["temporary"]>;
  /** "Decided by Manager parrot" when a manager answered, not the owner. */
  decidedBy?: string;
  /** Closed because its chat stopped: nobody refused it. */
  stopped?: true;
}

/** The agent a change is about, as a person reads it. */
function whoOfChange(row: string, worker: string | undefined): AnswerRow["who"] {
  if (row !== "unknown") return { face: row, name: rowName(row) };
  if (worker && worker !== "unknown") return { face: worker, name: worker, why: SAY().notKnown(worker) };
  return { face: "unknown", name: SAY().unknownAgent };
}

/** agentLabel in the page's language. */
const rowName = (row: string): string => (row === "main" ? SAY().session : row === "unknown" ? SAY().otherAgent : agentLabel(row));

/** "Let coder start other agents (helpers)" ·"Block an unrecognised agent from running …" · "Ask you before …". */
export function changeText(c: Pick<PolicyChange, "row" | "capability" | "decision">): string {
  const t = SAY();
  const who = c.row === "unknown" ? t.unrecognised : rowName(c.row);
  const verb = verbOf(c.capability);
  if (c.decision === "allow") return t.allow(who, verb);
  if (c.decision === "deny") return t.stop(who, verb);
  if (c.decision === "ask") return t.ask(who, verb);
  return t.back(who, verb);
}

/** Whether each change is still what the Protection page has. */
function policyEffect(r: RequestView, policy: PolicyResponse | undefined, now: number): Effect {
  const t = SAY();
  const link = { href: PROTECTION_HREF, linkText: t.revoke };
  if (r.status === "denied") return { text: t.nothing, active: null };
  if (r.status !== "approved") return { text: t.expiredNothing, active: null };
  if (r.temporary && Date.parse(r.temporary.until) <= now) return { text: t.ended(fmtTime(r.temporary.until)), active: false, ...link };
  if (!policy) return { text: t.checking, active: null, ...link };
  const held = r.changes.every((c) => policy.rows.find((x) => x.row === c.row)?.cells[c.capability]?.decision === c.decision);
  const until = r.temporary ? fmtTime(r.temporary.until) : null;
  return held ? { text: t.stillIn(until), active: true, ...link } : { text: t.noLonger, active: false, ...link };
}

/** One answered policy request as an answer row. */
export function policyAnswer(r: RequestView, policy: PolicyResponse | undefined, now = Date.now()): AnswerRow {
  const first = r.changes[0];
  const who = whoOfChange(first?.row ?? "unknown", r.blocked?.worker);
  const t = SAY();
  const answer = r.status === "denied" ? t.denied : r.status === "expired" ? t.notAnswered : r.answer === "temporary" ? t.forDay : t.always;
  const inProject = policy?.config?.scope === "project";
  const scope: Scope = inProject ? t.thisProject : t.everywhere;
  const asker = r.source === "watcher" ? t.watcher : r.managerId ? t.itsManager : undefined;
  const fields: [string, string | undefined][] = [
    [t.agent, who.name], [t.why, who.why], [t.askedBy, asker], [t.what, r.changes.map(changeText).join("; ")],
    [t.rule, r.changes.map((c) => `${rowName(c.row)} · ${c.capability} → ${t.decision[c.decision]}`).join("; ")],
    [t.blocked, r.blocked?.tool], [t.reason, r.reasons.at(-1)], [t.times, r.count > 1 ? String(r.count) : undefined],
    [t.yours, answer], [t.applies, inProject && policy?.config?.projectDir ? t.projectAt(fmtProject(policy.config.projectDir)) : scope],
    [t.note, r.message], [t.manager, r.managerId], [t.asked, r.createdAt && fmtTime(r.createdAt)], [t.answered, r.answeredAt && fmtTime(r.answeredAt)],
  ];
  return {
    id: r.id, kind: "policy", who, what: r.changes.map(changeText).join("; ") || t.changeIt, answer,
    answerTone: r.status === "denied" ? "danger" : r.status === "approved" ? "success" : "neutral", scope, effect: policyEffect(r, policy, now),
    managerId: r.managerId ?? null, at: r.answeredAt, askedAt: r.createdAt, fields: fields.filter((f): f is [string, string] => !!f[1]),
    partial: !r.blocked && !r.managerId && r.source !== "watcher", ...(r.temporary ? { temporary: r.temporary } : {}),
  };
}

const QUIET_BY = new Set(["timeout", "away"]);
/** The host stores a stop as "denied" with this note (STOPPED_MESSAGE in host/manager.lifecycle.ts, too heavy to import here). */
const CHAT_STOPPED = "manager stopped";

/** One answered approval (a single tool call the CLI asked about) as an answer row. */
export function approvalAnswer(a: Approval, names: Record<string, string>): AnswerRow {
  const quiet = QUIET_BY.has(a.by ?? "");
  const t = SAY();
  const stopped = a.by === "host" && a.message === CHAT_STOPPED;
  const answer = stopped ? t.chatStopped : quiet ? (a.by === "timeout" ? t.timedOut : t.away) : a.status === "denied" ? t.denied : a.always ? t.always : t.once;
  const object = summarizeInput(a.input ?? {});
  const what = a.kind === "question" ? t.question : a.kind === "plan" ? t.plan : t.use(a.tool, object);
  const scope: Scope = a.always ? t.thisProject : t.thisChat;
  const effect: Effect = a.always
    ? { text: t.saved, active: true, href: CLAUDE_RULES_HREF, linkText: t.seeRule }
    : { text: a.status === "allowed" ? t.usedOnce : t.nothingAllowed, active: null };
  const decidedBy = decidedByManager(a.by, names);
  const fields: [string, string | undefined][] = [
    [t.askedBy, a.agentId ? t.workerOf : t.theManager], [t.worker, a.agentId], [t.tool, a.tool], [t.what, object || undefined],
    [decidedBy || stopped ? t.decided : t.yours, answer], [t.answeredBy, stopped ? undefined : whoAnswered(a.by, names)], [t.applies, scope], [t.note, stopped ? undefined : a.message], [t.manager, a.managerId],
    [t.asked, fmtTime(a.createdAt)], [t.answered, a.answeredAt && fmtTime(a.answeredAt)],
  ];
  return {
    id: a.id, kind: "approval", who: { face: a.agentId ? "unknown" : "main", name: a.agentId ? t.aWorker : t.manager }, what, answer,
    // A timeout or an away owner is stored as "denied", yet nobody refused it: quiet is checked first.
    ...(stopped ? { stopped } : {}), answerTone: quiet || stopped ? "warning" : a.status === "denied" ? "danger" : "success", scope, effect, managerId: a.managerId, at: a.answeredAt, askedAt: a.createdAt,
    fields: fields.filter((f): f is [string, string] => !!f[1]), partial: !object && a.kind === "tool", ...(decidedBy ? { decidedBy } : {}),
  };
}

/** Answered approvals and policy requests, newest first, at most 100. */
export function answerRows(approvals: readonly Approval[], requests: readonly RequestView[], names: Record<string, string>, policy: PolicyResponse | undefined, now = Date.now()): AnswerRow[] {
  const rows = [
    ...approvals.filter((a) => a.status !== "pending").map((a) => approvalAnswer(a, names)),
    ...requests.filter((r) => r.status !== "pending").map((r) => policyAnswer(r, policy, now)),
  ];
  return rows.sort((a, b) => (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0)).slice(0, 100);
}

/** "Copy details" text of one answer. */
export const answerText = (r: AnswerRow): string => [...r.fields.map(([k, v]) => `${k}: ${v}`), `${SAY().status}: ${r.effect.text}`, ...(r.partial ? [notRecorded()] : [])].join("\n");

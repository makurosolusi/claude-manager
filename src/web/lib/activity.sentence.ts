// One Activity row in words: who, what happened and the quiet facts. Every source reads the same way.
import type { AiPurpose, AiWhy } from "../../claude/claude.oneshot.ts";
import { personName } from "../../host/manager.people.ts";
import { words } from "../../lang/lang.ts";
import type { WorkItem } from "../../work/work.types.ts";
import type { FeedItem, FeedRow } from "./activity.feed.ts";
import type { AnswerRow } from "./answer.detail.ts";
import { botName } from "./bot.persona.ts";
import type { DecisionRecord } from "./decisions.client.ts";
import { managerLabel } from "./decisions.client.ts";
import { fmtProject, fmtUsd } from "./format.ts";
import { actionSentence, whoOf } from "./notice.detail.ts";
import { type ManagerLabel, startCap } from "./plain.names.ts";
import { byLine, describeChange } from "./reminders.client.ts";
import { gapSentence } from "./windows.rows.ts";
import { countsLine, type WorkRowItem } from "./work.client.ts";

const SAY = words(
  {
    session: "Session", sessionIn: (project: string) => `Session in ${project}`, times: (n: number) => `${n} times`, failed: (n: number) => `${n} failed`,
    model: "Background AI call", problem: "A background step failed", otherPurpose: "Other AI work", shortChat: "Short chat, no files or commands",
    cause: (text: string) => `Failed: ${text}`, where: { dashboard: "Dashboard", host: "Background app" },
    known: { keychain: "Could not read the keychain", busy: "The database was busy; the app kept running", peopleChat: "People chat had an error", claudeVersion: "Could not read the Claude Code version" },
    modelSays: { ok: (p: string) => p, running: (p: string) => `${p}, still running`, failed: (p: string, why: string) => `${p} failed: ${why}`, unknown: (p: string) => `${p}, result unknown` },
    purpose: {
      memory_update: "Updating the project's memory", memory_tidy: "Tidying the project's memory", recording_summary: "Summing up a recording",
      contact_reply: "Answering a contact's message", side_question: "Answering your side question", away_summary: "Summing up what happened while you were away",
      voice_summary: "Preparing what to say out loud", connection_check: "Checking that an AI connection works",
      vision_check: "Checked whether the model can read pictures", scheduled_ask: "Carrying out a scheduled request", schedule_read: "Reading your schedule sentence",
      voice_command: "Answering or acting on what you said", press_check: "Checking what a press leads to", order_check: "Checking whether you asked for a step", desktop_job: "Doing a job on this Mac for an agent",
      answer_at_once: "Answering you at once while the manager starts",
    } satisfies Record<AiPurpose, string>,
    why: {
      timeout: "It took too long", limit: "A usage limit was reached", signin: "The sign-in was refused", bad_answer: "The answer could not be read",
      other: "Something went wrong",
    } satisfies Record<AiWhy, string>,
    notice: { ask: "you were asked", deny: "it was blocked", toManager: "it went to its manager", block: "it was sent back to work", error: "it failed" },
    question: { yes: "asked you a question; you answered", no: "wanted to ask you a question; it was refused", quiet: "wanted to ask you a question; nobody answered", stopped: "wanted to ask you a question; it was closed because the chat stopped" },
    plan: { yes: "asked to go ahead with its plan; you allowed it", no: "wanted to go ahead with its plan; it was refused", quiet: "wanted to go ahead with its plan; nobody answered", stopped: "wanted to go ahead with its plan; it was closed because the chat stopped" },
    asked: (what: string, end: string) => `asked to ${what}; ${end}`, refused: "it was refused", nobody: "nobody answered", stopped: "it was closed because the chat stopped",
    byManager: {
      question: { yes: "asked a question; a manager answered", no: "wanted to ask a question; a manager refused it" },
      plan: { yes: "asked to go ahead with its plan; a manager allowed it", no: "wanted to go ahead with its plan; a manager refused it" },
      end: { yes: "a manager allowed it", no: "a manager refused it" },
    },
    change: { yes: (what: string) => `You said yes: ${what}`, no: (what: string) => `You said no: ${what}`, quiet: (what: string) => `Nobody answered: ${what}` },
    permission: (what: string, end: string) => `asked for ${what}; ${end}`, aPermission: "a permission",
    decided: {
      granted: (m: string) => `${m} allowed it`, declined: (m: string) => `${m} refused it`, "did-it-myself": (m: string) => `${m} did it itself`,
      "escalated-to-owner": (m: string) => `${m} passed it to you`,
    } satisfies Record<DecisionRecord["decision"], (m: string) => string>,
    risk: { medium: "Medium risk", high: "High risk" },
  },
  {
    session: "Sesi", sessionIn: (project) => `Sesi di ${project}`, times: (n) => `${n} kali`, failed: (n) => `${n} gagal`,
    model: "Panggilan AI di latar", problem: "Satu langkah di latar gagal", otherPurpose: "Pekerjaan AI lain", shortChat: "Chat singkat, tanpa file atau perintah",
    cause: (text) => `Gagal: ${text}`, where: { dashboard: "Dashboard", host: "Aplikasi latar" },
    known: { keychain: "Keychain tidak bisa dibaca", busy: "Database sedang sibuk; aplikasi tetap jalan", peopleChat: "Chat orang mengalami kesalahan", claudeVersion: "Versi Claude Code tidak bisa dibaca" },
    modelSays: { ok: (p) => p, running: (p) => `${p}, masih berjalan`, failed: (p, why) => `${p} gagal: ${why}`, unknown: (p) => `${p}, hasil tidak diketahui` },
    purpose: {
      memory_update: "Memperbarui ingatan proyek", memory_tidy: "Merapikan ingatan proyek", recording_summary: "Merangkum rekaman",
      contact_reply: "Menjawab pesan dari kontak", side_question: "Menjawab pertanyaan sampingan Anda", away_summary: "Merangkum yang terjadi selagi Anda pergi",
      voice_summary: "Menyiapkan ucapan suara", connection_check: "Memeriksa apakah sambungan AI berfungsi",
      vision_check: "Mengecek apakah model bisa membaca gambar", scheduled_ask: "Mengerjakan permintaan terjadwal", schedule_read: "Membaca kalimat jadwal Anda",
      voice_command: "Menjawab atau menjalankan ucapan Anda", press_check: "Memeriksa akibat sebuah tekanan", order_check: "Memeriksa apakah Anda meminta sebuah langkah", desktop_job: "Mengerjakan tugas di Mac ini untuk sebuah agent",
      answer_at_once: "Menjawab Anda seketika selagi manager mulai bekerja",
    },
    why: {
      timeout: "Terlalu lama", limit: "Batas pemakaian tercapai", signin: "Proses masuk ditolak", bad_answer: "Jawabannya tidak bisa dibaca",
      other: "Ada yang tidak beres",
    },
    notice: { ask: "Anda ditanya", deny: "diblokir", toManager: "diteruskan ke managernya", block: "disuruh lanjut", error: "gagal" },
    question: { yes: "bertanya kepada Anda; Anda menjawab", no: "ingin bertanya kepada Anda; ditolak", quiet: "ingin bertanya kepada Anda; tidak ada yang menjawab", stopped: "ingin bertanya kepada Anda; ditutup karena chat berhenti" },
    plan: { yes: "meminta lanjut dengan rencananya; Anda izinkan", no: "ingin lanjut dengan rencananya; ditolak", quiet: "ingin lanjut dengan rencananya; tidak ada yang menjawab", stopped: "ingin lanjut dengan rencananya; ditutup karena chat berhenti" },
    asked: (what, end) => `meminta izin untuk ${what}; ${end}`, refused: "ditolak", nobody: "tidak ada yang menjawab", stopped: "ditutup karena chat berhenti",
    byManager: {
      question: { yes: "mengajukan pertanyaan; seorang manager menjawab", no: "ingin mengajukan pertanyaan; seorang manager menolak" },
      plan: { yes: "meminta lanjut dengan rencananya; seorang manager mengizinkan", no: "ingin lanjut dengan rencananya; seorang manager menolak" },
      end: { yes: "seorang manager mengizinkan", no: "seorang manager menolak" },
    },
    change: { yes: (what) => `Anda setuju: ${what}`, no: (what) => `Anda menolak: ${what}`, quiet: (what) => `Tidak dijawab: ${what}` },
    permission: (what, end) => `meminta ${what}; ${end}`, aPermission: "izin",
    decided: {
      granted: (m) => `${m} mengizinkan`, declined: (m) => `${m} menolak`, "did-it-myself": (m) => `${m} mengerjakannya sendiri`,
      "escalated-to-owner": (m) => `${m} meneruskannya ke Anda`,
    },
    risk: { medium: "Risiko sedang", high: "Risiko tinggi" },
  },
);

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** A chat with no manager and no agent of its own: it is known by its project. */
export const plainSession = (w: WorkItem): boolean => w.kind === "work" && !w.agentId && !w.managerId && (w.who === "main" || w.who === "claude");
export const sessionName = (project: string): string => (project ? SAY().sessionIn(project) : SAY().session);
export const purposeWords = (purpose: string): string => SAY().purpose[purpose as AiPurpose] ?? SAY().otherPurpose;
export const whyWords = (why: string): string => SAY().why[why as AiWhy] ?? SAY().why.other;

export interface RowText { name?: string; what: string; meta: string[] }

/** Longest failure cause a row carries; the opened row has all of it. */
const CAUSE_MAX = 90;
const short = (s: string): string => (s.length > CAUSE_MAX ? `${s.slice(0, CAUSE_MAX - 1)}…` : s);

/** The row already shows `name`, so a sentence that opens with it starts at its verb. */
const afterName = (what: string, name: string): string => (what.startsWith(`${name} `) ? startCap(what.slice(name.length + 1)) : what);

/** Background failures with a known shape get a plain sentence; the opened row keeps the recorded text. */
const KNOWN_PROBLEMS = [
  ["keychain", /^secrets: .*\b(show-keychain-info|find-generic-password)\b/],
  ["busy", /^unhandled rejection; .+ keeps running: .*database is locked/],
  ["peopleChat", /^people chat: (GET|POST) \//],
  ["claudeVersion", /^claude version unknown, keeping /],
] as const;

function problemWords(text: string): string {
  const t = SAY();
  const known = KNOWN_PROBLEMS.find(([, shape]) => shape.test(text));
  return known ? t.known[known[0]] : t.cause(short(text));
}

function workText(w: WorkItem): RowText {
  const t = SAY();
  // The recorded text is already cleaned of paths and secrets (work.problems.ts); it names the step and why.
  if (w.kind === "problem") return { name: t.where[w.where], what: w.text ? problemWords(w.text) : t.problem, meta: [] };
  if (w.kind === "model") {
    const p = purposeWords(w.purpose);
    return { name: t.model, what: w.state === "failed" ? t.modelSays.failed(p, whyWords(w.why ?? "other")) : t.modelSays[w.state](p), meta: [] };
  }
  const plain = plainSession(w);
  const manager = !w.agentId && !!w.managerId;
  return {
    name: plain ? sessionName(w.project) : personName((w as WorkRowItem).callName ?? "") || botName(manager && w.who === "main" ? "manager" : w.who),
    // "No tools used" says nothing about a chat that only talked.
    what: w.title || (Object.values(w.counts).some(Boolean) ? countsLine(w.counts) : t.shortChat),
    meta: [...(plain || !w.project ? [] : [w.project]), ...(w.failed ? [t.failed(w.failed)] : [])],
  };
}

/** How one answered request reads; `answerTone` tells yes (success), no (danger) and unanswered apart. */
function answerText(a: AnswerRow, manager: ManagerLabel): RowText {
  const t = SAY();
  const end = a.answerTone === "success" ? "yes" : a.answerTone === "danger" ? "no" : "quiet";
  const meta = a.decidedBy ? [a.decidedBy] : [];
  if (a.kind === "policy") return { name: a.who.name, what: t.change[end](a.what), meta };
  const has = (tool: string) => a.fields.some(([, v]) => v === tool);
  const name = a.who.face === "main" && a.managerId ? startCap(manager(a.managerId)) : a.who.name;
  // An answer a manager gave is never told as the owner's.
  const byManager = a.decidedBy && end !== "quiet" ? end : null;
  if (has("AskUserQuestion")) return { name, what: byManager ? t.byManager.question[byManager] : t.question[a.stopped ? "stopped" : end], meta };
  if (has("ExitPlanMode")) return { name, what: byManager ? t.byManager.plan[byManager] : t.plan[a.stopped ? "stopped" : end], meta };
  const outcome = a.stopped ? t.stopped : byManager ? t.byManager.end[byManager] : end === "yes" ? lowerFirst(a.answer) : end === "no" ? t.refused : t.nobody;
  return { name, what: t.asked(lowerFirst(a.what), outcome), meta };
}

function itemText(item: FeedItem, manager: ManagerLabel): RowText {
  const t = SAY();
  switch (item.source) {
    case "work": return workText(item.item);
    case "answers": return answerText(item.answer, manager);
    case "notices": {
      if ("gap" in item) return { what: gapSentence(item.gap), meta: [] };
      const r = item.group.row;
      const end = r.decision === "ask" ? t.notice.ask : r.decision === "deny" ? (r.rule.startsWith("to-manager:") ? t.notice.toManager : t.notice.deny)
        : r.decision === "block" ? t.notice.block : r.decision === "error" ? t.notice.error : "";
      const { name } = whoOf(r);
      const what = afterName(actionSentence(r).replaceAll("`", ""), name);
      return { name, what: end ? `${what}; ${end}` : what, meta: [] };
    }
    case "decisions": {
      const d = item.record;
      const by = managerLabel(d, manager);
      return {
        name: botName(d.worker), what: t.permission(d.summary ?? t.aPermission, t.decided[d.decision](by)),
        meta: [fmtProject(d.project), ...(d.riskCheck.risk === "low" ? [] : [t.risk[d.riskCheck.risk]])],
      };
    }
    case "reminders": {
      const h = item.line;
      return { name: describeChange(h).title, what: h.after?.text ?? h.id, meta: [byLine(h.by, manager)] };
    }
  }
}

/** A row's words: its newest event, with how often it happened and what it cost in all. */
export function rowText(row: FeedRow, manager: ManagerLabel): RowText {
  const text = itemText(row.items[0]!, manager);
  return { ...text, meta: [...(row.times > 1 ? [SAY().times(row.times)] : []), ...text.meta, ...(row.costUsd === null ? [] : [fmtUsd(row.costUsd)])] };
}

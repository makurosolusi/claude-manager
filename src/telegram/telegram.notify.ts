import { CliError } from "../cli.error.ts";
import type { Approval } from "../host/approvals.ts";
import type { HostEvent, ManagerRecord } from "../host/host.types.ts";
import type { NeedsYouNote } from "../browser/browser.attention.ts";
import { maskPaths } from "../server/privacy.state.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { SLEEP_NO_END, SLEEP_NO_END_TEXT, SLEEP_REASON_MAX } from "../policy/policy.sleep.constants.ts";
import { byManager, type SleepEvent } from "../policy/sleep.events.ts";
import type { OwnerQuestion } from "../needs/needs.types.ts";
import type { Kind, OutboxItem } from "../nodes/nodes.types.ts";
import type { CallbackAction } from "./telegram.contracts.ts";
import { createFollowUps, type FollowUpDeps, type FollowUpItem } from "./telegram.followup.gate.ts";
import { isHostAlert } from "./telegram.milestone.ts";
import { questionKey, questionNotice, redactShapes, type QuestionNoticeDeps, type Redact } from "./telegram.questions.ts";
import { senderHeader, senderPrefix } from "./telegram.sender.ts";
import { MD_MARK } from "./telegram.text.ts";
import type { OutItem, TelegramSettings, TgButton, TgKind } from "./telegram.types.ts";

// Outbound notifications: host events become outbox items for the paired owner. Approvals and questions carry inline
// buttons that answer through the existing approval path; failures say what stopped; quiet hours hold everything but
// urgent approvals until they end, then one digest goes out. Closing cards and other status never go out unasked
// (owner rule 2026-12-15): autonomous follow-ups pass the follow-up gate.

/** Button lifetime when the approval has no timeout of its own. */
export const BUTTON_TTL_MS = 24 * 60 * 60_000;
/** Longest preview of a tool's input in an approval message. */
const PREVIEW_MAX = 300;
/** Options of a single-choice question offered as buttons; more need the dashboard. */
const OPTIONS_MAX = 6;
/** Quiet-hours items kept for the digest. */
const HELD_MAX = 20;
/** Node reports relayed per node and rolling hour; past it, one "N more" line per hour. */
export const NODE_REPORTS_PER_HOUR = 20;
/** Longest report body relayed from a node. */
const NODE_BODY_MAX = 500;
const HOUR_MS = 3_600_000;
/** Telegram kind per node report kind; progress is never relayed. */
const NODE_KIND: Partial<Record<Kind, TgKind>> = { approval: "approvals", ask: "questions", blocker: "failed", alert: "failed", done: "done" };
const NODE_URGENT: ReadonlySet<Kind> = new Set(["approval", "ask", "blocker"]);

export interface NotifyDeps {
  push: (item: OutItem) => boolean;
  /** The gate keeps this item for the Central page (telegram.gate.ts), so quiet hours need not. Default: never. */
  keeps?: (item: OutItem) => boolean;
  /** A Central is on the host: node reports that need him are counted apart from news. Default: never. */
  hasCentral?: () => boolean;
  /** Puts a node's handed-over news in Central's list; false = not stored, so it stays the node's. Default: never. */
  file?: (item: OutItem) => boolean;
  /** The Listen button of a long follow-up report (telegram.voice.send.ts `answer`). Default: none. */
  listen?: (text: string) => Pick<OutItem, "buttons">;
  issue: (action: CallbackAction, target: string, ttlMs: number) => string;
  settings: () => TelegramSettings;
  afk: () => boolean;
  /** The dashboard is open on this manager: unless AFK, the owner is there and Telegram stays quiet. */
  watching: (managerId: string) => boolean;
  /** A quoted reply cannot reach this manager (telegram.questions.ts). */
  unroutable?: QuestionNoticeDeps["unroutable"];
  nameOf: (managerId: string) => string;
  inQuiet: (now: number) => boolean;
  /** Owner sleep mode is on: friends' message notices wait for the digest. Default: never. */
  sleeping?: () => boolean;
  now: () => number;
  /** The chat his messages go to, for a question he answers in his own words. Default: the chat that asks. */
  target?: () => string | null;
  /** Masks secrets on question buttons (the outbox masks texts only). Default: the known secret shapes, without the vault values. */
  redact?: Redact;
  /** Persistence and thread checks of autonomous follow-ups (telegram.followup.gate.ts). Default (tests): in memory, always followed. */
  followState?: Pick<FollowUpDeps, "chatRef" | "load" | "save" | "active" | "onSent">;
  /** The questions of a chat that are open now, read again before a held one goes out. */
  openQuestions?: (managerId: string) => Promise<readonly Pick<OwnerQuestion, "id">[]>;
  /** Default: no log. */
  log?: (line: string) => void;
}

export interface TelegramNotifier {
  onEvent(e: HostEvent): void;
  /** Flushes the quiet-hours digest once they end, and sends the periodic summary while AFK. */
  tick(summary: () => string | null): void;
  /**
   * New reports a remote node sent the laptop; ones the node sent or sends to Telegram itself (`tgSentAt`, `tg`) are skipped.
   * Returns `filed`, with the ids of the handed-over rows now in Central's list added as they are stored.
   */
  onNodeReports(node: string, items: readonly OutboxItem[], filed?: string[]): string[];
  /**
   * An autonomous follow-up (a promise notice or a finished result; "done" kind), never held back by an open dashboard tab.
   * Status texts and repeats are dropped; past the manager's rate or in quiet hours it is held (persisted) for `tick`.
   */
  followUp(item: FollowUpItem): void;
  /** An agent's browser needs the owner (a CAPTCHA, a login wall): one message per session and state. */
  onBrowserNeedsYou(note: NeedsYouNote): void;
  /** A friend's message needs the owner (a request, an answer, or no automatic reply): one notice per message, held for the digest in quiet hours and sleep mode. */
  onMessageWaiting(m: MessageNotice): void;
  /** The one summary of the morning (since/since.host.ts writes it). */
  morning: MorningGate;
}

/** Whether the morning summary may go out now, and its send. `wait`: quiet hours or sleep mode. It is a summary like the others, with a switch of its own. */
export interface MorningGate {
  state(): "off" | "wait" | "go";
  /** True once `day` ("2026-12-23") has its message, also when that was before a restart. */
  send(text: string, day: string): boolean;
}
export const morningKey = (day: string): string => `morning:${day}`;

/** A friend's message that needs the owner. `from` is this device's label for the sender, `text` the friend's own words. */
export interface MessageNotice { id: string; from: string; to: string; text: string; kind?: "request" | "answer" | "unanswered" }
const MESSAGE_WHY = { request: " It needs your yes or no.", answer: "", unanswered: " No automatic reply was sent." };
/** Longest preview of a friend's message in its notice. */
const MESSAGE_PREVIEW_MAX = 200;

type AskQuestion = { question?: unknown; multiSelect?: unknown; options?: { label?: unknown }[] };

/** One line about what the tool wants to do: its command, path or URL, else a JSON preview. The outbox redacts it. */
export function inputPreview(input: Record<string, unknown>): string {
  const pick = ["command", "file_path", "path", "url", "pattern"].map((k) => input[k]).find((v) => typeof v === "string") as string | undefined;
  const text = pick ?? JSON.stringify(input);
  return text.length <= PREVIEW_MAX ? text : `${text.slice(0, PREVIEW_MAX - 1)}…`;
}

/** The single, single-choice question of an AskUserQuestion input, or null when it needs the dashboard. */
function singleQuestion(input: Record<string, unknown>): { question: string; labels: string[] } | null {
  const qs = Array.isArray(input.questions) ? (input.questions as AskQuestion[]) : [];
  const q = qs.length === 1 ? qs[0]! : null;
  if (!q || typeof q.question !== "string" || q.multiSelect === true || !Array.isArray(q.options)) return null;
  const labels = q.options.map((o) => o?.label).filter((l): l is string => typeof l === "string" && !!l);
  return labels.length && labels.length <= OPTIONS_MAX ? { question: q.question, labels } : null;
}

const failedExit = (m: ManagerRecord) => !!m.exit && ["crash", "crash-loop", "startup-failed", "crash-unsafe"].includes(m.exit.reason);

/** Creates the notifier; every send decision (kind on, AFK, watching, quiet hours) is made here, the outbox only sends. */
export function createNotifier(d: NotifyDeps): TelegramNotifier {
  const held: string[] = [];
  let heldDropped = 0;
  /** Filed questions held in quiet hours or sleep: they go whole afterwards, as a digest line has no buttons. */
  let heldAsks: OwnerQuestion[] = [];
  /** The last failed read of a chat's open questions. */
  const askFailed = new Map<string, string>();
  let wasQuiet = false;
  /** Something was held while the owner slept: the digest says so. */
  let heldAsleep = false;
  let lastSummary = d.now();
  let inbox = 0;
  /** `need`: with a Central, what needs him has a cap of its own. */
  const nodeSent = new Map<string, { at: number[]; need: number[]; moreAt: number }>();
  const fs = d.followState ?? { chatRef: () => null, load: () => null, save: () => undefined, active: () => true, onSent: () => undefined };
  // Follow-ups pass the "done" kind and quiet hours here, never the dashboard-watching check (managerId null).
  const followUps = createFollowUps({
    ...fs, now: d.now, log: d.log ?? (() => undefined),
    // Quiet hours hold only what would reach him: what the gate keeps goes to it at once.
    sendable: (h) => (!wanted("done", null) ? "drop" : d.inQuiet(d.now()) && !d.keeps?.({ kind: "done", text: h.text, urgent: false, managerId: h.managerId }) ? "wait" : "send"),
    push: (text, dedupe, managerId) => d.push({ kind: "done", text, urgent: false, managerId, ...d.listen?.(text), ...(dedupe ? { dedupe } : {}) }),
  });

  /** He is at this manager's dashboard (and not AFK), so he sees it there. */
  const seen = (managerId: string | null): boolean => !!managerId && !d.afk() && d.watching(managerId);

  /** The kind is on and the owner is not looking at it already. */
  function wanted(kind: TgKind, managerId: string | null): boolean {
    const s = d.settings();
    return s.enabled && s.kinds.includes(kind) && !seen(managerId);
  }

  /**
   * What is not sent because its kind or all of Telegram is off: with a Central it stays on that page (a kind that is off) or
   * waits there (news while Telegram is off); without one it is dropped. `at`: the manager whose open dashboard shows it.
   */
  function shelve(item: OutItem, at: string | null = item.managerId ?? null): void {
    if (seen(at)) return;
    const off = !d.settings().kinds.includes(item.kind);
    if (!off && item.why) return;
    const { buttons: _, ...rest } = item;
    const kept: OutItem = off ? { ...rest, held: "off" } : rest;
    if (d.keeps?.(kept)) d.push(kept);
  }

  /** Keeps the first line of `text` for the digest. */
  function hold(text: string): void {
    if (held.length < HELD_MAX) held.push(text.split("\n")[0]!.replace(MD_MARK, "")); // a follow-up's Markdown mark is no digest text
    else heldDropped++;
  }

  /** Sends `item` when wanted; holds non-urgent items in quiet hours for the digest. */
  function send(kind: TgKind, managerId: string | null, item: Omit<OutItem, "kind">): void {
    const out: OutItem = { kind, ...(managerId ? { managerId } : {}), ...item };
    if (!wanted(kind, managerId)) return shelve(out, managerId);
    if (!item.urgent && d.inQuiet(d.now()) && !d.keeps?.(out)) return hold(item.text);
    d.push(out);
  }

  function onApproval(a: Approval): void {
    const kind = a.kind === "question" ? "questions" : "approvals";
    const name = d.nameOf(a.managerId);
    const ttl = a.expiresAt ? Math.max(1, Date.parse(a.expiresAt) - d.now()) : BUTTON_TTL_MS;
    const btn = (text: string, action: CallbackAction, target = a.id): TgButton => ({ text, callback_data: d.issue(action, target, ttl) });
    const who = a.agentId ? `a worker of ${name}` : name;
    const q = a.kind === "question" ? singleQuestion(a.input) : null;
    const what = a.kind === "plan" ? "wants to start its plan" : `asks to use ${a.tool}`;
    const text = a.kind === "terminal" ? `${who} waits for you in the terminal: ${a.tool}. Answer it there.`
      : a.kind === "question" ? (q ? `${who} asks: ${q.question}` : `${who} asks you a question. Answer it in the dashboard.`)
      : `Approval needed: ${who} ${what}.${a.kind === "plan" ? "" : `\n${inputPreview(a.input)}`}`;
    const item = { text, urgent: true, why: "ask" as const, dedupe: `approval:${a.id}` };
    if (!wanted(kind, a.managerId)) return shelve({ kind, managerId: a.managerId, ...item }); // no button nonces for nothing
    if (a.kind === "terminal") return send(kind, a.managerId, item);
    const buttons = a.kind !== "question" ? [[btn("Allow once", "approval.allow"), btn("Deny", "approval.deny")]]
      : [...(q?.labels ?? []).map((l, i) => [btn(l, "approval.allow", `${a.id}#${i}`)]), [btn("Skip", "approval.deny")]];
    send(kind, a.managerId, { ...item, buttons });
  }

  /** A question filed with `owner_question`; one found in a reply is not sent, he got that reply. */
  function onQuestion(q: OwnerQuestion): void {
    if (q.source !== "tool") return;
    // No button nonces for nothing.
    if (!wanted("questions", q.managerId)) return shelve({ kind: "questions", managerId: q.managerId, text: `${d.nameOf(q.managerId)} asks: ${q.text}`, urgent: true, why: "ask", dedupe: questionKey(q.id) });
    if (d.inQuiet(d.now()) || d.sleeping?.()) return void heldAsks.push(q);
    send("questions", q.managerId, { ...questionNotice(q, { nameOf: d.nameOf, issue: d.issue, redact: d.redact ?? redactShapes, target: d.target, unroutable: d.unroutable }), why: "ask" });
  }

  /** Sends the held questions that are still open; those of a chat that cannot be read stay held, logged once until it can. */
  async function releaseAsks(asks: OwnerQuestion[]): Promise<void> {
    for (const [managerId, qs] of Map.groupBy(asks, (q) => q.managerId)) {
      try {
        const open = d.openQuestions ? new Set((await d.openQuestions(managerId)).map((q) => q.id)) : null;
        askFailed.delete(managerId);
        qs.filter((q) => !open || open.has(q.id)).forEach(onQuestion);
      } catch (err) {
        if (err instanceof CliError && err.reason === "not_found") continue; // the chat is gone, and its questions with it
        const why = err instanceof Error ? err.message : String(err);
        if (askFailed.get(managerId) !== why) d.log?.(`telegram: the held questions of ${managerId} were not checked, trying again: ${why}`);
        askFailed.set(managerId, why);
        heldAsks.push(...qs);
      }
    }
  }

  /** Sleep mode changed: told once per event id. A manager's change is urgent (quiet hours do not hold it), the owner's own is a summary line. */
  function onSleep(s: SleepEvent): void {
    // The timer ended it: nobody changed it, so no "You".
    if (s.action === "expire") return send("summary", null, { text: `Sleep mode ended${s.until ? ` at ${clockOf(s.until)}` : ""}.`, urgent: false, held: "own", dedupe: `sleep:${s.id}` });
    const manager = byManager(s);
    const who = manager ? `Manager ${d.nameOf(s.by.slice("manager:".length))}` : "You";
    const verb = s.action === "on" ? "turned sleep mode on" : s.action === "extend" ? "extended sleep mode" : "turned sleep mode off";
    const end = s.action !== "off" && s.until ? ` until ${s.until === SLEEP_NO_END ? SLEEP_NO_END_TEXT : clockOf(s.until)}` : "";
    const why = s.reason ? `\nReason: ${maskPaths(s.reason.slice(0, SLEEP_REASON_MAX))}` : "";
    send("summary", null, { text: `${who} ${verb}${end}.${why}`, urgent: manager, ...(manager ? { why: "emergency" as const } : { held: "own" as const }), dedupe: `sleep:${s.id}` });
  }

  const morningState = (): ReturnType<MorningGate["state"]> => {
    const s = d.settings();
    if (!s.enabled || !s.morning) return "off";
    return d.inQuiet(d.now()) || d.sleeping?.() ? "wait" : "go";
  };

  return {
    morning: { state: morningState, send: (text, day) => morningState() === "go" && d.push({ kind: "summary", text, urgent: false, why: "order", dedupe: morningKey(day) }) },
    onEvent(e) {
      if (e.type === "approval") return onApproval(e.approval as Approval);
      if (e.type === "inbox") {
        // Policy changes are dashboard-only (M11): the owner is told, with no buttons.
        if (e.count > inbox) send("approvals", null, { text: `${e.count} policy request(s) wait for you in the dashboard. Policy changes are answered there only.`, urgent: false, why: "ask" });
        inbox = e.count;
        return;
      }
      if (e.type === "question") return onQuestion(e.question);
      if (e.type === "sleep") return onSleep(e.event);
      // A manager the watchdog found still suspended with open tasks (suspend.watch.ts): once per suspend.
      const still = e.type === "status" && e.status === "suspended" ? e.manager.exit?.stillOpen : undefined;
      if (still !== undefined && e.type === "status") {
        const exit = e.manager.exit!;
        return send("failed", e.managerId, { text: `Still suspended: ${d.nameOf(e.managerId)} has ${still} open task(s) (${exit.reason}).`, urgent: false, dedupe: `still:${e.managerId}:${exit.at}` });
      }
      // A suspend mid-work that was not the owner's (crash.resume.ts `onCut`) is a failure too.
      const cut = e.type === "status" && e.status === "suspended" && e.manager.exit?.problem === "interrupted";
      if (e.type === "status" && ((e.status === "exited" && failedExit(e.manager)) || cut)) {
        const exit = e.manager.exit!;
        // A plain crash restarts by itself only when crash.resume.ts scheduled it (`resumeAt`).
        const stays = ["crash-loop", "startup-failed", "crash-unsafe"].includes(exit.reason) || (exit.reason === "crash" && !e.manager.resumeAt);
        send("failed", e.managerId, { text: `Failed: ${d.nameOf(e.managerId)} stopped (${exit.reason}${exit.detail ? `: ${exit.detail}` : ""}).`, urgent: false, ...(stays ? { why: "emergency" as const } : {}), dedupe: `failed:${e.managerId}:${exit.at}` });
      }
    },
    onNodeReports(node, items, filed = []) {
      const now = d.now();
      const rate = nodeSent.get(node) ?? { at: [], need: [], moreAt: 0 };
      nodeSent.set(node, rate);
      rate.at = rate.at.filter((t) => now - t < HOUR_MS);
      rate.need = rate.need.filter((t) => now - t < HOUR_MS);
      let more = 0;
      let needed = false; // something left out needs him: the "more" line is no news then
      for (const it of items) {
        // News a node handed over is ordinary news here, filed in Central's list; what is not filed the node sends itself later.
        const handed = it.tg === "central";
        const kind = handed ? "done" : NODE_KIND[it.kind];
        if (!kind || it.tgSentAt !== undefined || it.tg === "node") continue;
        // Handed-over news is not cut here; Central's news list keeps its first NEWS_TEXT_MAX characters.
        const body = !handed && it.body.length > NODE_BODY_MAX ? `${it.body.slice(0, NODE_BODY_MAX - 1)}…` : it.body;
        // What a node's agents wrote: labelled unverified and sent without buttons (it is answered on that node).
        // The relay names the node it came from (line 2): its registry is not this host's, so only the id the report carries is shown.
        const h = senderHeader({ machine: node, project: it.project, managerId: it.managerId, remote: true }, d.log);
        // The node already judged handed-over news to be news.
        const why = handed ? {} : it.kind === "approval" || it.kind === "ask" ? { why: "ask" as const } : isHostAlert(it) ? { why: "emergency" as const } : {};
        const item = { text: `[${h.prefix}, unverified]${h.identity ? ` ${h.identity}` : ""}\n${handed ? "" : `${it.kind}: `}${it.title}${body ? `\n${body}` : ""}`, urgent: NODE_URGENT.has(it.kind), ...why, project: h.prefix, dedupe: `node:${node}:${it.id}` };
        if (handed) {
          const off = !d.settings().kinds.includes(kind);
          if (d.file?.({ kind, ...item, ...(off ? { held: "off" as const } : {}) })) filed.push(it.id);
          continue;
        }
        // What is off or only stored for Central is not capped.
        if (wanted(kind, null) && !d.keeps?.({ kind, ...item })) {
          const window = "why" in why && d.hasCentral?.() ? rate.need : rate.at;
          if (window.length >= NODE_REPORTS_PER_HOUR) { more++; needed ||= "why" in why; continue; }
          window.push(now);
        }
        send(kind, null, item);
      }
      if (more && now - rate.moreAt >= HOUR_MS) {
        rate.moreAt = now;
        const from = senderPrefix({ machine: node, project: items.find((i) => i.project)?.project }, d.log);
        send("summary", null, { text: `[${from}] ${more} more report(s) this hour are not sent here; read them in the dashboard.`, urgent: false, ...(needed ? { why: "ask" as const } : {}), project: from });
      }
      return filed;
    },
    followUp(item) {
      if (!wanted("done", null)) shelve({ kind: "done", managerId: item.managerId, text: item.text, urgent: false, ...(item.dedupe ? { dedupe: item.dedupe } : {}) }, null);
      followUps.offer(item);
    },
    onBrowserNeedsYou(n) {
      // As a permission question: urgent (quiet hours do not hold it), and quiet while the owner watches that manager
      // unless AFK. The reason is the agent's words; the outbox redacts it.
      send("questions", n.managerId, { text: `${n.agent}'s browser needs you: ${n.reason}\nOpen the Browser page in the dashboard to take over.`, urgent: true, why: "ask", dedupe: `browser:${n.session}:${n.at}` });
    },
    onMessageWaiting(m) {
      // A friend's words: labelled unverified, one line, no buttons (it is answered in the Inbox); the outbox redacts it.
      const words = m.text.replace(/\s+/g, " ").trim();
      const chars = Array.from(words); // code points: an emoji is never cut in half
      const preview = chars.length <= MESSAGE_PREVIEW_MAX ? words : `${chars.slice(0, MESSAGE_PREVIEW_MAX - 1).join("")}…`;
      const text = `[from outside, unverified] ${m.from} → ${m.to}: ${preview}${m.kind ? MESSAGE_WHY[m.kind] : ""} Open Inbox to answer.`;
      // An answer is news; anything else needs him.
      const item = { text, urgent: false, ...(m.kind === "answer" ? {} : { why: "ask" as const }), dedupe: `peers:${m.id}${m.kind === "request" ? ":request" : ""}` }; // an answer may turn out to be a request
      if (d.sleeping?.() && wanted("questions", null) && !d.keeps?.({ kind: "questions", ...item })) {
        heldAsleep = true;
        return hold(text);
      }
      send("questions", null, item);
    },
    tick(summary) {
      const now = d.now();
      followUps.flush();
      const asleep = d.sleeping?.() ?? false;
      const quiet = d.inQuiet(now) || asleep;
      if (wasQuiet && !quiet && (held.length || heldDropped)) {
        const more = heldDropped ? `\n• and ${heldDropped} more` : "";
        const head = heldAsleep ? "While you slept:" : "While quiet hours were on:";
        // Every held item passed its own kind's check, so the owner wants it: with the summary kind off the digest goes as a question
        // notice instead of being dropped. Held items live in memory only: a host restart in quiet hours or sleep loses them (the
        // Inbox and the dashboard still list what waits).
        send(wanted("summary", null) ? "summary" : "questions", null, { text: `${head}\n${held.map((h) => `• ${h}`).join("\n")}${more}`, urgent: true, why: "order" });
        held.length = 0;
        heldDropped = 0;
      }
      if (!quiet) {
        const asks = heldAsks; // in memory only, like the digest
        heldAsks = [];
        void releaseAsks(asks);
        heldAsleep = false;
      }
      wasQuiet = quiet;
      const every = d.settings().summaryEveryMin;
      // Periodic summaries go out only while AFK is on: off by default, the dashboard shows the same.
      if (!every || now - lastSummary < every * 60_000) return;
      lastSummary = now;
      const text = d.afk() ? summary() : null;
      if (text) send("summary", null, { text, urgent: false, why: "order" });
    },
  };
}

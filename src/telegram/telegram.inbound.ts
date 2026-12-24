import { CliError } from "../cli.error.ts";
import type { TelegramApps } from "./telegram.apps.ts";
import type { HostArgs, HostResult, HostVerb, ManagerRecord } from "../host/host.types.ts";
import { chatSafe } from "../nodes/nodes.text.ts";
import { detectOrder, detectRevoke } from "../policy/policy.orders.detect.ts";
import type { OrderCap } from "../policy/policy.orders.ts";
import type { CallbackGrant, PairCandidate, TelegramCallbacks, TelegramPairing } from "./telegram.contracts.ts";
import { FORWARDED_LABEL, TELEGRAM_LABEL } from "./telegram.label.ts";
import { configuredLanguage, pickLang, t } from "./telegram.lang.ts";
import { voiceOnWords, type Listened } from "./telegram.listen.ts";
import type { ProfileScreens } from "./telegram.profile.ts";
import { isYesToAll } from "../tasks/questions.detect.ts";
import { allNotice, answerPressed, redactShapes, type Redact } from "./telegram.questions.ts";
import { clipText } from "./telegram.text.ts";
import { contextBlock, type SentNote } from "./telegram.context.ts";
import type { TelegramHistory } from "./telegram.history.ts";
import { ROUTER_SENDER, type OutItem, type TgApi, type TgCallbackQuery, type TgMessage, type TgUpdate } from "./telegram.types.ts";
import type { VoiceSend } from "./telegram.voice.send.ts";
export { AFK_NOTE, AFK_PHOTO_HINT, FORWARDED_LABEL, TELEGRAM_LABEL } from "./telegram.label.ts";

// Inbound from Telegram. Only the paired owner in their private chat is answered; anyone else gets no API call at all
// (a pairing code is only matched). Owner text reaches the manager chat under the Telegram label (telegram.label.ts),
// which never unlocks anything by itself. A push or release order waits for its inline Confirm (M10), "don't push"
// revokes at once, and policy loosening is dashboard-only (M11).

/** Owner messages and button presses accepted per minute; the rest are ignored with one notice (M11). */
export const INBOUND_PER_MIN = 20;
/** A held push order can be confirmed this long. */
export const ORDER_TTL_MS = 10 * 60_000;
/** Lines of `/tasks`. */
const TASKS_SHOWN = 10;
/** Characters of a voice transcript echoed back as "Heard: …". */
const HEARD_SHOWN = 300;
const MINUTE_MS = 60_000;
/** Bot API limit of the short text shown on a button press. */
const TOAST_MAX = 200;
/** Longest a voice note may take to be heard, all speech providers together. */
export const LISTEN_TOTAL_MS = 90_000;

/** The listen result, or one plain sentence why not when it takes longer than `ms`. */
async function withinTime(p: Promise<Listened>, ms: number): Promise<Listened> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Listened>((resolve) => { timer = setTimeout(() => resolve({ why: "The voice note took too long to read; try again or type it." }), ms); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
}

/**
 * What a confirmed Telegram order records: `recordHostOrder` writes every cap it detects in a text, so it gets this canonical
 * text, which detects as exactly [push], never the owner's own words.
 */
export const PUSH_ORDER_TEXT = "push";
/** Canonical revoke texts per cap, so a revoke never carries an order along (`recordHostOrder` would write one). */
const REVOKE_TEXT: Record<OrderCap, string> = { push: "jangan push", control: "jangan sleep" };
/** The canonical text that revokes exactly `caps`. */
export const revokeText = (caps: readonly OrderCap[]): string => caps.map((c) => REVOKE_TEXT[c]).join(". ");

export const HELP_TEXT = [
  "Messages you send here go to the manager chat. Commands:",
  "/status  short summary", "/tasks  open tasks", "/stop  interrupt the manager (asks first)",
  "/pause  pause its workers", "/continue  resume its workers", "/afk on|off  send everything here while away",
  "/more  the rest of a long reply", "/memory  your notes for every project (forget, edit, confirm)",
  "/apps  idle apps on this computer, to close",
].join("\n");

export interface InboundDeps {
  pairing: TelegramPairing;
  callbacks: TelegramCallbacks;
  /** Direct Bot API calls (button answers); null without a usable token. */
  api: () => TgApi | null;
  /** Queues a message to the owner. */
  push: (item: OutItem) => void;
  /** The manager that receives owner messages; null when there is none. */
  target: () => string | null;
  /** What was sent to the chat (telegram.history.ts), for the context block and quoted replies; absent = no block. */
  history?: Pick<TelegramHistory, "recent" | "quoted">;
  managers: () => ManagerRecord[];
  nameOf: (managerId: string) => string;
  /** The live Claude session of a manager (orders are keyed by it). */
  sessionOf: (managerId: string) => string;
  /** Delivers `text` as an app turn (`reg.send(…, "app")`). */
  deliver: (managerId: string, text: string, uuid: string) => Promise<void>;
  /** A host verb through its normal handler (validation, audit). */
  call: <V extends HostVerb>(verb: V, args: HostArgs<V>) => Promise<HostResult<V>>;
  /** `recordHostOrder`: writes an order or a revoke for the session, audited with `by`. */
  recordOrder: (sessionId: string, text: string, by: string) => void;
  /** Follows the turn of `uuid`; `text` is the owner's message (kept, redacted, for the follow-up thread). */
  track: (managerId: string, uuid: string, text: string, spoken: boolean) => void;
  /** Voice notes (telegram.voice.send.ts): what a quick answer carries, and the Listen press. */
  voice?: Pick<VoiceSend, "answer" | "press">;
  /** The status line (STATUS_HEAD) listing running workers and open promises; null when there are none. */
  statusNote?: (managerId: string) => Promise<string | null>;
  /** Sends the next part of the last long reply (the relay's `more`); false when nothing is waiting. */
  more?: () => boolean;
  /** The host's own answer to a plain status question (telegram.fastlane.ts); null for anything else. */
  fastLane?: (text: string) => Promise<string | null>;
  /** The owner's own (never forwarded) words to `managerId`, for voice replies; the line to tell him when they switch it, else null. */
  voiceWords?: (managerId: string, text: string) => string | null;
  /** A voice note as text (telegram.listen.ts); absent = voice notes are refused like other media. */
  listen?: (m: TgMessage) => Promise<Listened>;
  /** His own voice note to `managerId` turns voice replies on for Telegram; the line to tell him when that switched it, else null. */
  /** Longest a voice note may take to be heard, all providers together (default LISTEN_TOTAL_MS). */
  listenTimeoutMs?: number;
  voiceNote?: (managerId: string, words: string) => Promise<string | null>;
  /** His own voice note's transcript to `managerId`, recorded so the manager hears it was spoken (voice.spoken.ts). */
  spoken?: (managerId: string, text: string) => void;
  setAfk: (on: boolean) => void;
  /** Someone sent the pairing code: the dashboard asks the owner to confirm (H3). */
  onCandidate: (c: PairCandidate) => void;
  /** A screenshot's Send or Discard button (TelegramPhotos.answer); absent until the host wires screenshots. */
  photoAnswer?: (g: CallbackGrant, by: string) => Promise<string>;
  /** The owner's global notes (`/memory`, Approve / Reject of a proposal); absent until the host wires them. */
  profile?: Pick<ProfileScreens, "command" | "answer">;
  /** `/apps` and its buttons (telegram.apps.ts); absent until the host wires them. */
  apps?: TelegramApps;
  /** The AFK line added under the label (AFK_NOTE, plus AFK_PHOTO_HINT when screenshots are on); null when not AFK. */
  afkNote?: () => string | null;
  /** Keeps an owner message in the conversation history (masked there). */
  record?: (m: TgMessage) => void;
  /** Masks secrets in an answered question's message, which is changed directly, not through the outbox. Default: the known secret shapes. */
  redact?: Redact;
  now: () => number;
  log: (line: string) => void;
}

export interface TelegramInbound {
  onUpdate(u: TgUpdate): Promise<void>;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const reply = (text: string): OutItem => ({ kind: "other", text, urgent: true });
/** Where one message of his goes, and what it replies to. */
interface Route { target: string | null; usual: string | null; moved: boolean; quoted: SentNote | null; messageId: number }

/** Creates the inbound router. */
export function createInbound(d: InboundDeps): TelegramInbound {
  const orders = new Map<string, { route: Route; managerId: string; text: string; at: number; spoken: boolean }>();
  /** Everything the router itself sends is marked, so the context block leaves it out. */
  const push = (item: OutItem) => d.push({ ...item, managerId: ROUTER_SENDER });
  let window: number[] = [];
  let limitedAt = 0;
  /** His last typed words: the language of a note when no owner language is set. */
  let lastText = "";
  const say = (text: string) => push(reply(text));
  const lang = () => pickLang(configuredLanguage(d.log), lastText);
  const button = (text: string, action: CallbackGrant["action"], target: string, ttl: number) => ({ text, callback_data: d.callbacks.issue(action, target, ttl) });

  /** True when one more inbound fits the per-minute limit; past it, one notice per minute. */
  function allow(now: number): boolean {
    window = window.filter((t) => now - t < MINUTE_MS);
    if (window.length < INBOUND_PER_MIN) return window.push(now), true;
    if (now - limitedAt >= MINUTE_MS) {
      limitedAt = now;
      say(`Too many messages: more than ${INBOUND_PER_MIN} a minute are ignored. Try again in a minute.`);
    }
    return false;
  }

  /** Files the owner's own message in the task inbox; a failure is logged, the message is already delivered. A forwarded message is someone else's words and `?` marks a question: neither is captured. */
  async function capture(managerId: string, uuid: string, text: string): Promise<void> {
    await d.call("tasks.capture", { managerId, uuid, text, channel: "telegram" }).catch((err: unknown) => d.log(`telegram: capturing the owner message ${uuid} for ${managerId} failed: ${msg(err)}`));
  }

  /**
   * The manager for message `m`: the one whose message he replies to when it still has a chat here (never for a forwarded
   * one), else the usual target.
   */
  function route(m: TgMessage, forwarded: boolean): Route {
    const usual = d.target();
    let quoted: SentNote | null = null;
    try {
      const replyTo = m.reply_to_message?.message_id;
      if (replyTo !== undefined) quoted = d.history?.quoted(replyTo) ?? null;
    } catch (err) {
      d.log(`telegram: the message ${m.message_id} replies to was not read: ${msg(err)}`);
    }
    // A job run is no chat to answer in, the same rule as the usual target's.
    const sender = !forwarded && d.managers().some((r) => r.id === quoted?.managerId && !r.unattended) ? quoted!.managerId : null;
    return { target: sender ?? usual, usual, moved: sender !== null && sender !== usual, quoted, messageId: m.message_id };
  }

  /** The context block for `managerId` (telegram.context.ts); a history that fails only costs the block. */
  function context(managerId: string, r: Route): string | null {
    if (!d.history) return null;
    try {
      return contextBlock(r.quoted, d.history.recent(r.messageId, managerId), d.nameOf);
    } catch (err) {
      d.log(`telegram: what was sent before message ${r.messageId} was left out for ${managerId}: ${msg(err)}`);
      return null;
    }
  }

  async function deliver(managerId: string, text: string, forwarded: boolean, spoken: boolean, from: Route): Promise<void> {
    const uuid = crypto.randomUUID();
    try {
      const note = d.afkNote?.();
      const status = await (d.statusNote?.(managerId) ?? Promise.resolve(null)).catch((err: unknown) => (d.log(`telegram: status line for ${managerId} left out: ${msg(err)}`), null));
      // Forwarded words are someone else's: they must name no file to attach, also when the relay asks again. His own stay as written.
      const body = forwarded ? chatSafe(text) : text;
      await d.deliver(managerId, [forwarded ? FORWARDED_LABEL : TELEGRAM_LABEL, note, status, context(managerId, from), body].filter(Boolean).join("\n"), uuid);
      d.track(managerId, uuid, body, spoken);
      if (!forwarded && !text.trimStart().startsWith("?")) await capture(managerId, uuid, text);
    } catch (err) {
      d.log(`telegram: delivering an owner message to ${managerId} failed: ${msg(err)}`);
      say(`Could not deliver to ${d.nameOf(managerId)}: ${msg(err)}`);
    }
  }

  /** "Ya semua" with two or more open questions: shows them with a Confirm instead of sending the text; false = it goes on as a message. */
  async function offerAll(managerId: string): Promise<boolean> {
    const open = await d.call("questions.list", { managerId }).then((r) => r.items, (err: unknown) => (d.log(`telegram: open questions of ${managerId} not read: ${msg(err)}`), []));
    if (open.length < 2) return false;
    push(allNotice(managerId, open, { nameOf: d.nameOf, issue: d.callbacks.issue }, ORDER_TTL_MS));
    return true;
  }

  async function onText(text: string, forwarded: boolean, by: string, from: Route, spoken = false): Promise<void> {
    const { target } = from;
    if (!target) return say("No manager chat is open on this machine. Start one in the dashboard.");
    if (!forwarded && isYesToAll(text) && (await offerAll(target))) return;
    // Only his own words switch voice replies; a forwarded message is someone else's.
    const voiceLine = forwarded ? null : d.voiceWords?.(target, text);
    if (voiceLine) say(voiceLine);
    // A plain status question is answered here at once and never reaches the manager, so it is never tracked (no watchdog ping).
    const quick = forwarded ? null : await d.fastLane?.(text);
    if (quick) return push({ ...reply(quick), ...d.voice?.answer(quick, spoken) });
    if (from.moved) say(t(pickLang(configuredLanguage(d.log), text)).rerouted(d.nameOf(target)));
    if (!forwarded) {
      // A revoke wins over anything else in the message (M10): "jangan push dulu, tapi ubah policy" revokes push at once.
      const revoke = detectRevoke(text);
      // A revoke only takes permission away: a quoted reply takes it from the usual target as well.
      if (revoke.length) for (const id of new Set([target, from.usual ?? target])) d.recordOrder(d.sessionOf(id), revokeText(revoke), by);
      else if (detectOrder(text).includes("push")) {
        const id = crypto.randomUUID();
        orders.set(id, { route: from, managerId: target, text, at: d.now(), spoken });
        push({ kind: "other", urgent: true, text: `This reads as a push or release order for ${d.nameOf(target)}. Confirm to send it with push allowed. Only push is confirmed here; control orders are dashboard-only.`,
          buttons: [[button("Confirm push", "order.confirm", id, ORDER_TTL_MS), button("Cancel", "order.cancel", id, ORDER_TTL_MS)]] });
        return;
      }
    }
    await deliver(target, text, forwarded, spoken, from);
  }

  /** A voice note: echoed as "Heard: …", then handled as typed text. Never a command; forwarded audio never flips voice replies. */
  async function onVoice(m: TgMessage, listen: NonNullable<InboundDeps["listen"]>, forwarded: boolean, by: string): Promise<void> {
    const r = await withinTime(listen(m), d.listenTimeoutMs ?? LISTEN_TOTAL_MS);
    if ("why" in r) return d.record?.(m), say(r.why);
    d.record?.({ ...m, text: r.text });
    if (r.notice) say(r.notice);
    say(`Heard: ${r.text.length > HEARD_SHOWN ? `${r.text.slice(0, HEARD_SHOWN)}…` : r.text}`);
    const from = route(m, forwarded);
    const target = forwarded ? null : from.target;
    const line = target && (await d.voiceNote?.(target, voiceOnWords(r.text)).catch((err: unknown) => (d.log(`telegram: voice replies not switched on: ${msg(err)}`), null)));
    if (line) say(line);
    if (target) d.spoken?.(target, r.text);
    return onText(r.text, forwarded, by, from, !forwarded); // only his own voice note gets a spoken answer
  }

  async function command(cmd: string, arg: string, by: string): Promise<void> {
    const target = d.target();
    switch (cmd) {
      case "status": {
        const ms = d.managers().filter((m) => m.mode === "chat" && !m.unattended);
        const digest = await d.call("tasks.digest", {});
        const c = digest.counts as Record<string, number>;
        const tasks = Object.entries(c).filter(([, n]) => n > 0).map(([s, n]) => `${s} ${n}`).join(", ") || "none";
        const working = ms.filter((m) => m.status === "working").length;
        return say([`Managers: ${ms.length} (${working} working)`, `Messages go to: ${target ? d.nameOf(target) : "none"}`, `Tasks: ${tasks}`].join("\n"));
      }
      case "tasks": {
        const { open } = await d.call("tasks.digest", {});
        if (!open.length) return say("No open tasks.");
        const lines = open.slice(0, TASKS_SHOWN).map((t) => `T-${t.id} [${t.status}] ${t.title}`);
        return say([...lines, ...(open.length > TASKS_SHOWN ? [`and ${open.length - TASKS_SHOWN} more in the dashboard`] : [])].join("\n"));
      }
      case "stop":
        if (!target) return say("No manager chat to stop.");
        return push({ kind: "other", urgent: true, text: `Interrupt ${d.nameOf(target)}'s current turn?`,
          buttons: [[button("Stop it", "stop.confirm", target, ORDER_TTL_MS), button("Keep going", "stop.cancel", target, ORDER_TTL_MS)]] });
      case "pause":
      case "continue": {
        if (!target) return say("No manager chat.");
        const { results } = await d.call("workers.control", { managerId: target, all: true, action: cmd === "pause" ? "pause" : "resume", by });
        const done = results.filter((r) => r.outcome !== "refused" && r.outcome !== "error").length;
        return say(results.length ? `${cmd === "pause" ? "Paused" : "Resumed"} ${done} of ${results.length} worker(s).` : "No running workers.");
      }
      case "more":
        return d.more?.() ? undefined : say("Nothing more to show.");
      case "afk":
        if (!["on", "off"].includes(arg.toLowerCase())) return say("Use /afk on or /afk off.");
        d.setAfk(arg.toLowerCase() === "on");
        return say(arg.toLowerCase() === "on" ? "AFK on: updates come here even while the dashboard is open." : "AFK off.");
      case "apps":
        return d.apps ? push(await d.apps.list(lang())) : say("Closing apps is not available on this host.");
      case "memory":
        return say(d.profile ? await d.profile.command(arg) : "Owner notes are not available on this host.");
      default:
        return say(HELP_TEXT);
    }
  }

  async function onMessage(m: TgMessage): Promise<void> {
    if (m.chat.type !== "private") return;
    if (!d.pairing.isOwner(m.from, m.chat)) {
      const c = d.pairing.claim(m); // a stranger: matched against the pairing code only, never answered
      if (c) d.onCandidate(c);
      return;
    }
    const text = (m.text ?? m.caption ?? "").trim();
    if (text && !text.startsWith("/")) lastText = text;
    const heard = !text && m.voice !== undefined && d.listen ? d.listen : null;
    // Every owner message, commands and refused photos included, goes into the conversation history; a voice note once heard.
    if (!heard) d.record?.(m);
    // Stale updates never get here: the poller drops them and the host tells the owner (M5).
    if (!allow(d.now())) return void (heard && d.record?.(m));
    const by = `telegram:${m.from!.id}`;
    const forwarded = m.forward_origin !== undefined;
    // Transcribing takes up to a minute per provider: off the update loop, so approvals and buttons keep flowing.
    if (heard) return void onVoice(m, heard, forwarded, by).catch((err: unknown) => d.log(`telegram: voice note ${m.message_id} failed: ${msg(err)}`));
    if (!text) return say("Only text messages are read here.");
    const cmd = !forwarded && /^\/([a-z_]{1,32})(?:@\w+)?(?:\s+(.*))?$/s.exec(text);
    if (cmd) return command(cmd[1]!, (cmd[2] ?? "").trim(), by); // the arg keeps its case: `/memory edit` carries the owner's text
    return onText(text, forwarded, by, route(m, forwarded));
  }

  /** The grant's effect; returns the short answer shown on the button press. */
  async function act(g: CallbackGrant, by: string): Promise<string> {
    switch (g.action) {
      case "approval.allow":
      case "approval.deny": {
        const [approvalId, option] = g.target.split("#") as [string, string | undefined];
        const a = await d.call("approvals", {});
        const pending = a.items.find((x) => x.id === approvalId);
        const q = option !== undefined && pending ? (pending.input.questions as { question: string; options: { label: string }[] }[] | undefined)?.[0] : undefined;
        const answers = q ? { [q.question]: q.options[Number(option)]?.label ?? "" } : undefined;
        const done = await d.call("approval.answer", { approvalId, decision: g.action === "approval.allow" ? "allow" : "deny", by, ...(answers ? { answers } : {}) });
        if (done?.voided) return t(pickLang(configuredLanguage(d.log), lastText)).voided(done.by === "timeout");
        return g.action === "approval.allow" ? (answers ? `Answered: ${Object.values(answers)[0]}` : "Allowed once.") : "Denied.";
      }
      case "policy.approve":
      case "policy.deny":
        return "Policy changes are answered in the dashboard only.";
      case "order.confirm":
      case "order.cancel": {
        const o = orders.get(g.target);
        orders.delete(g.target);
        if (!o || d.now() - o.at > ORDER_TTL_MS) return "This order expired. Send it again.";
        if (g.action === "order.cancel") return "Cancelled; nothing was sent.";
        d.recordOrder(d.sessionOf(o.managerId), PUSH_ORDER_TEXT, by); // never the owner's text: it may also parse as control (M11)
        await deliver(o.managerId, o.text, false, o.spoken, o.route);
        return "Confirmed: sent with push allowed.";
      }
      case "stop.confirm":
        await d.call("interrupt", { managerId: g.target });
        return `Interrupted ${d.nameOf(g.target)}.`;
      case "stop.cancel":
        return "Kept going.";
      case "profile.approve":
      case "profile.reject":
        return d.profile ? d.profile.answer(g) : "Owner notes are not available on this host.";
      case "photo.send":
      case "photo.discard":
        return d.photoAnswer ? d.photoAnswer(g, by) : "Screenshots are not available on this host.";
      case "question.answer":
      case "question.all":
        return answerPressed(g, by, d.call);
      case "voice.listen": // handled by `voice.press` before the button is spent
        return "Voice notes are not available on this host.";
      case "apps.close": // `onCallback` hands these to `apps.press`; here only when the host has no apps
      case "apps.quit":
      case "apps.keep":
        return "Closing apps is not available on this host.";
    }
  }

  /** Turns a question's message into its outcome, without buttons; a new message only when that fails. */
  async function settleQuestion(q: TgCallbackQuery, text: string, g: CallbackGrant): Promise<void> {
    const api = d.api();
    if (!api) return say(text);
    const safe = (d.redact ?? redactShapes)(text);
    await api.call("answerCallbackQuery", { callback_query_id: q.id, text: clipText(safe, TOAST_MAX) }).catch((err: unknown) => d.log(`telegram: answering button press failed: ${msg(err)}`));
    try {
      await api.call("editMessageText", { chat_id: g.chatId, message_id: g.messageId, text: [q.message?.text, safe].filter(Boolean).join("\n\n"), reply_markup: { inline_keyboard: [] } });
    } catch (err) {
      d.log(`telegram: changing the message of a question failed: ${msg(err)}`);
      say(text);
    }
  }

  async function answerButton(q: TgCallbackQuery, text: string, g: CallbackGrant | null): Promise<void> {
    const api = d.api();
    if (!api) return;
    try {
      await api.call("answerCallbackQuery", { callback_query_id: q.id, text });
      if (g) await api.call("editMessageReplyMarkup", { chat_id: g.chatId, message_id: g.messageId, reply_markup: { inline_keyboard: [] } });
    } catch (err) {
      d.log(`telegram: answering button press failed: ${msg(err)}`);
    }
  }

  let limitedAuditAt = -Infinity;
  async function onCallback(q: TgCallbackQuery): Promise<void> {
    const owner = d.pairing.owner();
    const by = `telegram:${q.from.id}`;
    if (!owner || q.from.id !== owner.userId) {
      d.apps?.unredeemed(q, by); // a stranger's press: audit only, no API call
      return;
    }
    if (!allow(d.now())) {
      if (d.now() - limitedAuditAt >= MINUTE_MS && d.apps?.unredeemed(q, by)) limitedAuditAt = d.now();
      return;
    }
    if (d.voice?.press(q, owner.userId)) return;
    const g = d.callbacks.redeem(q, owner.userId);
    if (!g) {
      d.apps?.unredeemed(q, by);
      return answerButton(q, "This button expired or was already used.", null);
    }
    if (d.apps && (g.action === "apps.close" || g.action === "apps.quit" || g.action === "apps.keep")) return d.apps.press(q, g, `telegram:${owner.userId}`, lang());
    let text: string;
    try {
      text = await act(g, `telegram:${owner.userId}`);
    } catch (err) {
      d.log(`telegram: button ${g.action} for ${g.target} failed: ${msg(err)}`);
      text = err instanceof CliError ? `Not done: ${err.message}` : "Not done: an error occurred; see the dashboard.";
    }
    if (g.action === "question.answer" || g.action === "question.all") return settleQuestion(q, text, g);
    await answerButton(q, text, g);
    say(text);
  }

  return {
    async onUpdate(u) {
      if (u.callback_query) return onCallback(u.callback_query);
      if (!u.message) return;
      try {
        await onMessage(u.message);
      } catch (err) {
        d.log(`telegram: handling update ${u.update_id} failed: ${msg(err)}`);
        if (d.pairing.isOwner(u.message.from, u.message.chat)) say(`Not done: ${msg(err)}`);
      }
    },
  };
}

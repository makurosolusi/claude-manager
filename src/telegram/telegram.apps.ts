import { offeredApps, safeName } from "../host/apps.alert.ts";
import { fmtIdle } from "../machine/apps.score.ts";
import type { QuitWho } from "../machine/apps.quit.audit.ts";
import { STARTED_AT_TOLERANCE_MS } from "../machine/process.kill.ts";
import type { AppQuitResult, AppQuitTarget, AppRow, AppsView } from "../server/machine.types.ts";
import type { CallbackAction, CallbackGrant, TelegramCallbacks } from "./telegram.contracts.ts";
import { t, type OwnerLang } from "./telegram.lang.ts";
import type { OutItem, TgApi, TgCallbackQuery } from "./telegram.types.ts";

// Closing an idle app from the owner's Telegram chat (docs/plans/telegram-close-app.md): `/apps` lists, a first tap asks
// once more, a second tap closes. Only this module issues these buttons, so no agent road leads here; `redeem`
// (telegram.callbacks.ts) has already checked owner, private chat, message, expiry and single use when `press` runs.

/** The buttons of the list live this long. */
export const APPS_LIST_TTL_MS = 10 * 60_000;
/** The buttons of the second question live this long. */
export const APPS_CONFIRM_TTL_MS = 2 * 60_000;
/** The only way an app is ever closed from here: it is asked to quit, nothing is forced. */
const MODE = "quit";
const GIB = 1024 ** 3;

/** The owner's switch from its stored value: on unless he chose otherwise, and off for any value not understood. */
export const closeAppsAllowed = (value: string | null): boolean => value === null || value === "on";

export type AppsAction = Extract<CallbackAction, `apps.${string}`>;
type Identity = Pick<AppQuitTarget, "asn" | "pid" | "startedAt" | "bundleId">;

export interface TelegramAppsDeps {
  /** The owner's switch (Telegram state `closeApps`); read again at every tap and right before the quit. */
  enabled: () => boolean;
  /** The paired owner now, null when unpaired; read again right before the quit. */
  ownerUserId: () => number | null;
  scan: () => Promise<AppsView>;
  /** Drops the scan's cache, so the next `scan` measures again. */
  resetScan: () => void;
  /** `quitApp`, which audits the attempt and its outcome. */
  quit: (target: AppQuitTarget, who: QuitWho) => Promise<AppQuitResult>;
  /** The audit line of a press that never reached `quit`. */
  audit: (who: QuitWho, mode: string, bundleId: unknown, pid: unknown, outcome: string) => void;
  /** Privacy mode: no app names and no buttons. */
  privacy: () => boolean;
  platform: string;
  /** This computer's name, for the second question. */
  machine: () => string;
  callbacks: Pick<TelegramCallbacks, "issue" | "bind" | "stored">;
  api: () => TgApi | null;
  push: (item: OutItem) => void;
  log: (line: string) => void;
}

export interface TelegramApps {
  /** The reply to `/apps`. */
  list(lang: OwnerLang): Promise<OutItem>;
  /** A redeemed `apps.*` button. The close itself goes on after this returns (about 10 s). */
  press(q: TgCallbackQuery, g: CallbackGrant, by: string, lang: OwnerLang): Promise<void>;
  /** A press that was not redeemed: audited when its button would have closed (or asked to close) an app. True = audited. */
  unredeemed(q: TgCallbackQuery, by: string): boolean;
}

export { safeName };

/** The name as shown; two offered apps of the same name also get their bundle id. */
function label(view: AppsView, app: AppRow): string {
  const name = safeName(app.name);
  return offeredApps(view).some((r) => r.pid !== app.pid && safeName(r.name) === name) ? `${name} (${safeName(app.bundleId ?? "?")})` : name;
}

const gb = (bytes: number) => (bytes / GIB).toFixed(1);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const identityOf = (r: AppRow): Identity => ({ asn: r.asn, pid: r.pid, startedAt: r.startedAt, bundleId: r.bundleId });
/** The row of exactly the app `id` names, while it is still suggested (idle and unprotected). */
const suggested = (view: AppsView, id: Identity): AppRow | undefined =>
  view.apps.find((r) => r.suggest && r.asn === id.asn && r.pid === id.pid && r.bundleId === id.bundleId && Math.abs(Date.parse(r.startedAt) - Date.parse(id.startedAt)) <= STARTED_AT_TOLERANCE_MS);
const unread = (view: AppsView) => !view.supported || view.error !== undefined;

export function createTelegramApps(d: TelegramAppsDeps): TelegramApps {
  let closing = false;

  const refused = (who: QuitWho, id: Identity) => d.audit(who, MODE, id.bundleId, id.pid, "refused");

  /** Changes the pressed message; false when Telegram did not take it (logged). */
  async function edit(g: CallbackGrant, text: string, row: { text: string; callback_data: string }[] = []): Promise<boolean> {
    const api = d.api();
    if (!api) return false;
    try {
      await api.call("editMessageText", { chat_id: g.chatId, message_id: g.messageId, text, reply_markup: { inline_keyboard: row.length ? [row] : [] } });
      return true;
    } catch (err) {
      d.log(`telegram: changing the app message ${g.messageId} failed: ${msg(err)}`);
      return false;
    }
  }

  /** The message becomes `text`; a new message only when that fails. */
  async function settle(g: CallbackGrant, text: string): Promise<void> {
    if (!(await edit(g, text))) d.push({ kind: "other", urgent: true, text });
  }

  async function rescan(): Promise<AppsView> {
    d.resetScan();
    return d.scan();
  }

  async function ask(g: CallbackGrant, id: Identity, who: QuitWho, lang: OwnerLang): Promise<void> {
    const say = t(lang).apps;
    const view = await rescan();
    const app = suggested(view, id);
    if (!app) {
      refused(who, id);
      return settle(g, say.changed());
    }
    const target = JSON.stringify(id);
    const row = [
      { text: say.closeIt(), callback_data: d.callbacks.issue("apps.quit", target, APPS_CONFIRM_TTL_MS) },
      { text: say.keep(), callback_data: d.callbacks.issue("apps.keep", target, APPS_CONFIRM_TTL_MS) },
    ];
    if (!(await edit(g, say.question(label(view, app), d.machine()), row))) return d.push({ kind: "other", urgent: true, text: say.askFailed() });
    d.callbacks.bind(row.map((b) => b.callback_data), g.chatId, g.messageId);
  }

  async function close(g: CallbackGrant, id: Identity, who: QuitWho, lang: OwnerLang): Promise<void> {
    const say = t(lang).apps;
    const view = await rescan();
    const app = suggested(view, id);
    // Read again after every wait: the switch, the pairing or privacy mode may have changed meanwhile.
    const withdrawn = () => (!d.enabled() || who.id !== `telegram:${d.ownerUserId()}` ? say.off() : d.privacy() ? say.privacy() : null);
    const stopped = (text: string) => {
      refused(who, id);
      return settle(g, text);
    };
    const stop = withdrawn() ?? (app ? null : say.changed());
    if (stop !== null || !app) return stopped(stop ?? say.changed());
    const name = label(view, app);
    await edit(g, say.closing(name));
    const late = withdrawn();
    if (late !== null) return stopped(late);
    const result = await d.quit({ ...id, mode: MODE, confirm: true }, who);
    if (result.outcome === "still-running") return settle(g, say.ignored(name));
    if (result.outcome === "gone") return settle(g, say.gone(name));
    if (result.outcome !== "quit") return settle(g, say.refused(name));
    const after = await rescan();
    const unsure = unread(after) || after.apps.some((r) => r.asn === id.asn && r.pid === id.pid);
    return settle(g, unsure ? say.unchecked(name) : say.closed(name, gb(after.availableBytes)));
  }

  return {
    async list(lang) {
      const say = t(lang).apps;
      const reply = (text: string): OutItem => ({ kind: "other", urgent: true, text });
      if (d.platform !== "darwin") return reply(say.notHere());
      if (d.privacy()) return reply(say.privacy());
      const view = await d.scan();
      if (unread(view)) return reply(say.unread());
      const apps = offeredApps(view);
      if (!apps.length) return reply(say.none());
      const head = say.head(d.machine());
      const lines = apps.map((r) => say.line(label(view, r), gb(r.memBytes), r.idleMin === null ? null : fmtIdle(r.idleMin)));
      if (!d.enabled()) return reply([head, ...lines, say.howToTurnOn()].join("\n"));
      return {
        ...reply([head, ...lines].join("\n")),
        buttons: apps.map((r) => [{ text: say.close(label(view, r)), callback_data: d.callbacks.issue("apps.close", JSON.stringify(identityOf(r)), APPS_LIST_TTL_MS) }]),
      };
    },

    unredeemed(q, by) {
      const button = typeof q.data === "string" ? d.callbacks.stored?.(q.data) : null;
      if (button?.action !== "apps.close" && button?.action !== "apps.quit") return false;
      refused({ agent: false, id: by }, JSON.parse(button.target) as Identity); // written by `list` / `ask` only
      return true;
    },

    async press(q, g, by, lang) {
      const say = t(lang).apps;
      const who: QuitWho = { agent: false, id: by };
      const id = JSON.parse(g.target) as Identity; // written by `list` / `ask` only
      const off = !d.enabled();
      await d.api()?.call("answerCallbackQuery", { callback_query_id: q.id, ...(off ? { text: say.off() } : {}) })
        .catch((err: unknown) => d.log(`telegram: answering button press failed: ${msg(err)}`));
      if (g.action === "apps.keep") return settle(g, say.kept());
      const blocked = off ? say.off() : d.platform !== "darwin" ? say.notHere() : d.privacy() ? say.privacy() : closing ? say.busy() : null;
      if (blocked !== null) {
        refused(who, id);
        return settle(g, blocked);
      }
      const failed = async (err: unknown) => {
        d.log(`telegram: ${g.action} for ${id.bundleId} pid ${id.pid} by ${by} failed: ${msg(err)}`);
        d.audit(who, MODE, id.bundleId, id.pid, "error");
        await settle(g, say.failed());
      };
      if (g.action === "apps.close") return ask(g, id, who, lang).catch(failed);
      closing = true; // set before any await: one close at a time
      // Detached: the update loop goes on while the app takes its time to quit.
      void close(g, id, who, lang).catch(failed)
        .catch((err: unknown) => d.log(`telegram: the outcome for ${id.bundleId} was not sent: ${msg(err)}`))
        .finally(() => { closing = false; });
    },
  };
}

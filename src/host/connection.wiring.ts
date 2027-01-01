import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeSecretFile } from "../claude/connection.file.ts";
import { appendHistory, hostLabel, readHistory } from "../claude/connections.history.ts";
import { tryOrder } from "../claude/connections.pick.ts";
import type { ConnEntry, ConnErrorClass, ConnRef, ConnSwitchCause, ConnSwitchEvent } from "../claude/connections.types.ts";
import { findEntry } from "../claude/connections.use.ts";
import { probeConnection } from "../claude/connection.check.ts";
import { CliError } from "../cli.error.ts";
import { compactWindow, readLimits, smallContext } from "../gateway/gateway.limits.ts";
import { announce, fileOnNode, reportTextOnNode } from "./connection.announce.ts";
import { entryFacts, fileCapsStore, readCaps, type CapsStore } from "./connection.caps.ts";
import { refreshCaps } from "./connection.caps.probe.ts";
import { ConnectionFailover, type ChatRefusals } from "./connection.failover.ts";
import { quotaWatch, type QuotaWatchDeps } from "./connection.quota.watch.ts";
import { configuredLanguage, listenLang } from "../telegram/telegram.lang.ts";
import { ConnectionRecheck, type RecheckDeps } from "./connection.recheck.ts";
import { fileAlertStore, OutageAlerts, outageAnnouncer, type AlertStore } from "./outage.alert.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { reapplyAll } from "../install/install.service.ts";
import { fileWatchStore, modelsTick, type WatchDeps, type WatchStore } from "./connection.models.watch.ts";
import type { ConnectionVerbs } from "./connection.types.ts";
import { connectionFacts, connectionsUsedBy } from "./connection.views.ts";
import { fileConnections, type ConnectionsPort, type Env } from "./connections.port.ts";
import { hostEnvIgnored, hostEnvUnlisted, importHostEnv } from "./connection.hostenv.ts";
import { connectionHealth, MODELS_PAGE_VERB, type PrimaryAction, type Warning } from "./health.ts";
import { hostDir } from "./host.paths.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// `host serve` wiring of the Claude connections: every spawn picks from the owner's list, a real failure switches the
// chat (connection.failover.ts), and the connection verbs, health warnings, daily expiry reminder and exhausted recheck.

/** The day each entry was last reminded of its expiry, kept by the host so a restart doesn't remind twice the same day. */
export interface RemindedStore { read(): Record<string, string>; write(days: Record<string, string>): void }

export const remindedPath = () => join(hostDir(), "connection.reminded.json");

/** The error classes `connections.checked` accepts (ConnErrorClass). */
const ERROR_CLASSES: ReadonlySet<string> = new Set<ConnErrorClass>(["auth", "billing", "rate_limit", "server", "network", "timeout", "not_found", "unknown"]);

/** `remindedPath()` as the store; a missing file is no reminder yet. */
export function fileReminded(path = remindedPath()): RemindedStore {
  return {
    read: () => {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
        throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
      }
    },
    write: (days) => writeSecretFile(path, `${JSON.stringify(days)}\n`),
  };
}

/** Once a day per entry, from EXPIRY_WARN_DAYS before its expiry date: one notification. Runs on an existing host timer. */
export function expiryTick(port: ConnectionsPort, store: RemindedStore, notify: (title: string) => void, now = new Date()): void {
  const day = now.toISOString().slice(0, 10);
  const days = store.read();
  const paused = new Set(port.list().entries.filter((e) => e.paused).map((e) => e.id));
  for (const w of port.expiry(now)) {
    if (paused.has(w.id) || days[w.id] === day) continue;
    days[w.id] = day;
    store.write(days); // before the notification: a failing write must not turn into a notification every minute
    const when = w.daysLeft < 0 ? `expired on ${w.expiresOn}` : w.daysLeft === 0 ? "expires today" : `expires in ${w.daysLeft} day${w.daysLeft === 1 ? "" : "s"} (${w.expiresOn})`;
    notify(`Claude connection ${w.name} ${when}; replace its token in Settings › Claude › Connections`);
  }
}

/** A newer latest model moved an auto tier: settings.json is rewritten under the config lock, from the config as saved. */
const reapplyTiers = () => withConfigLock(async () => void (await reapplyAll(await loadConfig())));

type UseRegistry = Pick<ManagerRegistry, "list" | "connStale" | "applyConnections"> & Partial<Pick<ManagerRegistry, "forgetSizeRefusals" | "dropOwnPicks">>;

/**
 * The owner's pick (`connections.use`): sticky current, then the hot swap of every running session on another connection,
 * one history line ("back-to-primary" when the pick is the top entry again, else "owner-pick", or "switch" for an
 * automatic `cause`) naming the sessions that moved, and a notification. 404 unknown entry, 409 a rejected one.
 */
export async function useConnection(port: ConnectionsPort, reg: UseRegistry, idOrName: string, o: { notify: (t: string) => void; log: (l: string) => void; release?: () => number; now?: Date; history?: (ev: ConnSwitchEvent) => void; cause?: ConnSwitchCause; announce?: (ev: ConnSwitchEvent) => void }) {
  const now = o.now ?? new Date();
  const to = findEntry(port.list(), idOrName);
  if (port.health(to, now).status === "dead") throw new CliError(`${to.name} was rejected (401/403); replace its token in Settings › Claude › Connections first`, 1, "conflict");
  const from = port.pick(now).entry;
  if ((o.cause ?? "owner") === "owner") {
    if (to.paused) port.resume(to, now);
    reg.forgetSizeRefusals?.(to.id); // his pick goes for every chat
    reg.dropOwnPicks?.();
  }
  port.setCurrent(to.id);
  const moved = reg.list().filter((m) => m.pid !== null && reg.connStale(m)).map((m) => m.id);
  const applied = await reg.applyConnections();
  const released = o.release?.() ?? 0; // chats parked with no usable connection go now
  if (released) o.log(`connections: ${released} waiting chat(s) resume on ${to.name}`);
  const ref = (e: ConnEntry): ConnRef => ({ id: e.id, name: e.name, fp: port.fp(e) });
  const top = tryOrder(port.list())[0];
  const back = to.id === top?.id && from !== null && from.id !== to.id;
  const cause = o.cause ?? "owner";
  const kind = back ? "back-to-primary" : cause === "owner" ? "owner-pick" : "switch";
  const event: ConnSwitchEvent = { at: now.toISOString(), host: hostLabel(), from: from ? ref(from) : null, to: ref(to), cause, managers: moved, workers: 0, kind };
  (o.announce ?? ((ev) => announce(ev, { notify: o.notify, log: o.log, history: o.history ?? appendHistory })))(event);
  return { event, ...applied };
}

/** The owner picked the current entry himself (the last history line is his pick of it): it is never overridden. */
export const ownerKept = (current: ConnEntry | null, last = readHistory(1)[0]): boolean =>
  !!current && last?.kind === "owner-pick" && last.to?.id === current.id;

/**
 * A real call on `entry` went through: when it ranks above the current entry in try order, and the owner did not pick the
 * current one, every chat moves back to it through the owner's hot swap (each restarts when quiet). False when nothing moved.
 */
export async function returnUp(port: ConnectionsPort, reg: UseRegistry, entry: ConnEntry, o: Parameters<typeof useConnection>[3]): Promise<boolean> {
  const order = tryOrder(port.list());
  const rank = (id: string) => order.findIndex((e) => e.id === id);
  const cur = port.pick(o.now ?? new Date()).entry;
  if (!cur || rank(entry.id) < 0 || rank(entry.id) >= rank(cur.id) || ownerKept(cur)) return false;
  await useConnection(port, reg, entry.id, { ...o, cause: "429" });
  return true;
}

export interface ConnectionWiring {
  onEvent(e: HostEvent): void;
  health(rec: ManagerRecord): Warning[];
  handlers: { [V in keyof ConnectionVerbs]: (args: ConnectionVerbs[V]["args"]) => ConnectionVerbs[V]["result"] | Promise<ConnectionVerbs[V]["result"]> };
  expiryTick(): void;
  dispose(): void;
}

/** Hooks the owner's connection list into the registry and builds the failover, health and verbs. */
export function wireConnections(reg: ManagerRegistry, o: {
  notify: (title: string) => void; log: (line: string) => void; port?: ConnectionsPort; reminded?: RemindedStore; env?: Env;
  /** test-only: the real call through an entry (default probeConnection) and the outage alert state (default the host file). */
  probe?: RecheckDeps["probe"]; alertStore?: AlertStore;
  /** test-only: the vision caps store (default the host file). */
  capsStore?: CapsStore;
  /** The owner's Telegram for the all-out alert and the heal (host.wiring.ts: the milestone sender; nothing on a node). */
  telegram?: (title: string, body: string) => string | void | undefined;
  /** One dismissable host notice per code, with an optional action (host.wiring.ts; nothing on a node). */
  notice?: (code: string, message: string, action?: PrimaryAction) => void;
  /** test-only: the model watch store, its seams (catalog refresh, tiers) and the settings re-apply. */
  watchStore?: WatchStore; watch?: WatchDeps; reapply?: () => Promise<unknown>;
  /** Drops a `notice` again (host.wiring.ts; nothing on a node). */
  withdraw?: (code: string) => void;
  /** test-only: the quota watch's call and clock. */
  quota?: Pick<QuotaWatchDeps, "fetch" | "now">;
}): ConnectionWiring {
  const port = o.port ?? fileConnections();
  const reminded = o.reminded ?? fileReminded();
  const env = o.env ?? process.env;
  reg.useConnections(port);
  const capsStore = o.capsStore ?? fileCapsStore();
  (reg as unknown as { useCapsStore?: (s: CapsStore) => void }).useCapsStore?.(capsStore);
  const visionReg = reg as unknown as { visionAvoid?: (id: string) => string[] };
  const probe = o.probe ?? ((e: ConnEntry, signal: AbortSignal) => probeConnection(e, { signal })); // token or login, outside the Test cooldown
  const later = (what: string, p: Promise<unknown>) => void p.catch((err: unknown) => o.log(`connections: ${what} failed: ${err instanceof Error ? err.message : String(err)}`));
  const guarded = <T>(what: string, fallback: T, fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      return (o.log(`connections: ${what} failed: ${err instanceof Error ? err.message : String(err)}`), fallback);
    }
  };
  // One all-out alert and one "kembali normal" (6 h dedupe); Telegram goes through `o.telegram`.
  const until = () => {
    const at = port.pick(new Date()).waitUntil;
    return at ? Date.parse(at) : null;
  };
  // The plain switch sentence: the entry's headline (opus) model and its vision cap; the top entry's exhausted-until.
  const facts = (entryId: string) => guarded("the connection facts", undefined, () => {
    const e = port.list().entries.find((x) => x.id === entryId);
    return e ? entryFacts(e, port.fp(e), readCaps(capsStore, o.log)) : undefined;
  });
  const topUntil = () => {
    const top = tryOrder(port.list())[0];
    if (!top) return null;
    const h = port.health(top, new Date());
    return h.status === "exhausted" && h.until ? Date.parse(h.until) : null;
  };
  const alerts = new OutageAlerts({ notify: o.notify, telegram: o.telegram, report: (title, body) => void reportTextOnNode("alert", title, body), until, facts, topUntil, store: o.alertStore ?? fileAlertStore(), log: o.log });
  // Optional calls: a test wires a registry without them.
  const own = reg as Partial<ManagerRegistry>;
  const chats: ChatRefusals = { noteSizeRefusal: (id, e) => own.noteSizeRefusal?.(id, e), detoured: (id) => own.detoured?.(id) ?? false, pickFor: (id, x) => own.pickFor?.(id, x), notePick: (id, e) => own.notePick?.(id, e) };
  // A pick the owner made while the host was down ends a refusal as one made now does (server/claude.connections.host.ts).
  guarded("applying earlier owner picks", undefined, () => {
    for (const ev of readHistory(50)) if (ev.kind === "owner-pick" && ev.to) (own.forgetSizeRefusals?.(ev.to.id, ev.at), own.dropOwnPicks?.(ev.at));
  });
  const failover = new ConnectionFailover({ chats, registry: reg, port, log: o.log, notify: o.notify, probe, announce: outageAnnouncer(alerts, { notify: o.notify, log: o.log }), extraAvoid: (id) => visionReg.visionAvoid?.(id) ?? [] });
  reg.owesTurn = (id) => failover.owes(id);
  failover.useKept({ keeps: (id) => reg.keepsRefused(id), send: async (id) => (await reg.resume(id), reg.resendRefused(id)) });
  const learnedWindow = (id: string) => guarded("the learned window", null, () => {
    const entry = port.list().entries.find((e) => e.id === reg.list().find((m) => m.id === id)?.conn?.id);
    if (!entry) return null;
    const known = [readLimits(), entry.id, port.fp(entry), Date.now()] as const;
    return smallContext(...known) ?? compactWindow(...known);
  });
  // Optional call: a test wires a registry without it.
  (reg as Partial<ManagerRegistry>).useRefusalRoute?.({ refused: (id) => failover.refusedTooLong(id), holds: (id) => failover.holds(id), window: learnedWindow });
  failover.boot(); // chats a previous host run stopped for a switch
  // A recheck that goes through releases like a timer (one chat first, announced), so the heal is told once; an entry
  // above the current one (Claude back after a failover) takes every chat back after its turn, told through the outage
  // alerts' "move" path (the plain "Kembali ke Claude." on Telegram), never a second raw notification.
  const announceReturn = outageAnnouncer(alerts, { notify: o.notify, log: o.log });
  const onOk = (entry: ConnEntry) => {
    failover.release(false);
    reg.pumpLine?.(); // messages held by a pause
    later("the return to a higher connection", returnUp(port, reg, entry, { notify: o.notify, log: o.log, announce: announceReturn }));
    later("the vision check", refreshCaps(port, capsStore, { log: o.log }));
  };
  const recheck = new ConnectionRecheck({ port, probe, onOk, parked: () => failover.waiting > 0 || guarded("the kept-message check", false, () => reg.keptWaiting?.() ?? false), ownerKept: () => guarded("the owner-pick check", true, () => ownerKept(port.pick(new Date()).entry)), log: o.log });
  const quota = quotaWatch({
    ...o.quota, port, onBack: onOk, log: o.log, notice: o.notice, withdraw: o.withdraw, telegram: o.telegram,
    running: () => new Set(reg.list().flatMap((m) => (m.pid !== null && m.conn?.source === "list" && m.conn.id ? [m.conn.id] : []))),
    language: () => (listenLang(configuredLanguage(o.log)) === "en" ? "en" : "id"), // Indonesian unless he set English, as the outage alerts
  });
  return {
    onEvent: (e) => failover.onEvent(e),
    health: (rec) => guarded(`health of manager ${rec.id}`, [], () => connectionHealth(rec, connectionFacts(port, rec, new Date(), hostEnvIgnored(env, port)))),
    expiryTick: () => {
      guarded("expiry reminder", undefined, () => expiryTick(port, reminded, o.notify));
      later("the exhausted recheck", recheck.tick());
      later("the quota watch", quota.tick());
      guarded("sending a refused back message again", undefined, () => alerts.retry());
      guarded("leaving paused connections", undefined, () => failover.paused()); // a chat whose shells ended without a turn
      const modelsSend = (line: string, code: string) => {
        o.notice?.(code, line, { label: "Open Models", verb: MODELS_PAGE_VERB, args: {} });
        o.notify(line);
        try {
          const title = "Claude connections: model watch";
          if (fileOnNode(o.telegram?.(title, line) || undefined, title, line, o.log) === "refused") o.log("connections: model watch Telegram refused");
        } catch (err) {
          o.log(`connections: model watch Telegram failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      };
      later("the model watch", modelsTick(port, o.watchStore ?? fileWatchStore(hostDir()), modelsSend, Date.now(), o.watch).then((moved) => {
        if (moved.length) return (o.reapply ?? reapplyTiers)(); // the auto tiers follow the new latest in settings.json
      }));
    },
    dispose: () => (failover.dispose(), recheck.dispose(), quota.dispose()),
    handlers: {
      "connection.restart": async ({ managerId }) => ({ outcome: await reg.restartWhenIdle(managerId) }),
      "connections.apply": async () => {
        const applied = await reg.applyConnections();
        failover.release(true); // the owner fixed the list: chats parked with no usable connection go now
        failover.paused(); // chats on a just-paused connection with no other usable one wait
        later("the recheck after an owner change", recheck.ownerChanged());
        return applied;
      },
      "connections.use": ({ id }) => useConnection(port, reg, id, { notify: o.notify, log: o.log, release: () => failover.release(true) }),
      "connections.hostEnv": () => ({ found: hostEnvUnlisted(env, port) }),
      "connections.importHostEnv": () => importHostEnv(env),
      "connections.checked": ({ id, ok, errorClass }) => {
        if (typeof ok !== "boolean") throw new CliError("ok: expected true or false");
        if (errorClass !== null && errorClass !== undefined && !ERROR_CLASSES.has(errorClass)) throw new CliError(`errorClass: expected one of ${[...ERROR_CLASSES].join(", ")} or null`);
        const entry = findEntry(port.list(), id);
        port.result(entry, ok ? { ok: true } : { ok: false, errorClass: errorClass ?? "unknown" }, new Date(), true);
        if (ok) own.forgetSizeRefusals?.(entry.id);
        if (ok) failover.tested(entry.id); // its marks and model blocks are gone: parked chats go now
        if (ok) reg.pumpLine?.(); // messages held by a pause
        if (ok) later("the vision check after a test", refreshCaps(port, capsStore, { log: o.log }));
        return { recorded: true as const };
      },
      "connections.look": async ({ managerId }) => {
        const m = reg.list().find((x) => x.id === managerId);
        const entries = port.list().entries;
        // A settings file or the host env decides for this chat, also before it starts again: no list entry is its connection.
        if (m?.conn && m.conn.source !== "list" && m.conn.source !== "login") return { id: null, inUse: false, told: "untold" };
        const on = m && m.pid !== null ? m.conn?.id : undefined;
        const own = on ? entries.find((e) => e.id === on) : undefined;
        const entry = own ?? port.pick(new Date()).entry;
        if (!entry) return { id: null, inUse: false, told: "untold" };
        return { id: entry.id, inUse: !!own, told: await quota.look(entry) };
      },
      "connections.usedBy": () => ({ usedBy: connectionsUsedBy(port, reg.list(), (id) => failover.runningWorkers(id), new Date()) }),
    },
  };
}

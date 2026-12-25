import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import type { ConnSwitchCause, ConnSwitchEvent } from "../claude/connections.types.ts";
import { announce, type AnnounceDeps } from "./connection.announce.ts";
import { plainSwitch, type PlainFacts } from "./connection.plain.ts";
import { hostDir } from "./host.paths.ts";

// The one alert when every Claude connection is out (a chat parks because none is usable) and the one "kembali normal"
// when a connection works again and the parked chats resume. Same channels as suspend.watch.ts: the owner notification,
// Telegram and, on a node, a report. An alert is sent once per cause for OUTAGE_DEDUPE_MS, remembered in a file so a host
// restart does not send it again. Wire it as the failover's `announce` (`outageAnnouncer`).

/** The plain cause the owner reads: a rejected token, an empty balance, a rate limit, or no network. */
export type OutageCause = "rejected" | "balance" | "rate-limit" | "network" | "refused";
/** How long a sent alert of one cause is not repeated. */
export const OUTAGE_DEDUPE_MS = 6 * 3_600_000;
/** How long a switch notice for one destination entry is not repeated. */
export const SWITCH_DEDUPE_MS = 30 * 60_000;
/** How long until a "back" message Telegram refused is offered again. */
export const BACK_RETRY_MS = 10 * 60_000;

const CAUSES: Record<ConnSwitchCause, OutageCause> = { "401": "rejected", "403": "rejected", billing: "balance", expiry: "rejected", owner: "rejected", "429": "rate-limit", "5xx": "network", timeout: "network", refused: "refused" };
const FIX = "Settings > Claude > Connections";
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`;

/** What survives a restart: when each cause was last alerted, and the cause of the alert a heal note still owes. */
export interface AlertState { sent: Partial<Record<OutageCause, number>>; open: OutageCause | null; /** destination entry id -> when its switch notice was last sent */ moved?: Record<string, number>; /** a "back" message Telegram refused, still to be sent */ owed?: { title: string; body: string; at: number } }
export interface AlertStore { load(): AlertState; save(s: AlertState): void }

/** The state in `<hostDir>/connection.alerts.json`; a missing file is an empty state, a bad one throws with its path. */
export function fileAlertStore(path: string = join(hostDir(), "connection.alerts.json")): AlertStore {
  return {
    load() {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return { sent: {}, open: null };
        throw new Error(`read connection alert state ${path}: ${(err as Error).message}`, { cause: err });
      }
      try {
        const j = JSON.parse(text) as Partial<AlertState>;
        return { sent: j.sent && typeof j.sent === "object" ? j.sent : {}, open: typeof j.open === "string" ? j.open : null, moved: j.moved && typeof j.moved === "object" ? j.moved : {}, ...(typeof j.owed?.title === "string" && typeof j.owed.body === "string" ? { owed: j.owed } : {}) };
      } catch (err) {
        throw new Error(`parse connection alert state ${path}: ${(err as Error).message}`, { cause: err });
      }
    },
    save(s) {
      assertTestWriteSafe(path);
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

export interface OutageAlertDeps {
  /** The owner notification (kind "connection"). */
  notify: (title: string) => void;
  /** Telegram text; where it goes is the wiring's choice. Its push result: only "refused" counts as not sent. */
  telegram?: (title: string, body: string) => unknown;
  /** The node report for the principal (filed as an alert; false/no-op off a node). */
  report: (title: string, body: string) => void;
  /** When the earliest rate limit ends (ms epoch), for "until HH:MM"; null when unknown. */
  until?: () => number | null;
  /** What is known about an entry (its model and image support), for the switch sentence; left out when missing. */
  facts?: (entryId: string) => Pick<PlainFacts, "model" | "vision"> | undefined;
  /** When the top entry is usable again (ms epoch), for "kembali otomatis sekitar jam"; null when unknown. */
  topUntil?: () => number | null;
  store: AlertStore;
  now?: () => number;
  log: (line: string) => void;
}

/** What `onEvent` did with an event. */
export type AlertResult = "alerted" | "deduped" | "healed" | "switched" | null;

/** Alerts once per cause, notes the heal once; both on every channel, a failed channel logged and the others still sent. */
export class OutageAlerts {
  private cached: AlertState | null = null;
  constructor(private readonly d: OutageAlertDeps) {}

  /** "out" for the event of a spell that parks chats, "heal" for a working connection after an alert, "move" for a chat moved to a backup or back, else null. */
  kindOf(ev: ConnSwitchEvent): "out" | "heal" | "move" | null {
    if (ev.kind === "all-exhausted") return "out";
    if (this.state().open && ev.to && ["switch", "back-to-primary", "owner-pick"].includes(ev.kind)) return "heal";
    return ev.to && ["switch", "dead", "back-to-primary"].includes(ev.kind) ? "move" : null;
  }

  onEvent(ev: ConnSwitchEvent): AlertResult {
    const kind = this.kindOf(ev);
    if (kind === "heal") return this.heal(ev);
    if (kind === "move") return this.move(ev);
    return kind === "out" ? this.out(ev) : null;
  }

  private now = () => (this.d.now ?? Date.now)();

  private state(): AlertState {
    if (this.cached) return this.cached;
    try {
      this.cached = this.d.store.load();
    } catch (err) {
      this.d.log(`connection alerts: state unreadable, starting empty: ${(err as Error).message}`);
      this.cached = { sent: {}, open: null };
    }
    return this.cached;
  }

  private persist(s: AlertState): void {
    this.cached = s;
    try {
      this.d.store.save(s);
    } catch (err) {
      this.d.log(`connection alerts: state not saved, a restart may repeat the alert: ${(err as Error).message}`);
    }
  }

  private out(ev: ConnSwitchEvent): AlertResult {
    const cause = CAUSES[ev.cause];
    const s = this.state();
    const last = s.sent[cause];
    if (last !== undefined && this.now() - last < OUTAGE_DEDUPE_MS) return "deduped";
    const until = cause === "rate-limit" || cause === "balance" ? this.d.until?.() ?? null : null;
    const name = ev.from?.name ?? "Claude";
    const sent = this.send("Claude connections: all out", this.text(cause, until, name), ev, this.owner(cause, until, name));
    // Deduped only once every channel took it: a failed send is tried again at the next all-out, never dropped for 6 h.
    this.persist({ ...s, owed: undefined, sent: sent ? { ...s.sent, [cause]: this.now() } : s.sent, open: cause }); // out again: "back" is no longer true
    return "alerted";
  }

  /** The plain Indonesian line on the notification and Telegram, once per destination entry for SWITCH_DEDUPE_MS. */
  private move(ev: ConnSwitchEvent): AlertResult {
    const to = ev.to!.id;
    const s = this.state();
    const last = s.moved?.[to];
    if (last !== undefined && this.now() - last < SWITCH_DEDUPE_MS) return "deduped";
    const text = plainSwitch(ev, { ...this.d.facts?.(to), until: this.d.topUntil?.() ?? null });
    if (!text) return null;
    if (this.send("Claude connections: pindah", text, ev, [text, ""], false)) this.persist({ ...this.state(), owed: undefined, moved: { ...s.moved, [to]: this.now() } });
    return "switched";
  }

  private heal(ev: ConnSwitchEvent): AlertResult {
    const s = this.state();
    this.persist({ ...s, open: null, owed: undefined });
    const n = ev.managers.length;
    this.send("Claude connections: kembali normal", `Kembali normal: Claude connection ${ev.to!.name} works again; ${n} chat${n === 1 ? "" : "s"} resumed.`, ev, ["Koneksi Claude kembali normal.", "Manager lanjut."]);
    return "healed";
  }

  /** Offers Telegram a refused "back" message again, every BACK_RETRY_MS until it takes it. */
  retry(): void {
    const s = this.state();
    if (!s.owed || this.now() - s.owed.at < BACK_RETRY_MS) return;
    let refused = true;
    try {
      refused = this.d.telegram?.(s.owed.title, s.owed.body) === "refused";
    } catch (err) {
      this.d.log(`connection alert (back): sending to Telegram failed: ${(err as Error).message}`);
    }
    this.persist({ ...s, owed: refused ? { ...s.owed, at: this.now() } : undefined });
  }

  /** The plain cause and the one thing the owner can do. */
  private text(cause: OutageCause, until: number | null, name: string): string {
    if (cause === "balance") return `The balance of ${name} is empty and no other Claude connection is free. Chats wait and go on by themselves ${until ? `at about ${clock(until)}` : "when one works again"}. A top-up helps sooner; it is checked again by itself.`;
    if (cause === "rejected") return `Every Claude connection was rejected, so chats are paused. Replace the token in ${FIX}.`;
    if (cause === "rate-limit") return `Every Claude connection is rate limited ${until ? `until ${clock(until)}` : "for now"}; chats resume by themselves. To keep working now, add a connection from another account in ${FIX}.`;
    if (cause === "refused") return `${name} refused the request and no other Claude connection is free; chats wait and send it again by themselves.`;
    return "Claude is not reachable (network or an Anthropic outage); chats retry by themselves. Check this machine's internet connection.";
  }

  /** The owner's Telegram text, Indonesian: the result first, then the one thing to do. [headline, rest]. */
  private owner(cause: OutageCause, until: number | null, name: string): [string, string] {
    if (cause === "balance") return [`Saldo ${name} habis dan belum ada koneksi Claude lain yang bisa dipakai.`, `Chat menunggu dan lanjut sendiri ${until ? `sekitar jam ${clock(until)}` : "saat ada yang pulih"}.\nYang bisa kamu lakukan: isi ulang saldonya; dicek lagi otomatis.`];
    if (cause === "rejected") return ["Semua koneksi Claude gagal (token ditolak).", "Manager menunggu dan lanjut sendiri saat pulih.\nYang bisa kamu lakukan: ganti token di Settings › Claude."];
    if (cause === "rate-limit") return [`Semua koneksi Claude kena batas pemakaian${until ? ` sampai ${clock(until)}` : ""}.`, "Manager menunggu dan lanjut sendiri.\nYang bisa kamu lakukan: tambah koneksi dari akun lain di Settings › Claude."];
    if (cause === "refused") return [`${name} menolak permintaan dan belum ada koneksi Claude lain yang bisa dipakai.`, "Chat menunggu dan mengirimnya lagi sendiri."];
    return ["Semua koneksi Claude gagal (jaringan atau gangguan Anthropic).", "Manager mencoba lagi sendiri.\nYang bisa kamu lakukan: cek koneksi internet mesin ini."];
  }

  /** Every channel, each failure logged and the others still sent; true when none failed. */
  private send(title: string, body: string, ev: ConnSwitchEvent, owner?: [string, string], report = true): boolean {
    let ok = true;
    const step = (what: string, fn: () => void) => {
      try {
        fn();
      } catch (err) {
        ok = false;
        this.d.log(`connection alert (${ev.kind}): ${what} failed: ${(err as Error).message}`);
      }
    };
    step("notifying", () => this.d.notify(body));
    step("sending to Telegram", () => {
      // Only a refused push failed; "off" (no Telegram here) and "node" (its report is the alert) have nothing to send.
      if (this.d.telegram?.(owner?.[0] ?? title, owner?.[1] ?? body) !== "refused") return;
      // A move or "back" message has no later event to say it again, so it is owed (`retry`).
      if (ev.kind !== "all-exhausted") this.persist({ ...this.state(), owed: { title: owner?.[0] ?? title, body: owner?.[1] ?? body, at: this.now() } });
      throw new Error("the Telegram outbox refused it");
    });
    if (report) step("reporting to the principal", () => this.d.report(title, body));
    this.d.log(`${title}: ${body}`);
    return ok;
  }
}

/**
 * The failover's `announce`: every event still gets its history line; the ones `alerts` owns (the all-out spell, the heal)
 * leave their notification and report to it, so nothing is sent twice. An empty balance with nowhere to go is always
 * part of an all-out spell, whose alert names it: only its history line is written here.
 */
export function outageAnnouncer(alerts: OutageAlerts, d: Pick<AnnounceDeps, "notify" | "log" | "history" | "report">): (ev: ConnSwitchEvent) => void {
  return (ev) => {
    const owned = alerts.kindOf(ev) !== null || (ev.cause === "billing" && !ev.to);
    announce(ev, owned ? { ...d, notify: () => undefined, report: () => false } : d);
    alerts.onEvent(ev);
  };
}

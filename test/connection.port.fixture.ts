import { routeOf } from "../src/claude/connection.quota.ts";
import type { ConnCentralRecord, ConnEntry, ConnFailure, ConnHealthNow, ConnList, ConnPick, ConnQuota, ConnQuotaRecord } from "../src/claude/connections.types.ts";
import type { ConnectionsPort, Env } from "../src/host/connections.port.ts";

// test-only: an in-memory connection list with the same pick, mark and sticky-current rules as the files (T1).

export interface MemPort extends ConnectionsPort {
  entries: ConnEntry[];
  current: string | null;
  health_: Map<string, { fp: string; status: "exhausted" | "dead"; until?: string; reason?: "billing"; quota?: true }>;
  quotas: { id: string; quota: ConnQuota }[];
  /** The kept usage readings and warnings, by id. */
  kept: Map<string, ConnQuotaRecord>;
  /** The kept central-account windows, by route. */
  central: Map<string, ConnCentralRecord>;
  marks: { id: string; failure: ConnFailure }[];
  results: { id: string; ok: boolean }[];
  /** Ids with no real call recorded for their current token (`tested` is false); a token replace adds one, a result removes it. */
  fresh: Set<string>;
  settings: { scope: "user" | "project" | "local"; path: string; names: string[] }[];
  /** Replaces an entry's token (the owner's save). */
  replaceToken(id: string, token: string): void;
}

export const tokenEntry = (id: string, token: string, extra: Partial<ConnEntry> = {}): ConnEntry => // test-only
  ({ id, name: id.toUpperCase(), kind: "token", baseUrl: "http://proxy.invalid", token, tokenSetAt: "2026-12-01T00:00:00.000Z", ...extra });

export function memPort(entries: ConnEntry[]): MemPort {
  const fp = (e: ConnEntry) => (e.token ? `fp-${e.token.slice(-2)}` : "login");
  const OK: ConnHealthNow = { status: "ok", until: null, reason: null };
  const p: MemPort = {
    entries, current: null, health_: new Map(), marks: [], results: [], quotas: [], kept: new Map(), central: new Map(), fresh: new Set(), settings: [],
    centralKept: (route) => structuredClone(p.central.get(route) ?? null),
    setCentral: (route, record) => void p.central.set(route, structuredClone(record)),
    noteQuota: (e, quota) => void p.quotas.push({ id: e.id, quota }),
    // as connections.state.ts, without the readings' pacing
    quotaRead: (e, q, now) => {
      if (q === "unlimited") {
        p.kept.delete(e.id);
        return p.health_.get(e.id)?.quota && p.health_.delete(e.id) ? "back" : null;
      }
      const prev = p.quotaKept(e);
      p.kept.set(e.id, { used: q.used, limit: q.limit, inFlight: 0, resetsAt: null, at: now.toISOString(), fp: fp(e), route: routeOf(e), readings: [...(prev?.readings ?? []), { at: now.getTime(), used: q.used }], ...(prev?.warned ? { warned: prev.warned } : {}) });
      const h = p.health_.get(e.id);
      const share = (q.limit - q.used) / q.limit;
      if (!h?.quota || h.fp !== fp(e)) return null;
      if (share >= 0.1) return (p.health_.delete(e.id), "back");
      if (share >= 0.05) return null;
      h.until = new Date(Math.max(Date.parse(h.until!), now.getTime() + 15 * 60_000)).toISOString();
      return "held";
    },
    quotaKept: (e) => {
      const q = p.kept.get(e.id);
      return q && q.fp === fp(e) && q.route === routeOf(e) ? q : null;
    },
    setQuotaWarned: (e, level) => {
      const q = p.quotaKept(e);
      if (!q) return;
      if (level) q.warned = level;
      else delete q.warned;
    },
    replaceToken: (id, token) => { p.entries = p.entries.map((e) => (e.id === id ? { ...e, token } : e)); p.fresh.add(id); },
    list: (): ConnList => ({ version: 2, mode: "auto", setAt: "x", source: "ui", entries: p.entries }),
    health: (e, now) => {
      const h = p.health_.get(e.id);
      if (!h || h.fp !== fp(e) || (h.status === "exhausted" && Date.parse(h.until!) <= now.getTime())) return OK;
      return { status: h.status, until: h.until ?? null, reason: h.reason ?? (h.status === "dead" ? "rejected" : "rate_limit"), ...(h.quota ? { quota: true } : {}) };
    },
    pick: (now, o): ConnPick => {
      const skipped = (e: ConnEntry) => !!e.paused || (!!o?.skipSame && fp(e) === fp(o.skipSame) && e.baseUrl === o.skipSame.baseUrl) || !!o?.avoid?.includes(e.id);
      const usable = (e: ConnEntry) => !skipped(e) && p.health(e, now).status === "ok";
      const cur = o?.fromTop ? undefined : p.entries.find((e) => e.id === p.current);
      const exhausted = (e: ConnEntry) => p.health(e, now).status === "exhausted";
      const entry = (cur && usable(cur) ? cur : p.entries.find(usable)) ?? (o?.tryExhausted ? p.entries.find(exhausted) : undefined) ?? null;
      if (entry) return { entry, failedOver: entry !== p.entries[0], waitUntil: null, allUnusable: false };
      const untils = p.entries.map((e) => p.health(e, now).until).filter((u): u is string => !!u).sort();
      return { entry: null, failedOver: true, waitUntil: untils[0] ?? null, allUnusable: true };
    },
    mark: (e, failure, now) => {
      const was = p.health(e, now).status; // as nextHealth: a dead entry stays as it is, a limited one can still turn out dead
      if (was === "dead" || (was === "exhausted" && (failure.kind === "rate_limit" || failure.kind === "server"))) return null;
      p.marks.push({ id: e.id, failure });
      const limit: { resetsAt?: string; retryDelayMs?: number } | null = failure.kind === "rate_limit" ? failure : failure.kind === "server" ? {} : null;
      const until = limit ? limit.resetsAt ?? new Date(now.getTime() + (limit.retryDelayMs ?? 300_000)).toISOString() : undefined;
      p.health_.set(e.id, { fp: fp(e), status: limit ? "exhausted" : "dead", ...(until ? { until } : {}), ...(failure.kind === "billing" ? { reason: "billing" as const } : {}), ...(failure.kind === "rate_limit" && failure.quota ? { quota: true as const } : {}) });
      return { fp: fp(e), status: limit ? "exhausted" : "dead", strikes: 1, at: now.toISOString(), ...(until ? { until } : {}) };
    },
    result: (e, outcome, now, owner) => {
      p.results.push({ id: e.id, ok: outcome.ok });
      p.fresh.delete(e.id);
      // as recordResult: a call that went through clears the mark, and that of every entry with the same token and base URL
      const sameRoute = (id: string) => p.entries.some((x) => x.id === id && fp(x) === fp(e) && x.baseUrl === e.baseUrl);
      const held = (h: { quota?: true; until?: string }) => !owner && !!h.quota && Date.parse(h.until!) > now.getTime();
      if (outcome.ok) for (const [id, h] of p.health_) if ((id === e.id || (h.fp === fp(e) && sameRoute(id))) && !held(h)) p.health_.delete(id);
    },
    setCurrent: (id) => void (p.current = id),
    resume: (e) => void (p.entries = p.entries.map((x) => (x.id === e.id ? (({ paused: _, ...rest }) => rest)(x) : x))),
    tested: (e) => !p.fresh.has(e.id),
    env: (base: Env, e: ConnEntry) => ({ ...p.bare(base), ...(e.kind === "token" ? { ANTHROPIC_BASE_URL: e.baseUrl, ANTHROPIC_AUTH_TOKEN: e.token } : {}) }),
    bare: (base) => Object.fromEntries(Object.entries(base).filter(([k]) => !["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"].includes(k))),
    cloudRouted: (base) => !!base.CLAUDE_CODE_USE_BEDROCK,
    settingsEnv: () => p.settings,
    expiry: () => [],
    fp,
  };
  return p;
}

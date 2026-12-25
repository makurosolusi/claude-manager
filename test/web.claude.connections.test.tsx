import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConnEntryView, ConnectionsView, ConnSwitchEvent } from "../src/claude/connections.types.ts";
import { ConnectionBanners } from "../src/web/components/claude.connection.tsx";
import { ConnectionRow, priceText, type ConnRowFacts, type RowDrag } from "../src/web/components/claude.connections.row.tsx";
import { applyDetect, ConnectionFormDialog, retype, wireOf } from "../src/web/components/claude.connections.form.tsx";
import { bodyOf, clock, testText, expiryText, hostOf, inputsOf, lastCallText, nudge, reorder, stateChip, quotaText, centralText,urlProblem, usedByText } from "../src/web/lib/claude.connection.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { movedText, switchText } from "../src/web/lib/claude.connection.history.ts";

// test-only fixtures; the token below must never appear in any output
const SECRET = "sk-test-SECRET-token-value-1234567890";
type RowEntry = ConnEntryView & ConnRowFacts;
const entry = (o: Partial<RowEntry> = {}): RowEntry => ({
  id: "a", name: "Proxy A", kind: "token", baseUrl: "https://proxy.example.test/v1", fingerprint: "…7890·1a2b3c4d", tokenSetAt: "2026-12-01T00:00:00Z",
  expiresOn: null, api: "anthropic", models: null, expiresInDays: null, connected: null, lastOk: null, lastError: null, expiredAt: null, health: { status: "ok", until: null, reason: null }, usedBy: { host: false, managers: [], workers: [] }, quota: "unknown", duplicateOf: null, ...o,
});
const view = (entries: ConnEntryView[], o: Partial<ConnectionsView> = {}): ConnectionsView => ({
  mode: "auto", preferred: null, setAt: null, source: null, entries, usedByKnown: true, active: entries[0]?.id ?? null, allUnusable: false, expiry: [], etag: "e1", envApiKey: false, settingsEnv: [], ...o,
});
const noop = () => {};
const drag: RowDrag = { dragging: null, over: null, onStart: noop, onOver: noop, onDrop: noop, onEnd: noop };
const row = (e: RowEntry, o: { canWrite?: boolean; manual?: boolean; preferred?: boolean; index?: number; count?: number; active?: boolean; known?: boolean; lastActive?: boolean } = {}) =>
  renderToStaticMarkup(createElement(ConnectionRow, {
    e, usedByKnown: o.known ?? true, index: o.index ?? 0, count: o.count ?? 2, active: o.active ?? false, manual: o.manual ?? false, preferred: o.preferred ?? false, canWrite: o.canWrite ?? true, busy: false,
    drag, testNote: null, onMove: noop, onPrefer: noop, onEdit: noop, onRemove: noop, onTest: noop, onSwitch: noop, onDedupe: noop, onPause: noop, lastActive: o.lastActive ?? false,
  }));

describe("connection row", () => {
  test("shows the last real call: when, ok or failed, and the error kind (the newer of the two)", () => {
    const ok = "2026-12-14T12:00:00Z", bad = "2026-12-14T11:00:00Z";
    expect(lastCallText(entry())).toBe("Last real call: none yet");
    expect(row(entry({ lastOk: ok, lastError: { class: "rate_limit", at: bad } }))).toContain(`Last real call: ok at ${clock(ok)}`);
    expect(row(entry({ lastOk: bad, lastError: { class: "rate_limit", at: ok } }))).toContain(`Last real call: failed (rate_limit) at ${clock(ok)}`);
  });

  test("a paused entry shows the Paused chip and Resume; an active one Pause", () => {
    const paused = row(entry({ paused: true }));
    expect(paused).toContain(">Paused<");
    expect(paused).toContain(">Resume</button>");
    expect(paused).toContain(">Switch now</button>");
    expect(row(entry())).toContain(">Pause</button>");
    const single = row(entry(), { lastActive: true, count: 1 });
    expect(single).not.toContain(">Pause</button>");
    expect(single).not.toContain("The only active connection can");
    expect(row(entry({ paused: true }), { manual: true })).not.toContain(">Prefer</button>");
    expect(row(entry(), { manual: true })).toContain(">Prefer</button>");
    expect(row(entry(), { lastActive: true })).toContain("The only active connection can");
  });

  test("a paused row is shaded, dimmed and quiet, with Resume first and filled", () => {
    const o = { paused: true as const, api: "openai" as const, vision: false, expiresOn: "2026-12-14", expiresInDays: 2, health: { status: "dead" as const, until: null, reason: "billing" as const } };
    const out = row(entry(o), { manual: true });
    expect(out).toMatch(/<li[^>]*class="[^"]*bg-muted\/70/);
    expect(out).toContain("opacity-85");
    expect(out).toContain("lucide-pause");
    expect(out).not.toMatch(/text-tone-(info|warning|danger)-fg/);
    expect(out).toContain("Top up the balance");
    const first = out.slice(out.indexOf('<div class="flex flex-wrap gap-1.5">')).match(/<button[^>]*>/)![0];
    expect(first).toContain('aria-label="Resume Proxy A"');
    expect(first).toContain('data-variant="default"');
    expect(out.match(/data-variant="default"/g)).toHaveLength(1);
    expect(out.match(/<button[^>]*opacity-85/)).toBeNull();
  });

  test("a row that is not paused keeps its look and button order", () => {
    const out = row(entry({ api: "openai", vision: false, expiresOn: "2026-12-14", expiresInDays: 2, health: { status: "dead", until: null, reason: "billing" } }));
    expect(out).not.toContain("bg-muted/70");
    expect(out).not.toContain("opacity-85");
    expect(out).not.toContain("lucide-pause");
    expect(out).not.toContain('data-variant="default"');
    expect(out).toContain("text-tone-warning-fg");
    expect(out).toContain("text-tone-danger-fg");
    expect(out.indexOf(">Test</button>")).toBeLessThan(out.indexOf(">Pause</button>"));
  });

  test("an exhausted token entry offers Recheck; a duplicate names its original with Merge and Replace (owner only)", () => {
    const ex = row(entry({ health: { status: "exhausted", until: "2026-12-14T20:55:00Z", reason: "rate_limit" } }));
    expect(ex).toContain(">Recheck</button>");
    expect(ex).not.toContain(">Test</button>");
    const dup = row(entry({ id: "b", name: "dua", duplicateOf: { id: "a", name: "Default" } }));
    expect(dup).toContain("Duplicate of Default: the same token.");
    expect(dup).toContain("Merge into Default");
    expect(dup).toContain("Replace Default");
    const ro = row(entry({ id: "b", name: "dua", duplicateOf: { id: "a", name: "Default" } }), { canWrite: false });
    expect(ro).toContain("Duplicate of Default");
    expect(ro).not.toContain("Merge into");
    expect(dup + ex).not.toContain(SECRET);
  });

  test("shows name, host, state and used by; no fingerprint, no unknown quota, never a token", () => {
    const out = row(entry({ usedBy: { host: true, managers: [{ id: "m1", name: "Max" }], workers: [{ id: "w1", name: "Dev", managerId: "m1" }] } }), { active: true });
    expect(out).toContain("Proxy A");
    expect(out).toContain("proxy.example.test");
    expect(out).not.toContain("…7890·1a2b3c4d");
    expect(out).toContain("Active");
    expect(out).toContain("Used by: new chats on this host, manager Max, helper Dev");
    expect(out).not.toContain("Quota");
    expect(out).not.toContain(SECRET);
  });

  test("capability badge: Reads images, No images in red, and nothing while unknown", () => {
    const yes = row(entry({ vision: true }));
    expect(yes).toContain("Reads images");
    expect(yes).not.toContain("No images");
    const no = row(entry({ vision: false }));
    expect(no).toContain("No images");
    expect(no).toContain("text-tone-danger-fg");
    expect(no).not.toContain("Reads images");
    const unknown = row(entry({ vision: null }));
    expect(unknown).not.toContain("Reads images");
    expect(unknown).not.toContain("No images");
    expect(row(entry())).not.toContain("Reads images"); // absent = unknown
  });

  test("quota: a row line once read, and an empty one says so instead of the claimed time", () => {
    const quota = { usedPct: 82, left: 720_000, limit: 4_000_000, at: "2026-12-25T07:05:00.000Z" };
    const health = { status: "exhausted" as const, until: "2026-12-25T08:00:00.000Z", reason: "rate_limit" as const, quota: true as const };
    const now = Date.parse(quota.at);
    const later = now + 3 * 86_400_000;
    expect(quotaText(entry({ quota }), now)).toBe(`Quota: 82% used, 720k left (${clock(quota.at)})`);
    // an idle connection is not asked again: an older reading says its day
    const day = (locale?: string) => new Date(quota.at).toLocaleDateString(locale, { day: "numeric", month: "short" });
    expect(quotaText(entry({ quota }), later)).toBe(`Quota: 82% used, 720k left (${day()}, ${clock(quota.at)})`);
    expect(quotaText(entry())).toBeNull();
    expect(stateChip(entry({ quota, health }), false).text).toBe("Quota used up");
    expect(stateChip(entry({ health }), false).text).toBe(`Exhausted until ${clock(health.until)}`);
    setCurrentLang("id");
    try {
      expect(quotaText(entry({ quota }), later)).toBe(`Kuota: 82% terpakai, sisa 720 rb (${day("id-ID")}, ${clock(quota.at)})`);
      expect(stateChip(entry({ quota, health }), false).text).toBe("Kuota habis");
    } finally {
      setCurrentLang("en");
    }
  });

  test("central account: a quiet line only when known", () => {
    expect(centralText(entry())).toBeNull();
    expect(row(entry())).not.toContain("Central account");
    expect(row(entry({ central: { fiveHour: 82, sevenDay: 40 } }))).toContain("Central account: 5 h 82%, 7 d 40%");
    setCurrentLang("id");
    try {
      expect(centralText(entry({ central: { sevenDay: 40 } }))).toBe("Akun pusat: 7 hari 40%");
    } finally {
      setCurrentLang("en");
    }
  });

  test("estimated price line for a mapped non-Claude model; none when null or unknown; OpenAI and model badges stay", () => {
    expect(priceText({ input: 1.25, output: 10 })).toBe("≈ $1.25 / $10 per 1M tokens (estimate)");
    expect(priceText({ input: 0.28, output: 0.42 })).toBe("≈ $0.28 / $0.42 per 1M tokens (estimate)");
    expect(priceText({ input: 0.05, output: 0.4 })).toBe("≈ $0.05 / $0.4 per 1M tokens (estimate)");
    const priced = row(entry({ api: "openai", models: { opus: "gpt-6.2-sol", sonnet: "gpt-5.5" }, vision: false, price: { input: 1.25, output: 10 } }));
    expect(priced).toContain("≈ $1.25 / $10 per 1M tokens (estimate)");
    expect(priced).toContain(">OpenAI</span>");
    expect(priced).toContain("Models: opus → gpt-6.2-sol · sonnet → gpt-5.5 · haiku → same name");
    expect(priced).toContain("No images");
    expect(row(entry({ price: null }))).not.toContain("per 1M tokens");
    expect(row(entry())).not.toContain("per 1M tokens");
  });

  test("Used by is unknown, not empty, while the host is stopped", () => {
    expect(row(entry(), { known: false })).toContain("Used by: unknown (host stopped)");
    expect(row(entry())).toContain("Used by: Not used right now");
  });

  test("a server-failure exhausted mark says the servers fail and it retries by itself", () => {
    expect(stateChip(entry({ health: { status: "exhausted", until: "2026-12-12T18:30:00Z", reason: "server" } }), false)).toEqual({ tone: "warning", text: "Claude servers failing; retrying by itself" });
  });

  test("no balance left: the row says so, when it failed, and that a top-up is enough", () => {
    const at = "2026-12-23T09:38:29Z";
    const e = entry({ health: { status: "dead", until: null, reason: "billing" }, lastOk: "2026-12-23T09:35:00Z", lastError: { class: "billing", at } });
    expect(stateChip(e, false)).toEqual({ tone: "danger", text: "No balance left" });
    const out = row(e);
    expect(out).toContain(`Last real call: failed (no balance) at ${clock(at)}`);
    expect(out).toContain("Top up the balance; it is checked again by itself.");
    expect(out).not.toContain("Replace it here");
  });

  test("states: exhausted until HH:MM, expired-rejected with the fix hint, OK", () => {
    const until = "2026-12-12T18:30:00Z";
    expect(stateChip(entry({ health: { status: "exhausted", until, reason: "rate_limit" } }), false)).toEqual({ tone: "warning", text: `Exhausted until ${clock(until)}` });
    expect(clock(until)).toMatch(/\d{1,2}:\d{2}/);
    const dead = row(entry({ health: { status: "dead", until: null, reason: "rejected" } }));
    expect(dead).toContain("Expired or rejected");
    expect(dead).toContain("Replace it here");
    expect(stateChip(entry(), false)).toEqual({ tone: "neutral", text: "OK" });
  });

  test("expiry warns from 3 days before and after, not earlier", () => {
    expect(expiryText(entry())).toBeNull();
    expect(expiryText(entry({ expiresOn: "2026-12-30", expiresInDays: 18 }))).toMatchObject({ warn: false });
    expect(expiryText(entry({ expiresOn: "2026-12-15", expiresInDays: 3 }))).toMatchObject({ warn: true, text: "Expires 2026-12-15 (in 3 days)" });
    expect(expiryText(entry({ expiresOn: "2026-12-10", expiresInDays: -2 }))).toMatchObject({ warn: true });
    expect(row(entry({ expiresOn: "2026-12-14", expiresInDays: 2 }))).toContain("text-tone-warning-fg");
  });

  test("actions follow the mode and the viewer: Prefer only in manual, nothing when read-only, Up/Down ends disabled", () => {
    expect(row(entry())).not.toContain(">Prefer<");
    expect(row(entry(), { manual: true })).toContain(">Prefer<");
    expect(row(entry(), { manual: true, preferred: true })).toContain("Preferred");
    const ro = row(entry(), { canWrite: false });
    expect(ro).not.toContain("Replace token");
    expect(ro).not.toContain("Remove");
    expect(ro).not.toContain('draggable="true"');
    expect(row(entry())).toContain('draggable="true"');
    expect(row(entry(), { index: 0 })).toMatch(/<button[^>]*disabled[^>]*aria-label="Move Proxy A up"|aria-label="Move Proxy A up"[^>]*disabled/);
    expect(row(entry())).toContain("Replace token");
  });
});

describe("honest state chips and test text", () => {
  test("Connected only after a real success; failing names the class; no call yet is not green", () => {
    expect(stateChip(entry({ connected: true, lastOk: "2026-12-12T10:00:00Z" }), true)).toEqual({ tone: "success", text: "Connected" });
    expect(stateChip(entry({ connected: false, lastError: { class: "auth", at: "2026-12-12T10:00:00Z" } }), true)).toEqual({ tone: "danger", text: "Failing: auth" });
    expect(stateChip(entry(), true)).toEqual({ tone: "info", text: "Active, no call yet" });
    expect(stateChip(entry({ connected: true }), false)).toEqual({ tone: "neutral", text: "OK" });
  });
  test("a rejected token shows when it expired", () => {
    const at = "2026-12-12T09:15:00Z";
    expect(stateChip(entry({ health: { status: "dead", until: null, reason: "rejected" }, expiredAt: at }), false)).toEqual({ tone: "danger", text: `Expired at ${clock(at)}` });
  });
  test("Test result shows fingerprint, latency and error class", () => {
    expect(testText({ ok: true, message: "Works", fp: "…7890·1a2b3c4d", latencyMs: 120, errorClass: null })).toBe("Works (…7890·1a2b3c4d, 120 ms)");
    expect(testText({ ok: false, message: "Rejected", fp: null, latencyMs: 80, errorClass: "auth" })).toBe("auth: Rejected (80 ms)");
  });
});

describe("reorder", () => {
  const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
  test("drag before and after a target; unchanged returns the same array", () => {
    expect(reorder(list, "c", "a", "before").map((e) => e.id)).toEqual(["c", "a", "b"]);
    expect(reorder(list, "a", "c", "after").map((e) => e.id)).toEqual(["b", "c", "a"]);
    expect(reorder(list, "a", "b", "before")).toBe(list);
    expect(reorder(list, "a", "a", "after")).toBe(list);
    expect(reorder(list, "zz", "a", "before")).toBe(list);
  });
  test("Up/Down buttons step one place and stop at the ends", () => {
    expect(nudge(list, "b", -1).map((e) => e.id)).toEqual(["b", "a", "c"]);
    expect(nudge(list, "b", 1).map((e) => e.id)).toEqual(["a", "c", "b"]);
    expect(nudge(list, "a", -1)).toBe(list);
    expect(nudge(list, "c", 1)).toBe(list);
  });
});

describe("saving", () => {
  test("the PUT body carries ids and fields but never a token, so saved tokens are kept", () => {
    const v = view([entry({ expiresOn: "2026-12-30" }), entry({ id: "b", name: "B", kind: "login", baseUrl: null, fingerprint: null })], { mode: "manual", preferred: "b" });
    const body = bodyOf(v);
    expect(body).toEqual({
      mode: "manual", preferred: "b",
      entries: [{ id: "a", name: "Proxy A", kind: "token", baseUrl: "https://proxy.example.test/v1", expiresOn: "2026-12-30" }, { id: "b", name: "B", kind: "login" }],
    });
    expect(JSON.stringify(body)).not.toContain("token\":");
    expect(inputsOf(v)).toHaveLength(2);
    expect(bodyOf(view([entry()]), { mode: "auto", preferred: "a" })).not.toHaveProperty("preferred");
  });

  test("helpers: host, used-by default, URL problems", () => {
    expect(hostOf("https://p.example.test:8443/x")).toBe("p.example.test:8443");
    expect(hostOf(null)).toBe("Claude login");
    expect(usedByText(entry())).toBe("Not used right now");
    expect(urlProblem("http://proxy.example.test")).toContain("https");
    expect(urlProblem("")).toBeNull();
    expect(urlProblem("http://localhost:8080")).toBeNull();
  });
});

describe("form dialog and banners", () => {
  const form = (e: ConnEntryView | null) => renderToStaticMarkup(createElement(ConnectionFormDialog, { open: true, entry: e, busy: false, onCancel: noop, onSave: noop }));
  test("the token field is a password input and never prefilled, also when editing", () => {
    const out = form(entry());
    expect(out).toContain('type="password"');
    expect(out).toContain("leave empty to keep");
    expect(out).toMatch(/type="password"[^>]*value=""/);
    expect(form(null)).toContain("Add a connection");
  });

  test("both API types show the three model fields; anthropic ones offer Claude's name (no mapping) and no translator note", () => {
    const a = form(entry());
    for (const t of ["API type", "Model for heavy work", "Model for light work", "no mapping", "local gateway"]) expect(a).toContain(t);
    expect(a).not.toContain("built-in translator");
    const am = form(entry({ models: { opus: "glm-5" } }));
    expect(am).toContain('value="glm-5"');
    const o = form(entry({ api: "openai", models: { opus: "gpt-6.2-sol", sonnet: "gpt-5.5", haiku: "gpt-5.4-mini" } }));
    for (const t of ["Model for heavy work", "Model for normal work", "Model for light work", "gpt-6.2-sol", "gpt-5.4-mini", "built-in translator"]) expect(o).toContain(t);
    expect(o).not.toContain("no mapping");
  });

  test("detection fills the API and the tiers the owner has not set; the owner's picks stay; the save sends api and models", () => {
    const r = { api: "openai" as const, baseUrl: "https://p.example.test/v1", models: ["m1", "m2"], suggested: { opus: "m1", sonnet: "m2", haiku: "m2" }, message: "ok" };
    expect(applyDetect(r, { api: "anthropic", models: {} })).toEqual({ api: "openai", baseUrl: "https://p.example.test/v1", models: r.suggested });
    expect(applyDetect(r, { api: "openai", models: { haiku: "mine" } }).models).toEqual({ opus: "m1", sonnet: "m2", haiku: "mine" });
    // The type flips (a new base URL): the other type's picks are dropped, in both directions.
    expect(applyDetect(r, { api: "anthropic", models: { haiku: "glm-4.5-air" } }).models).toEqual(r.suggested);
    const z = { api: "anthropic" as const, baseUrl: "https://z.example.test/api/anthropic", models: ["glm-5"], suggested: {}, message: "ok" };
    expect(applyDetect(z, { api: "openai", models: { opus: "gpt-5.5" } })).toEqual({ api: "anthropic", baseUrl: z.baseUrl, models: {} });
    expect(applyDetect({ ...z, api: null }, { api: "openai", models: { opus: "gpt-5.5" } }).models).toEqual({ opus: "gpt-5.5" });
    expect(applyDetect({ ...r, api: null, suggested: {} }, { api: "anthropic", models: {} })).toMatchObject({ api: "anthropic", baseUrl: null });
    expect(wireOf("openai", { opus: "m1", sonnet: "" })).toEqual({ api: "openai", models: { opus: "m1" } });
    expect(wireOf("anthropic", { opus: "m1", haiku: "" })).toEqual({ api: "anthropic", models: { opus: "m1" } });
    expect(wireOf("anthropic", { opus: "", sonnet: "" })).toEqual({ api: "anthropic", models: null });
    const a = { api: "anthropic" as const, baseUrl: "https://z.example.test/api/anthropic", models: ["glm-5"], suggested: {}, message: "ok" };
    expect(applyDetect(a, { api: "anthropic", models: {} })).toEqual({ api: "anthropic", baseUrl: a.baseUrl, models: {} });
    expect(applyDetect(a, { api: "anthropic", models: { opus: "glm-5" } }).models).toEqual({ opus: "glm-5" });
  });

  test("changing the API type drops the picks; only that type's detected names come back, so GPT names never reach an Anthropic save", () => {
    const o = { api: "openai" as const, baseUrl: "https://p.example.test/v1", models: ["gpt-5.5", "gpt-5.4-mini"], suggested: { opus: "gpt-5.5", haiku: "gpt-5.4-mini" }, message: "ok" };
    const toA = retype("anthropic", o);
    expect(toA).toEqual({ models: {}, options: [] });
    expect(wireOf("anthropic", toA.models)).toEqual({ api: "anthropic", models: null });
    expect(retype("openai", o)).toEqual({ models: o.suggested, options: o.models });
    expect(retype("openai", null)).toEqual({ models: {}, options: [] });
    const a = { ...o, api: "anthropic" as const, models: ["glm-5"], suggested: {} };
    expect(retype("anthropic", a)).toEqual({ models: {}, options: ["glm-5"] });
    expect(retype("openai", a)).toEqual({ models: {}, options: [] });
  });

  test("the row shows an OpenAI badge for openai only and the tier map whenever one is saved", () => {
    const o = row(entry({ api: "openai", models: { opus: "gpt-6.2-sol" } }));
    expect(o).toContain("OpenAI");
    expect(o).toContain("opus → gpt-6.2-sol");
    expect(row(entry())).not.toContain("OpenAI");
    expect(row(entry())).not.toContain("Models:");
    const a = row(entry({ models: { opus: "glm-5" } }));
    expect(a).toContain("opus → glm-5");
    expect(a).not.toContain("OpenAI");
  });

  test("banner for all exhausted and for a settings env override with Move to Connections", () => {
    const v = view([entry()], { allUnusable: true, active: null, settingsEnv: [{ scope: "user", path: "/h/.claude/settings.json", names: ["ANTHROPIC_AUTH_TOKEN"] }] });
    const out = renderToStaticMarkup(createElement(ConnectionBanners, { view: v, canWrite: true, busy: false, onMove: noop }));
    expect(out).toContain("Every connection is exhausted or rejected");
    expect(out).toContain("ANTHROPIC_AUTH_TOKEN");
    expect(out).toContain("Move to Connections");
    expect(out).not.toContain("/h/.claude");
    const host = renderToStaticMarkup(createElement(ConnectionBanners, { view: view([entry()]), canWrite: true, busy: false, onMove: noop, hostEnv: [{ name: "ANTHROPIC_AUTH_TOKEN", fp: "…7890·1a2b3c4d", baseUrlHost: "p.example.test" }], onAddHostEnv: noop }));
    expect(host).toContain("signed in with a sign-in key from this computer&#x27;s settings (for p.example.test)");
    expect(host).not.toContain("7890");
    expect(host).toContain("Use this computer&#x27;s key");
    expect(host).not.toContain("sk-");
    const quiet = renderToStaticMarkup(createElement(ConnectionBanners, { view: view([entry()]), canWrite: false, busy: false, onMove: noop }));
    expect(quiet).toBe("");
  });
});

describe("failover history text", () => {
  const ev = (o: Partial<ConnSwitchEvent> = {}): ConnSwitchEvent => ({
    at: "2026-12-12T10:00:00Z", host: "mac", from: { id: "a", name: "A", fp: "…7890·1a2b3c4d" }, to: { id: "b", name: "B", fp: "…wxyz·5e6f7a8b" }, cause: "429", managers: ["m1", "m2"], workers: 3, kind: "switch", ...o,
  });
  test("from → to by name and fingerprint, and who moved", () => {
    expect(switchText(ev())).toBe("Switched: A …7890·1a2b3c4d → B …wxyz·5e6f7a8b");
    expect(movedText(ev())).toBe("2 managers, 3 workers moved");
    expect(movedText(ev({ managers: [], workers: ["w1"] }))).toBe("1 worker moved");
    expect(movedText(ev({ managers: [], workers: 0 }))).toBe("");
    expect(switchText(ev({ kind: "all-exhausted", to: null }))).toBe("All exhausted: A …7890·1a2b3c4d → none");
    expect(switchText(ev({ cause: "refused", to: null }))).toBe("Request refused: A …7890·1a2b3c4d → none");
  });
});

describe("import-host-env request", () => {
  test("sends a JSON body of {} with If-Match, as the write guard needs", async () => {
    const real = globalThis.fetch;
    const seen: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      seen.push({ url, init });
      return Response.json(url === "/api/session" ? { token: "t" } : {});
    }) as typeof fetch;
    try {
      const { importHostEnv } = await import("../src/web/lib/claude.connection.ts");
      const { resetSession } = await import("../src/web/lib/api.write.ts");
      resetSession();
      await importHostEnv("e1");
      const post = seen.find((r) => r.url.endsWith("/import-host-env"))!;
      expect(post.init.body).toBe("{}");
      expect((post.init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
      expect((post.init.headers as Record<string, string>)["If-Match"]).toBe("e1");
    } finally {
      globalThis.fetch = real;
    }
  });
});

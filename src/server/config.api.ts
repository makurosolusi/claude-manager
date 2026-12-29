import type { Database } from "bun:sqlite";
import { assertEtag, configEtag } from "../config/config.apply.ts";
import { configPath, loadConfig } from "../config/config.store.ts";
import { readText } from "../install/install.target.ts";
import type { ConfigChange, SettingRow } from "../control/config.change.ts";
import type { Setting } from "../control/config.settings.ts";
import type { Caller } from "../control/control.caller.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { isPrivacy, maskPaths } from "./privacy.state.ts";
import { checkWrite, isTunnelRequest } from "./write.guard.ts";

// GET /api/config -> every setting of the table in src/control/config.settings.ts with its value (works read-only).
// PUT /api/config { key, value } or { key, reset: true }, with If-Match: one plain key of config.json, from this computer only.

export const CONFIG_API_PATH = "/api/config";
const FORBIDDEN = 403;
const OWN_ENDPOINT_KEY = "claudePath";
const OWNER_PAGE: Caller = { agent: false, id: null, by: "dashboard" };
const TUNNEL_PAGE: Caller = { agent: false, id: null, by: "dashboard (tunnel)" };

/** Why a row cannot be changed from this page: its value holds a path or program ("path", value hidden), privacy mode hides it ("privacy"), or only the computer running claude-manager may change it ("this-computer"). Absent: changeable. */
export type RowLock = "path" | "privacy" | "this-computer";
/** Where a request comes from: this computer, the owner's ssh tunnel, or anything else (phone, LAN, proxy). */
type Where = "local" | "tunnel" | "other";

/** One setting as the page may show it. `hidden`: its value can hold a path or program and the request is not from this computer, or privacy mode is on (value and default are then null). */
export interface ConfigRowView extends SettingRow {
  values?: readonly string[];
  range?: readonly [number, number];
  nullable: boolean;
  /** Written by its own section (budget, tiers, sessions), not by PUT /api/config. */
  op: boolean;
  /** Only the owner sets it, never an agent (the server refuses agent, MCP and CLAUDECODE callers). */
  ownerOnly: boolean;
  hidden: boolean;
  lock?: RowLock;
}
export interface ConfigView { settings: ConfigRowView[]; etag: string; local: boolean }
export interface ConfigPutResult extends ConfigView { change: ConfigChange }

// Loaded on first use: config.settings.ts imports dashboard.api.ts (the default port), which imports this module through api.routes.ts.
const control = () => Promise.all([import("../control/config.change.ts"), import("../control/config.settings.ts")]);

/**
 * `https://host/…`, `ssh://…`: an address on the network, not a place on this computer. Two letters or more, so `C://` stays a
 * drive; a scheme with "file" in it (`file://`, `git+file://`) or a `file` host (`vscode://file/…`) names a local file, so it stays a path.
 */
const NETWORK_URL = /^(?![^:]*file)[a-z][a-z\d+.-]+:\/\/(?!file(?:[/:]|$))/i;
/** True when a value (or a list entry) names a place on this computer: `/abs`, `~/x`, `a/b`, `C:\x`, `file://…`; never a network URL. */
export const holdsPath = (v: unknown): boolean =>
  typeof v === "string" ? /[/\\]/.test(v) && !NETWORK_URL.test(v) : Array.isArray(v) && v.some(holdsPath);
const maskDeep = (v: unknown): unknown => (typeof v === "string" ? maskPaths(v) : Array.isArray(v) ? v.map(maskDeep) : v);

// Keys that name a program: their value is hidden away from this computer and in privacy mode, whatever it holds now.
const PROGRAM_KEYS: ReadonlySet<string> = new Set(["notifyCommand", "claudePath", "telegram.screenshotDirs"]);
// Keys only the computer running claude-manager changes: they pick a program, open the dashboard to the network or decide who types
// into a terminal. The ssh tunnel is the owner's own, but not a reason to let it change these.
const COMPUTER_ONLY: ReadonlySet<string> = new Set([...PROGRAM_KEYS, "dashboardHost", "dashboardPort", "allowedHosts", "allowedOrigins", "terminalInput", "feedbackUrl"]);

const whereOf = (req: Request | undefined, url: URL, port?: number): Where =>
  isLocal(req, url, port) ? "local" : req && isTunnelRequest(req) ? "tunnel" : "other";
// A key that can loosen protection also stays on this computer: the tunnel page cannot give the terminal "yes" it needs.
const mayChange = (where: Where, key: string, loosening: ReadonlySet<string>): boolean =>
  where === "local" || (where === "tunnel" && !COMPUTER_ONLY.has(key) && !loosening.has(key));

function rowView(s: Setting, row: SettingRow, where: Where, loosening: ReadonlySet<string>): ConfigRowView {
  const holds = PROGRAM_KEYS.has(s.key) || holdsPath(row.value) || holdsPath(row.default);
  const hidden = holds && (where !== "local" || isPrivacy());
  const lock: RowLock | undefined = hidden ? (where !== "local" ? "path" : "privacy") : mayChange(where, s.key, loosening) ? undefined : "this-computer";
  const show = (v: unknown) => (hidden ? null : isPrivacy() ? maskDeep(v) : v);
  return {
    ...row, value: show(row.value), default: show(row.default),
    ...(s.values ? { values: s.values } : {}), ...(s.range ? { range: s.range } : {}),
    nullable: s.nullable === true, op: s.op !== undefined, ownerOnly: s.ownerOnly !== undefined, hidden, ...(lock ? { lock } : {}),
  };
}

/**
 * Stage B: the setting is gone, but a page loaded before that reads this row to know who writes the live words; without it, it would
 * use the browser's own recogniser, which may send the sound away. Delete once src/web/lib/live.options.ts stops looking for it.
 */
export const LIVE_HERE_ROW: ConfigRowView = {
  key: "speech.live", value: "local", default: "local", type: "text", allowed: "local", summary: "This computer writes your words while you speak", applies: "now",
  nullable: false, op: true, ownerOnly: true, hidden: false,
};

async function view(where: Where): Promise<ConfigView> {
  const [config, text, [{ settingRow, LOOSENING_KEYS }, { SETTINGS }]] = await Promise.all([loadConfig(), readText(configPath()), control()]);
  return { settings: [...SETTINGS.map((s) => rowView(s, settingRow(s, config), where, LOOSENING_KEYS)), LIVE_HERE_ROW], etag: configEtag(text), local: where === "local" };
}

const isWrite = (method: string, p: string) => method === "PUT" && trim(p) === CONFIG_API_PATH;

export const configModule: ApiModule = {
  matches: (p) => trim(p) === CONFIG_API_PATH,
  isWrite,
  read: (_db, url, req, _session, port) => view(whereOf(req, url, port)).then((v) => Response.json(v, { headers: { "Cache-Control": "no-store" } }), (err) => errorResponse(err, `GET ${CONFIG_API_PATH}`)),
  async write(req, db: Database, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
    if (!checked.ok) return checked.res;
    // checkWrite also admits a paired phone's origin; some of these settings pick a program or an address.
    const where = whereOf(req, new URL(req.url), port);
    if (where === "other") return Response.json({ error: "Change settings on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
    const caller = callerOfRequest(req) ?? (where === "tunnel" ? TUNNEL_PAGE : OWNER_PAGE);
    if (caller.agent) return fail(FORBIDDEN, "An agent may not change settings through the dashboard; use `claude-manager config set` so the change is audited");
    const body = checked.body as { key?: unknown; value?: unknown; reset?: unknown } | null;
    if (typeof body?.key !== "string") return fail(STATUS.badRequest, "body must be { key, value } or { key, reset: true }");
    const [{ changeSetting, LOOSENING_KEYS }, { findSetting, goneSetting }] = await control();
    const s = findSetting(body.key);
    if (!s) return fail(STATUS.notFound, goneSetting(body.key) ?? `no setting "${body.key}"`);
    // Owner-only keys (logDetail) pass the checks above; claudePath has its own endpoint and section.
    if (s.op || s.key === OWN_ENDPOINT_KEY) return fail(STATUS.conflict, `${s.key} is changed in its own section of Settings, not here`);
    if (!mayChange(where, s.key, LOOSENING_KEYS)) return Response.json({ error: `${s.key} is changed on the computer that runs claude-manager, not through a tunnel (it picks a program, opens the dashboard to the network or can loosen protection)`, code: "local-only" }, { status: FORBIDDEN });
    const reset = body.reset === true;
    if (!reset && !("value" in body)) return fail(STATUS.badRequest, `${s.key}: send { value } or { reset: true }`);
    const ifMatch = req.headers.get("if-match");
    if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
    try {
      await assertEtag(ifMatch); // 412 before the value is looked at
      const change = await changeSetting(s.key, reset ? null : { value: body.value }, { db, caller, dryRun: false, expectedEtag: ifMatch });
      return Response.json({ ...(await view(where)), change } satisfies ConfigPutResult, { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      return errorResponse(err, `PUT ${CONFIG_API_PATH} ${s.key}`);
    }
  },
};

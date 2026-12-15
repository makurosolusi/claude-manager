import { randomBytes } from "node:crypto";
import { CliError } from "../cli.error.ts";
import { readIndex } from "../secrets/secrets.index.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";
import { ADMIN_TOKEN_NAME, DEVICE_MAP_NAME, DEVICE_TOKEN_NAME } from "./feedback.types.ts";
import type { DeviceTokensAdded, GeneratedTokens } from "./feedback.view.types.ts";
import { readVaultValue } from "./feedback.vault.ts";

// Making, checking and storing feedback tokens. No function here logs a token or puts one in an error message.

/** 32 random bytes: 43 base64url characters, far above the server's 16-character minimum. */
export const TOKEN_BYTES = 32;
/** Device names as feedback-server/src/config.ts accepts them. */
const DEVICE_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
const DEVICE_NAME_MAX = 40;
/** A pasted token: the server's minimum (MIN_TOKEN_LENGTH 16) up to a sane cap, no spaces, commas or colons (they split the env line). */
const TOKEN_RE = /^[A-Za-z0-9._~+/=-]{16,512}$/;
/** What to restart after the env changes (feedback-server/README.md, deploy step 2). */
export const RESTART_HINT = "Paste both lines into the cm-feedback site env in the panel, then press \"Save and restart\". Reports sent before that get 401 and stay queued until the server has the new tokens.";

export type TokenWhich = "device" | "admin";
const VAULT_NAME: Record<TokenWhich, string> = { device: DEVICE_TOKEN_NAME, admin: ADMIN_TOKEN_NAME };

/** A new strong token (base64url). */
export const newToken = (): string => randomBytes(TOKEN_BYTES).toString("base64url");

/** True when `t` has the shape the server accepts; says nothing about whether the server knows it. */
export const isTokenShape = (t: string): boolean => TOKEN_RE.test(t);

/** A remote or node name made into a server device name: other characters become `-`, cut to 40. */
export function deviceName(raw: string): string {
  const name = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, DEVICE_NAME_MAX);
  if (!DEVICE_NAME_RE.test(name)) throw new CliError(`device name "${raw.slice(0, DEVICE_NAME_MAX)}" has no usable characters (A-Z a-z 0-9 . _ -)`);
  return name;
}

/** `FEEDBACK_DEVICE_TOKENS=name:token,...` in the server's format. */
export const devicesLine = (map: Record<string, string>): string => `FEEDBACK_DEVICE_TOKENS=${Object.entries(map).map(([n, t]) => `${n}:${t}`).join(",")}`;
/** `FEEDBACK_ADMIN_TOKEN=token`. */
export const adminLine = (token: string): string => `FEEDBACK_ADMIN_TOKEN=${token}`;

/** The stored device map (name -> token), empty when Generate never ran. */
export async function readDeviceMap(): Promise<Record<string, string>> {
  const raw = await readVaultValue(DEVICE_MAP_NAME);
  if (!raw) return {};
  try {
    const map = JSON.parse(raw) as unknown;
    if (map && typeof map === "object" && !Array.isArray(map)) return Object.fromEntries(Object.entries(map).filter(([, t]) => typeof t === "string")) as Record<string, string>;
  } catch (err) {
    throw new CliError(`vault entry ${DEVICE_MAP_NAME} is not valid JSON (${(err as Error).name}); run Generate again`, 1, "server");
  }
  throw new CliError(`vault entry ${DEVICE_MAP_NAME} is not a name -> token map; run Generate again`, 1, "server");
}

const writeMap = (map: Record<string, string>) => storeSecret(DEVICE_MAP_NAME, JSON.stringify(map), { note: "feedback device tokens (Settings › Feedback)" });

/** Records a token the server issued (Enroll) for `device` in the map, replacing an older one. */
export async function setDeviceToken(device: string, token: string): Promise<void> {
  await writeMap({ ...(await readDeviceMap()), [device]: token });
}

/** Unique device names for `names`; two names that sanitise to the same device are refused. */
export function deviceNames(names: string[]): string[] {
  const out = new Map<string, string>();
  for (const n of names) {
    const d = deviceName(n);
    if (out.has(d) && out.get(d) !== n.trim()) throw new CliError(`two device names become "${d}"; rename one remote`);
    out.set(d, n.trim());
  }
  return [...out.keys()];
}

/** Refuses a remote whose device name is this computer's: both would share one token and the server would see one device. */
export function refuseSelfClash(self: string, remotes: string[]): void {
  const mine = deviceName(self);
  const clash = remotes.find((r) => deviceName(r) === mine);
  if (clash !== undefined) {
    throw new CliError(`this computer and the remote "${clash.slice(0, DEVICE_NAME_MAX)}" both become device "${mine}"; rename the remote (Nodes page) or this computer's node name, so each device gets its own token`);
  }
}

/**
 * Makes a device token for this machine (`self`) and each remote, plus an admin token; stores this machine's device token,
 * the admin token and the full map, and returns the two server env lines once. Existing tokens are replaced only with `replace`.
 */
export async function generateTokens(opts: { self: string; remotes: string[]; replace: boolean }): Promise<GeneratedTokens> {
  const names = await readIndex();
  if (!opts.replace && [DEVICE_TOKEN_NAME, ADMIN_TOKEN_NAME, DEVICE_MAP_NAME].some((n) => Object.hasOwn(names, n))) {
    throw new CliError("feedback tokens already exist; confirm replacing them (the server env must then be updated)", 1, "conflict");
  }
  refuseSelfClash(opts.self, opts.remotes);
  const self = deviceName(opts.self);
  const map: Record<string, string> = {};
  for (const d of deviceNames([self, ...opts.remotes])) map[d] = newToken();
  const admin = newToken();
  await storeSecret(DEVICE_TOKEN_NAME, map[self]!, { note: "feedback device token" });
  await storeSecret(ADMIN_TOKEN_NAME, admin, { note: "feedback admin token" });
  await writeMap(map);
  return { lines: { admin: adminLine(admin), devices: devicesLine(map) }, restart: RESTART_HINT };
}

/**
 * Adds a token for each name missing from the map; `line` is the full new device line, only when something was added.
 * With `self` (this computer), a name that becomes this computer's device name is refused instead of sharing its token.
 */
export async function ensureDeviceTokens(names: string[], self?: string): Promise<DeviceTokensAdded> {
  if (self !== undefined) refuseSelfClash(self, names);
  const map = await readDeviceMap();
  const added = deviceNames(names).filter((d) => !Object.hasOwn(map, d));
  if (!added.length) return { added, line: null };
  for (const d of added) map[d] = newToken();
  await writeMap(map);
  return { added, line: devicesLine(map) };
}

/** Stores a pasted device or admin token after a shape check; the error never echoes the value. */
export async function saveToken(which: TokenWhich, token: string): Promise<void> {
  const t = token.trim();
  if (!isTokenShape(t)) throw new CliError(`the ${which} token must be 16 to 512 characters of A-Z a-z 0-9 . _ ~ + / = -`);
  await storeSecret(VAULT_NAME[which], t, { note: `feedback ${which} token` });
}

/** Removes a stored token; false when none was set. */
export const clearToken = (which: TokenWhich): Promise<boolean> => removeSecret(VAULT_NAME[which]);

/** Vault name of a token kind, for callers that read it in-process (status, test). */
export const tokenVaultName = (which: TokenWhich): string => VAULT_NAME[which];

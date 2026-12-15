import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { storeSecret } from "../secrets/secrets.store.ts";
import { assertUrlUsable, feedbackUrl } from "./feedback.config.ts";
import { sendNow } from "./feedback.status.ts";
import { deviceName, ensureDeviceTokens, isTokenShape, setDeviceToken } from "./feedback.tokens.ts";
import { ADMIN_TOKEN_NAME, DEVICE_TOKEN_NAME, SEND_TIMEOUT_MS } from "./feedback.types.ts";
import { readVaultValue } from "./feedback.vault.ts";
import type { QueueStatus } from "./feedback.view.types.ts";

// Enroll: an Admin computer asks the feedback server (POST /v1/devices, admin token) for a device's token, so nobody edits
// the server env. A server without that endpoint answers 404: callers then fall back to Generate and the env line.
// Nothing here logs, returns or throws a token.

/** CliError code when the server predates enrollment (404): the dashboard offers Generate and the env line instead. */
export const ENROLL_UNSUPPORTED = "enroll-unsupported";
/** CliError code when this computer holds no admin token, so it cannot enroll anything. */
export const NOT_ADMIN = "not-admin";
/** CliError code when the server refuses a name its env already lists (409). */
export const ENV_LISTED = "env-listed";
const NOT_FOUND = 404;
const CONFLICT = 409;
/** Most characters of a server error kept in our message. */
const ERR_TEXT_MAX = 200;

const notAdmin = () => new CliError("this computer holds no feedback admin token, so it cannot enroll devices; make it an Admin first (paste the admin token in Settings › Feedback)", 1, "conflict", NOT_ADMIN);

/** Asks the server for a new token for `device` (re-enrolling replaces the old one) and answers it. */
export async function enrollWithServer(device: string, admin: string): Promise<string> {
  const url = feedbackUrl(await loadConfig()).replace(/\/+$/, "");
  assertUrlUsable(url);
  let res: Response;
  try {
    res = await fetch(`${url}/v1/devices`, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify({ name: device }), redirect: "manual", signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  } catch (err) {
    throw new CliError(`enroll ${device}: cannot reach the feedback server: ${(err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message}`, 1, "conflict", "unreachable");
  }
  if (res.status === NOT_FOUND) throw new CliError("the feedback server is too old to enroll devices; press Generate and put the device line in the server env, or update the server", 1, "conflict", ENROLL_UNSUPPORTED);
  if (res.status === CONFLICT) {
    const said = ((await res.json().catch(() => null)) as { error?: unknown } | null)?.error;
    throw new CliError(`enroll ${device}: ${typeof said === "string" ? said.slice(0, ERR_TEXT_MAX) : "the feedback server refused this name (409)"}`, 1, "conflict", ENV_LISTED);
  }
  if (res.status === 401 || res.status === 403) throw new CliError(`enroll ${device}: the server refused this computer's admin token (${res.status})`, 1, "conflict", "unauthorized");
  if (!res.ok) throw new CliError(`enroll ${device}: the feedback server answered ${res.status}`, 1, "conflict", "server-error");
  const token = ((await res.json().catch(() => null)) as { token?: unknown } | null)?.token;
  if (typeof token !== "string" || !isTokenShape(token)) throw new CliError(`enroll ${device}: the feedback server answered no usable token`, 1, "conflict", "server-error");
  return token;
}

/** This computer's admin token, or a "not-admin" error. */
export async function adminToken(): Promise<string> {
  const admin = await readVaultValue(ADMIN_TOKEN_NAME);
  if (!admin) throw notAdmin();
  return admin;
}

/** Enroll this computer (`self` = its device name source): stores its device token, then sends its queue at once. */
export async function enrollSelf(self: string): Promise<{ enrolled: true; sent: number; queue: QueueStatus }> {
  const device = deviceName(self);
  const token = await enrollWithServer(device, await adminToken());
  await storeSecret(DEVICE_TOKEN_NAME, token, { note: "feedback device token, enrolled with the server" });
  await setDeviceToken(device, token);
  const r = await sendNow();
  return { enrolled: true, sent: r.sent, queue: r.queue };
}

/**
 * Gives each device in `devices` a token in the map: enrolled with the server when this computer is an Admin, otherwise (or on
 * a server without enrollment) generated here, which then needs the answered env `line`. `failed` holds the other enroll errors.
 */
export async function issueTokens(devices: string[], self: string): Promise<{ line: string | null; failed: Record<string, string> }> {
  const admin = await readVaultValue(ADMIN_TOKEN_NAME);
  const failed: Record<string, string> = {};
  const local: string[] = [];
  let supported = admin !== null;
  for (const d of devices) {
    if (!supported) { local.push(d); continue; }
    try {
      await setDeviceToken(d, await enrollWithServer(d, admin!));
    } catch (err) {
      if (!(err instanceof CliError)) throw new Error(`enroll ${d}: ${(err as Error).message}`);
      if (err.code === ENROLL_UNSUPPORTED) { supported = false; local.push(d); } else failed[d] = err.message;
    }
  }
  return { line: local.length ? (await ensureDeviceTokens(local, self)).line : null, failed };
}

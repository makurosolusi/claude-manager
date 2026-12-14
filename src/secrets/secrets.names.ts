import { CliError } from "../cli.error.ts";
import { ADMIN_TOKEN_NAME, DEVICE_MAP_NAME, DEVICE_TOKEN_NAME } from "../feedback/feedback.types.ts";
import { TELEGRAM_TOKEN_SECRET } from "../telegram/telegram.types.ts";

/** The service name every Keychain / libsecret item is stored under. */
export const SECRET_SERVICE = "claude-manager";
const NAME_RE = /^[a-z0-9][a-z0-9\-_.]{0,63}$/;

/** Secrets only the host reads, in-process: `secret exec` and `get` refuse them for everyone, agents and owner (H2). */
export const HOST_ONLY_SECRETS: readonly string[] = [TELEGRAM_TOKEN_SECRET, DEVICE_TOKEN_NAME, ADMIN_TOKEN_NAME, DEVICE_MAP_NAME];

/** A secret's handle: lower-case letters, digits, `-`, `_`, `.`; 1 to 64 characters, starting with a letter or digit. */
export function assertSecretName(name: string | undefined): string {
  if (!name || !NAME_RE.test(name)) throw new CliError(`Invalid secret name${name ? ` "${name}"` : ""}: use [a-z0-9][a-z0-9-_.]{0,63}.`, 2);
  return name;
}

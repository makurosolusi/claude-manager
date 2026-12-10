import { CliError } from "../cli.error.ts";

/** The service name every Keychain / libsecret item is stored under. */
export const SECRET_SERVICE = "claude-manager";
const NAME_RE = /^[a-z0-9][a-z0-9\-_.]{0,63}$/;

/** A secret's handle: lower-case letters, digits, `-`, `_`, `.`; 1 to 64 characters, starting with a letter or digit. */
export function assertSecretName(name: string | undefined): string {
  if (!name || !NAME_RE.test(name)) throw new CliError(`Invalid secret name${name ? ` "${name}"` : ""}: use [a-z0-9][a-z0-9-_.]{0,63}.`, 2);
  return name;
}

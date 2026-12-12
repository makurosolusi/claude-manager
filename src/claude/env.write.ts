import { CliError } from "../cli.error.ts";
import type { WritableScope } from "../server/claude.types.ts";
import { needsConfirm } from "./env.confirm.ts";
import { maskValue } from "./secret.mask.ts";
import { CONNECTION_ENV_MESSAGE, connectionEnvBlocked, ENV_NAME_RE, envNameDenied } from "./settings.keys.ts";

// Write-only `env` values in a settings file (PLAN/18 §9 "Env values"). No message here ever quotes a value: values
// never reach a response or a log.

/** Largest env value the page writes. */
export const MAX_ENV_VALUE_BYTES = 4 * 1024;
/** Refusal for a secret-looking value bound for the committed project file. */
export const SHARED_SECRET_MESSAGE = "shared file: put secrets in Local or User";
/** Shown (and required as `confirm: true`) for names that redirect where requests go. */
export const REDIRECT_WARNING = "requests go to this address";

export interface EnvPatch { name: string; value: string | null }
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export { needsConfirm };

/** Validates `{ name, value, confirm }` for `scope`: 400 for a bad shape, 409 for a denied name or a secret at project scope. */
export function parseEnvPatch(body: Obj, scope: WritableScope): EnvPatch {
  const { name, value } = body;
  if (typeof name !== "string" || !ENV_NAME_RE.test(name)) throw new CliError("name: expected an env variable name (letters, digits and _, not starting with a digit)");
  if (value !== null && typeof value !== "string") throw new CliError("value: expected a string, or null to remove the variable");
  if (envNameDenied(name)) throw new CliError(`${name} runs code or moves config; it can't be set here`, 1, "conflict");
  if (value === null) return { name, value };
  if (connectionEnvBlocked(name)) throw new CliError(`${name} ${CONNECTION_ENV_MESSAGE}`, 1, "conflict");
  if (Buffer.byteLength(value) > MAX_ENV_VALUE_BYTES) throw new CliError(`value: at most ${MAX_ENV_VALUE_BYTES} bytes`);
  if (value.includes("\0")) throw new CliError("value: must not contain a NUL character");
  if (needsConfirm(name) && body.confirm !== true) throw new CliError(`${name}: ${REDIRECT_WARNING}; send { "confirm": true } to set it`);
  // maskValue checks the name (`*_TOKEN`) and the value's shape, the same rules that mask it on the way out.
  if (scope === "project" && maskValue(name, value) !== value) throw new CliError(SHARED_SECRET_MESSAGE, 1, "conflict");
  return { name, value };
}

/** The `mutate` for patchSettingsFile: sets or removes `env.<name>`; an emptied `env` is dropped. 409 when `env` isn't an object. */
export function applyEnv(obj: Obj, { name, value }: EnvPatch): void {
  if (obj.env !== undefined && !isObj(obj.env)) throw new CliError("env in this file is not an object; fix it in your editor", 1, "conflict");
  const env: Obj = { ...((obj.env as Obj | undefined) ?? {}) };
  if (value === null) delete env[name];
  else env[name] = value;
  if (Object.keys(env).length) obj.env = env;
  else delete obj.env;
}

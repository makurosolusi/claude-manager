// Connection variable names, shared by the settings-env block and the override check on every spawn path. No imports:
// the hook path reaches this file through connection.env.ts and must stay light.

/** Connection variables: settings env would override the connection list inside every child, so new values are refused. */
export const CONNECTION_ENV_NAMES: readonly string[] = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"];
/** Refusal for setting one of CONNECTION_ENV_NAMES in a settings file (any scope); removing stays allowed. */
export const CONNECTION_ENV_MESSAGE = "is managed in Settings › Claude › Connections (with failover); a value here would override it in every chat. Add the token there, or use Move to Connections for one already set";

/** True for a connection variable that may not be set in settings env (compared upper-cased). */
export const connectionEnvBlocked = (name: string): boolean => CONNECTION_ENV_NAMES.includes(name.toUpperCase());

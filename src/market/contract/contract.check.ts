/** Primitive runtime checks for contract parsers. Each takes a value and its JSON path, returns it typed, or throws. */

export class ContractError extends Error {
  constructor(
    readonly path: string,
    detail: string,
  ) {
    super(`${path}: ${detail}`);
    this.name = "ContractError";
  }
}

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;
export const KEY_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** A Claude Code tool name, optionally with a parenthesised argument (`Bash(git *)`), or an `mcp__server__tool` name. */
export const TOOL = /^[A-Za-z][\w-]{0,127}(?:\([^()]{0,256}\))?$/;
const SPDX = /^[A-Za-z0-9.+-]+(?: (?:AND|OR|WITH) [A-Za-z0-9.+-]+)*$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const HANDLE_MAX = 39;
const SLUG_MAX = 64;

export type Obj = Record<string, unknown>;

export function obj(v: unknown, path: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ContractError(path, "expected an object");
  return v as Obj;
}

export function str(v: unknown, path: string, opts: { min?: number; max?: number; pattern?: RegExp } = {}): string {
  if (typeof v !== "string") throw new ContractError(path, "expected a string");
  const { min = 1, max = 10_000, pattern } = opts;
  if (v.length < min || v.length > max) throw new ContractError(path, `length must be ${min}..${max}`);
  if (pattern && !pattern.test(v)) throw new ContractError(path, `does not match ${pattern}`);
  return v;
}

/** `str` for an optional field: undefined stays undefined. */
export const optStr = (v: unknown, path: string, opts?: Parameters<typeof str>[2]) =>
  v === undefined ? undefined : str(v, path, opts);

export function int(v: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max)
    throw new ContractError(path, `expected an integer ${min}..${max}`);
  return v as number;
}

export function bool(v: unknown, path: string): boolean {
  if (typeof v !== "boolean") throw new ContractError(path, "expected a boolean");
  return v;
}

export function oneOf<T extends string | number>(v: unknown, path: string, allowed: readonly T[]): T {
  if (!allowed.includes(v as T)) throw new ContractError(path, `expected one of ${allowed.join(", ")}`);
  return v as T;
}

export function arr<T>(v: unknown, path: string, item: (x: unknown, p: string) => T, min = 0, max = 1000): T[] {
  if (!Array.isArray(v)) throw new ContractError(path, "expected an array");
  if (v.length < min || v.length > max) throw new ContractError(path, `expected ${min}..${max} items`);
  return v.map((x, i) => item(x, `${path}[${i}]`));
}

export const nullable = <T>(v: unknown, path: string, parse: (x: unknown, p: string) => T): T | null =>
  v === null ? null : parse(v, path);

export const semver = (v: unknown, path: string) => str(v, path, { max: 64, pattern: SEMVER });
export const sha256 = (v: unknown, path: string) => str(v, path, { pattern: SHA256_HEX });
export const tool = (v: unknown, path: string) => str(v, path, { max: 400, pattern: TOOL });

export function isoDate(v: unknown, path: string): string {
  const s = str(v, path, { max: 30, pattern: ISO_UTC });
  if (Number.isNaN(Date.parse(s))) throw new ContractError(path, "not a real date");
  return s;
}

/** "author/slug": a GitHub-style handle and a kebab slug, lowercase. */
export function agentId(v: unknown, path: string): string {
  const s = str(v, path, { max: HANDLE_MAX + 1 + SLUG_MAX });
  const [handle, slug, extra] = s.split("/");
  const ok = extra === undefined && handle && slug && KEBAB.test(handle) && KEBAB.test(slug);
  if (!ok || handle.length > HANDLE_MAX || slug.length > SLUG_MAX)
    throw new ContractError(path, `expected "author/slug" (lowercase kebab, author <= ${HANDLE_MAX}, slug <= ${SLUG_MAX})`);
  return s;
}

export const handle = (v: unknown, path: string) => str(v, path, { max: HANDLE_MAX, pattern: KEBAB });

export function license(v: unknown, path: string): string {
  const s = str(v, path, { max: 200, pattern: SPDX });
  if (/^(NONE|NOASSERTION)$/i.test(s)) throw new ContractError(path, "a licence is required");
  return s;
}

export function httpUrl(v: unknown, path: string): string {
  const s = str(v, path, { max: 2048 });
  if (!URL.canParse(s) || !/^https?:$/.test(new URL(s).protocol)) throw new ContractError(path, "expected an http(s) URL");
  return s;
}

/** Standard base64 that decodes to exactly `bytes` bytes. */
export function base64(v: unknown, path: string, bytes: number): string {
  const s = str(v, path, { max: 4 * Math.ceil(bytes / 3), pattern: BASE64 });
  if (Buffer.from(s, "base64").length !== bytes) throw new ContractError(path, `expected base64 of ${bytes} bytes`);
  return s;
}

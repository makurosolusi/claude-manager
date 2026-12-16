import { MAX_SCOPE_PROJECTS } from "./config.ts";
import { isObj, MAX_NOTE, PROJECT_RE, type Result } from "./validate.ts";

/** Token names: the same alphabet as legacy device names. */
export const TOKEN_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
/** Names the server itself uses as claimers ("admin" reads, "owner" marks migrated claims); readers must not take them. */
const RESERVED_NAMES = new Set(["admin", "owner"]);
export const MAX_COMMENT = 2000;
export const MAX_MESSAGE = 200;
export const MAX_BLOCK_NOTE = 200;
const HASH_RE = /^[0-9a-f]{32}$/;

export const INTAKE_STATES = ["open", "paused", "stopped"] as const;
export type IntakeState = (typeof INTAKE_STATES)[number];
export const BLOCK_KINDS = ["sender", "ip", "project"] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

const projectList = (v: unknown, allowStar: boolean): string[] | null =>
  Array.isArray(v) && v.length <= MAX_SCOPE_PROJECTS && v.every((p) => typeof p === "string" && (PROJECT_RE.test(p) || (allowStar && p === "*"))) ? [...new Set(v as string[])] : null;

/** `{name, projects}` for a new reader token; projects are keys or "*". */
export function parseTokenCreate(input: unknown): Result<{ name: string; projects: string[] }> {
  if (!isObj(input)) return { ok: false, error: "body must be a JSON object" };
  if (typeof input.name !== "string" || !TOKEN_NAME_RE.test(input.name)) return { ok: false, error: "name must be 1-40 characters of A-Z a-z 0-9 . _ -" };
  if (RESERVED_NAMES.has(input.name.toLowerCase())) return { ok: false, error: `name "${input.name}" is reserved` };
  const projects = projectList(input.projects ?? [], true);
  if (!projects) return { ok: false, error: `projects must be a list of at most ${MAX_SCOPE_PROJECTS} project keys or "*"` };
  return { ok: true, value: { name: input.name, projects } };
}

/** `{tokens}`: reader token names that own a project. */
export function parseOwners(input: unknown): Result<string[]> {
  if (!isObj(input) || !Array.isArray(input.tokens) || input.tokens.length > MAX_SCOPE_PROJECTS || !input.tokens.every((t) => typeof t === "string" && TOKEN_NAME_RE.test(t))) {
    return { ok: false, error: "tokens must be a list of token names" };
  }
  return { ok: true, value: [...new Set(input.tokens as string[])] };
}

/** `{state, projects?, message?}`: open, pause (all or listed projects) or stop. */
export function parseIntake(input: unknown): Result<{ state: IntakeState; projects: string[]; message: string }> {
  if (!isObj(input)) return { ok: false, error: "body must be a JSON object" };
  const { state, message } = input;
  if (typeof state !== "string" || !(INTAKE_STATES as readonly string[]).includes(state)) return { ok: false, error: `state must be one of ${INTAKE_STATES.join(", ")}` };
  const projects = projectList(input.projects ?? [], false);
  if (!projects) return { ok: false, error: "projects must be a list of project keys" };
  if (message !== undefined && (typeof message !== "string" || message.length > MAX_MESSAGE)) return { ok: false, error: `message must be a string of at most ${MAX_MESSAGE} characters` };
  return { ok: true, value: { state: state as IntakeState, projects, message: (message as string | undefined)?.trim() ?? "" } };
}

/** A block: `value` is the stored hash (sender, ip) or the project key; `raw` is hashed by the server instead. */
export function parseBlock(input: unknown): Result<{ kind: BlockKind; value: string | null; raw: string | null; note: string }> {
  if (!isObj(input)) return { ok: false, error: "body must be a JSON object" };
  const { kind, value, raw, note } = input;
  if (typeof kind !== "string" || !(BLOCK_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `kind must be one of ${BLOCK_KINDS.join(", ")}` };
  if (note !== undefined && (typeof note !== "string" || note.length > MAX_BLOCK_NOTE)) return { ok: false, error: `note must be a string of at most ${MAX_BLOCK_NOTE} characters` };
  const hashed = kind !== "project";
  if (raw !== undefined && (!hashed || typeof raw !== "string" || !raw || raw.length > MAX_NOTE)) return { ok: false, error: "raw must be a non-empty string and only applies to sender and ip" };
  if (raw === undefined) {
    const ok = typeof value === "string" && (hashed ? HASH_RE.test(value) : PROJECT_RE.test(value));
    if (!ok) return { ok: false, error: hashed ? "value must be a 32-character hash (or send raw)" : "value must be a project key" };
  }
  return { ok: true, value: { kind: kind as BlockKind, value: (value as string | undefined) ?? null, raw: (raw as string | undefined) ?? null, note: (note as string | undefined) ?? "" } };
}

/** `{body}` of a comment. */
export function parseComment(input: unknown): Result<string> {
  if (!isObj(input) || typeof input.body !== "string" || !input.body.trim() || input.body.length > MAX_COMMENT) return { ok: false, error: `body must be 1-${MAX_COMMENT} characters` };
  return { ok: true, value: input.body.trim() };
}

/** `{note?}` of a resolve; an empty body is fine. */
export function parseResolve(input: unknown): Result<string | null> {
  if (input === undefined || input === null) return { ok: true, value: null };
  if (!isObj(input) || (input.note !== undefined && (typeof input.note !== "string" || input.note.length > MAX_NOTE))) return { ok: false, error: `note must be a string of at most ${MAX_NOTE} characters` };
  return { ok: true, value: (input.note as string | undefined) ?? null };
}

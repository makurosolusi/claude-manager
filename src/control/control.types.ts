import type { Database } from "bun:sqlite";
import type { Caller } from "./control.caller.ts";

/** How a value arrives: `file` is a path on the CLI (its text is sent) and plain text over MCP. */
export type FieldType = "text" | "int" | "number" | "bool" | "list" | "file";
/** One input of an operation, sent as a query parameter (reads, and fields marked `query`) or in the JSON body. */
export interface Field {
  name: string;
  type: FieldType;
  required?: boolean;
  /** One of the fields marked so is needed; the usage text shows them as `--a <x>|--b <y>`. */
  either?: true;
  /** "none" clears it (sent as null). */
  nullable?: boolean;
  values?: readonly string[];
  /** A query parameter of a write; reads send every field as one. */
  query?: boolean;
  /** Placeholder in the usage text; default by type. */
  hint?: string;
  /** A bool that gives consent to go ahead: on the CLI `--<name>` alone or `--yes` sets it true. Other bools always take a value. */
  consent?: true;
}
export type Values = Record<string, unknown>;

/** The read that gives a write its `If-Match` (the same one the page sends). */
export interface EtagSource { path: (v: Values) => string; pick: (body: Record<string, unknown>, v: Values) => string | undefined; inBody?: true }

/** What an operation's own `run` gets: the API of this process, with the caller recorded on every request. */
export interface OpRun { db: Database; caller: Caller; dryRun: boolean; api: Api }
export interface ApiResult { status: number; body: unknown }
export type Api = (method: string, path: string, body?: unknown, etag?: string) => Promise<ApiResult>;

/** One thing the app can do: an API route with its inputs. `id` is `<group>.<verb>`. */
export interface Op {
  id: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** `:name` segments are positional arguments. */
  path: string;
  summary: string;
  fields?: readonly Field[];
  /** The result as plain text without --json; without it the result is printed as indented JSON. */
  text?: (result: unknown) => string;
  /** Hard to undo: needs --yes, and shows `before` first. */
  destructive?: true;
  before?: (v: Values) => string;
  etag?: EtagSource;
  /** Constant body fields, or the whole body from the values. */
  body?: (v: Values, caller: Caller) => unknown;
  /** The host must run: started on demand, as `claude-manager run` does. */
  startsHost?: true;
  /** State of the running dashboard process, so the call goes to it over HTTP. */
  live?: true;
  /** Replaces the single request (a two-step write); still the same API routes. */
  run?: (v: Values, r: OpRun) => Promise<ApiResult>;
}

export const isRead = (op: Op): boolean => op.method === "GET";
/** The `:name` segments of a path, in order. */
export const pathParams = (op: Op): string[] => [...op.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]!);
export const groupOf = (op: Op): string => op.id.split(".")[0]!;
export const verbOf = (op: Op): string => op.id.slice(groupOf(op).length + 1);

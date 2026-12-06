import { CliError } from "../cli.error.ts";

/** Id of the built-in division whose manager is `manager.md`; its team is `defaultRoster` (every pool role until the first save). */
export const DEFAULT_DIVISION_ID = "default";
/** Agent file suffix: division `frontend` runs as `--agent frontend-manager`. */
export const DIVISION_MANAGER_SUFFIX = "-manager";
/** Every roster line costs ~60-90 tokens per manager turn and picking degrades as descriptions overlap. */
export const ROSTER_WARN = 15;
export const ROSTER_MAX = 30;
const MAX_NAME = 60;
const MAX_PURPOSE = 200;
const MAX_TEXT = 1000;
/** `<id>-manager` must still be a valid role name (40 chars). */
const DIVISION_ID = /^[a-z][a-z0-9-]{0,30}$/;

export interface Division {
  id: string;
  name: string;
  /** Rendered into the manager brief. */
  purpose: string;
  /** Pool role whose prompt is the base of this division's manager; default "manager". */
  manager: string;
  /** Pool agent names and built-in names (Explore...). The Agent tool allowlist of the division manager. */
  roster: string[];
  /** Division-specific brief (security colour rules live here). */
  rules?: string;
  /** Owner-approved written scope for red-team work. Without it a division with a red-labelled agent tells the manager to give that agent no work. */
  scope?: string;
  /** Roster name -> label chip (e.g. "red"); UI and rendering only. */
  labels?: Record<string, string>;
  /** Template id the division was created from; UI only. */
  template?: string;
  icon?: string;
  color?: string;
  /** Market pack the division was created from: `ref` is host/author/slug, `hired` the agents that pack added to the pool. */
  pack?: DivisionPack;
}

export interface DivisionPack {
  ref: string;
  version: string;
  hiredAt: string;
  hired: string[];
  /** Roster members the hire could not match (a bundled agent missing here); shown on the division page until the owner deals with it. */
  warnings?: string[];
}

/** A well-formed pack, else undefined (a malformed one is dropped, not an error: it is metadata only). */
function parsePack(raw: unknown): DivisionPack | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { ref, version, hiredAt, hired, warnings: rawWarnings } = raw as Record<string, unknown>;
  const str = (v: unknown): v is string => typeof v === "string" && v !== "";
  if (!str(ref) || !str(version) || !str(hiredAt) || !Array.isArray(hired) || !hired.every(str)) return undefined;
  const warnings = Array.isArray(rawWarnings) ? rawWarnings.filter(str) : [];
  return { ref, version, hiredAt, hired: [...hired], ...(warnings.length ? { warnings } : {}) };
}

export interface DivisionsConfig {
  list: Division[];
  /** Normalized project path -> division id used when a manager starts there without --division. */
  projectDefaults?: Record<string, string>;
  /** The Default division's team; absent = not snapshotted yet (every pool role but `manager`, see withDefaultSnapshot). */
  defaultRoster?: string[];
}

const bad = (message: string): never => {
  throw new CliError(message, 1, "invalid");
};

function text(value: unknown, field: string, max: number, required = false): string | undefined {
  if (value === undefined || value === null || value === "") return required ? bad(`${field} is required`) : undefined;
  if (typeof value !== "string") return bad(`${field} must be a string`);
  return value.length > max ? bad(`${field} is too long (max ${max} characters)`) : value;
}

/** Throws unless `id` is a valid explicit division id ("default" is reserved for the implicit one). */
export function assertDivisionId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !DIVISION_ID.test(id)) bad(`invalid division id "${String(id)}": use lowercase letters, digits and dashes (max 31)`);
  if (id === DEFAULT_DIVISION_ID) bad(`division id "${DEFAULT_DIVISION_ID}" is reserved for the implicit Default division`);
}

/** Roster names: unique non-empty strings, at most `max` (Default has none: its legacy team may be bigger). */
export function parseRoster(value: unknown, max = ROSTER_MAX): string[] {
  if (!Array.isArray(value) || value.some((n) => typeof n !== "string" || !n)) return bad("roster must be an array of agent names");
  const names = [...new Set(value as string[])];
  if (names.length > max) bad(`roster has ${names.length} agents; the limit is ${max}`);
  return names;
}

/** Warning for a roster past ROSTER_WARN, else undefined. */
export const rosterWarning = (d: Pick<Division, "id" | "roster">): string | undefined =>
  d.roster.length > ROSTER_WARN ? `division "${d.id}" has ${d.roster.length} agents (over ${ROSTER_WARN}): each costs tokens every turn and similar descriptions hurt selection` : undefined;

/** Validates one division (shape and limits only; whether the names exist in the pool is the service's check). */
export function parseDivision(raw: unknown): Division {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("division must be an object");
  const o = raw as Record<string, unknown>;
  assertDivisionId(o.id);
  const where = `division "${o.id}"`;
  const labels = o.labels === undefined ? undefined : o.labels;
  if (labels !== undefined && (typeof labels !== "object" || labels === null || Object.values(labels).some((v) => typeof v !== "string"))) bad(`${where}: labels must map names to strings`);
  const d: Division = {
    id: o.id,
    name: text(o.name, `${where}: name`, MAX_NAME, true)!,
    purpose: text(o.purpose, `${where}: purpose`, MAX_PURPOSE) ?? "",
    manager: text(o.manager, `${where}: manager`, MAX_NAME) ?? "manager",
    roster: parseRoster(o.roster ?? []),
  };
  for (const key of ["rules", "scope"] as const) {
    const v = text(o[key], `${where}: ${key}`, MAX_TEXT);
    if (v) d[key] = v;
  }
  for (const key of ["template", "icon", "color"] as const) {
    const v = text(o[key], `${where}: ${key}`, MAX_NAME);
    if (v) d[key] = v;
  }
  if (labels && Object.keys(labels).length) d.labels = { ...(labels as Record<string, string>) };
  const pack = parsePack(o.pack);
  if (pack) d.pack = pack;
  return d;
}

/** Validates the `divisions` key of config.json; a broken value is the server's own state (HTTP 500). Absent/empty = undefined (Default only, not snapshotted). */
export function pickDivisions(raw: unknown): DivisionsConfig | undefined {
  if (raw === undefined) return undefined;
  try {
    if (typeof raw !== "object" || raw === null || !Array.isArray((raw as DivisionsConfig).list)) bad("divisions.list must be an array");
    const { list, projectDefaults, defaultRoster } = raw as DivisionsConfig;
    const parsed = list.map(parseDivision);
    const ids = new Set<string>();
    for (const d of parsed) if (ids.size === ids.add(d.id).size) bad(`duplicate division id "${d.id}"`);
    const out: DivisionsConfig = { list: parsed };
    for (const [path, id] of Object.entries(projectDefaults ?? {})) {
      if (typeof id !== "string" || (id !== DEFAULT_DIVISION_ID && !ids.has(id))) bad(`projectDefaults["${path}"] names unknown division "${String(id)}"`);
      (out.projectDefaults ??= {})[path] = id;
    }
    if (defaultRoster !== undefined) out.defaultRoster = parseRoster(defaultRoster, Infinity); // [] stays []: an emptied Default team
    return parsed.length || out.projectDefaults || out.defaultRoster ? out : undefined;
  } catch (err) {
    if (err instanceof CliError) throw new CliError(`config.json divisions: ${err.message}`, 1, "server");
    throw err;
  }
}

/** Agent file name of a division's manager: `manager` for the implicit Default, else `<id>-manager`. */
export const divisionAgentName = (id: string): string => (id === DEFAULT_DIVISION_ID ? "manager" : `${id}${DIVISION_MANAGER_SUFFIX}`);

/** Agent names of the explicit divisions' managers (`frontend-manager`...): main-session rows like `manager`. */
export const divisionManagerAgents = (config?: { divisions?: DivisionsConfig }): string[] => (config?.divisions?.list ?? []).map((d) => divisionAgentName(d.id));

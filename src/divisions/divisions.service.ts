import { CliError } from "../cli.error.ts";
import {
  assertDivisionId, DEFAULT_DIVISION_ID, type Division, type DivisionsConfig, divisionAgentName, parseDivision, parseRoster, rosterWarning,
} from "../config/config.divisions.ts";
import type { Config } from "../config/config.store.ts";
import { CENTRAL_AGENT } from "../managers/manager.kind.ts";
import { normalizeHiddenPath } from "../projects/projects.hidden.ts";
import { allRoles, BUILTIN_AGENTS } from "../roles/roles.registry.ts";
import { findTemplate } from "./divisions.templates.ts";

export interface DivisionInput {
  id: string;
  name?: string;
  purpose?: string;
  manager?: string;
  roster?: string[];
  rules?: string;
  scope?: string;
  icon?: string;
  color?: string;
  /** Template id; its present agents seed the roster (unless `roster` is given, which replaces them), the rest come back as `missing`. */
  template?: string;
  /** Market pack this division comes from (see Division.pack); malformed values are dropped. */
  pack?: Division["pack"];
}

const fail = (message: string, reason: CliError["reason"] = "invalid"): never => {
  throw new CliError(message, 1, reason);
};

const divisionsOf = (config: Config): DivisionsConfig => config.divisions ?? { list: [] };

/** `divisions` with the list replaced; an empty list, no project defaults and no Default snapshot drops the key. */
function withDivisions(config: Config, next: DivisionsConfig): Config {
  const { divisions: _old, ...rest } = config;
  return next.list.length || next.projectDefaults || next.defaultRoster ? { ...rest, divisions: next } : rest;
}

const DEFAULT_MANAGER = divisionAgentName(DEFAULT_DIVISION_ID);

/** The Default division's team: the stored roster, else (before the first save) every pool role but `manager` and `central`, disabled ones included. */
export const defaultRoster = (config: Config): string[] =>
  config.divisions?.defaultRoster ?? allRoles(config).map((r) => r.name).filter((n) => n !== DEFAULT_MANAGER && n !== CENTRAL_AGENT);

/**
 * Stores Default's derived team once, so agents added later (created, hired, new presets) join no team by themselves.
 * Idempotent: a stored roster, also `[]`, is kept as it is.
 */
export const withDefaultSnapshot = (config: Config): Config =>
  config.divisions?.defaultRoster !== undefined ? config : withDivisions(config, { ...divisionsOf(config), defaultRoster: defaultRoster(config) });

/** Names an owner may put on a roster: every pool role (also disabled ones, membership is kept) and the built-in agents. */
const assignable = (config: Config): Set<string> => new Set([...allRoles(config).map((r) => r.name), ...BUILTIN_AGENTS]);

export function findDivision(config: Config, id: string): Division {
  const d = divisionsOf(config).list.find((x) => x.id === id);
  return d ?? fail(`unknown division "${id}". Divisions: ${[DEFAULT_DIVISION_ID, ...divisionsOf(config).list.map((x) => x.id)].join(", ")}`, "not_found");
}

/** Division a manager is started for: an explicit id, else the project default for `cwd` (or a parent), else undefined (Default). */
export function divisionForStart(config: Config, o: { division?: string; cwd?: string }): string | undefined {
  if (o.division) {
    if (o.division !== DEFAULT_DIVISION_ID) findDivision(config, o.division);
    return o.division;
  }
  const defaults = config.divisions?.projectDefaults;
  if (!defaults || !o.cwd) return undefined;
  let dir = normalizeHiddenPath(o.cwd);
  for (; ; dir = dir.slice(0, dir.lastIndexOf("/"))) {
    if (Object.hasOwn(defaults, dir)) return defaults[dir];
    if (!dir.includes("/", 1)) return undefined;
  }
}

/** Creates a division. Roster names must exist in the pool; template agents that don't exist yet are returned as `missing`, never created. */
export function addDivision(config: Config, input: DivisionInput): { config: Config; missing: string[]; warning?: string } {
  assertDivisionId(input.id);
  const current = divisionsOf(config);
  if (current.list.some((d) => d.id === input.id)) fail(`division "${input.id}" already exists`, "conflict");
  const agent = divisionAgentName(input.id);
  if (allRoles(config).some((r) => r.name === agent)) fail(`a role named "${agent}" already exists; pick another division id`, "conflict");
  const t = input.template ? (findTemplate(input.template) ?? fail(`unknown template "${input.template}"`, "not_found")) : undefined;
  const known = assignable(config);
  const seeded = (t?.roster ?? []).filter((n) => known.has(n));
  const missing = (t?.slots ?? []).filter((n) => !known.has(n));
  const division = parseDivision({
    id: input.id,
    name: input.name ?? t?.name ?? input.id,
    purpose: input.purpose ?? t?.purpose,
    manager: input.manager,
    // A given roster replaces the template's: the owner may have unticked template agents.
    roster: input.roster ?? seeded,
    rules: input.rules ?? t?.rules,
    scope: input.scope,
    labels: t?.labels,
    template: t?.id,
    icon: input.icon,
    color: input.color,
    pack: input.pack,
  });
  assertManager(config, division);
  assertRoster(config, division.roster, division.manager);
  const next = withDivisions(config, { ...current, list: [...current.list, division] });
  return { config: next, missing, warning: rosterWarning(division) };
}

/** The base manager must be an enabled role whose tools allow spawning (an `Agent` entry), else the roster limit could not be rendered. */
function assertManager(config: Config, d: Division): void {
  const role = allRoles(config).find((r) => r.name === d.manager);
  if (!role || role.disabled) fail(`division "${d.id}": manager "${d.manager}" is not an enabled role`);
  if (!role!.tools?.some((t) => t === "Agent" || t.startsWith("Agent("))) fail(`division "${d.id}": manager "${d.manager}" has no Agent tool to spawn workers with`);
}

function assertRoster(config: Config, roster: string[], manager: string): void {
  const known = assignable(config);
  const unknown = roster.filter((n) => !known.has(n));
  if (unknown.length) fail(`not in the pool: ${unknown.join(", ")}. Run "claude-manager roles" to list agents`, "not_found");
  if (roster.includes(manager)) fail(`the manager "${manager}" cannot be on its own division's roster`);
}

/** Deletes a division and every project default pointing at it. */
export function removeDivision(config: Config, id: string): Config {
  if (id === DEFAULT_DIVISION_ID) fail("the Default division cannot be deleted", "conflict");
  findDivision(config, id);
  const current = divisionsOf(config);
  const defaults = Object.fromEntries(Object.entries(current.projectDefaults ?? {}).filter(([, v]) => v !== id));
  const { projectDefaults: _old, ...kept } = current;
  return withDivisions(config, { ...kept, list: current.list.filter((d) => d.id !== id), ...(Object.keys(defaults).length ? { projectDefaults: defaults } : {}) });
}

const rosterOf = (config: Config, id: string): string[] => (id === DEFAULT_DIVISION_ID ? defaultRoster(config) : findDivision(config, id).roster);

function updateRoster(config: Config, id: string, change: (roster: string[]) => string[]): { config: Config; warning?: string } {
  if (id === DEFAULT_DIVISION_ID) {
    const roster = parseRoster(change(defaultRoster(config)), Infinity);
    assertRoster(config, roster, DEFAULT_MANAGER);
    return { config: withDivisions(config, { ...divisionsOf(config), defaultRoster: roster }), warning: rosterWarning({ id, roster }) };
  }
  const d = findDivision(config, id);
  const roster = parseRoster(change(d.roster));
  assertRoster(config, roster, d.manager);
  const next: Division = { ...d, roster };
  const current = divisionsOf(config);
  return { config: withDivisions(config, { ...current, list: current.list.map((x) => (x.id === id ? next : x)) }), warning: rosterWarning(next) };
}

/** Adds pool agents or built-ins to a roster ("default" too); more than ROSTER_MAX is a CliError (not for Default), more than ROSTER_WARN a `warning`. */
export const assignAgents = (config: Config, id: string, names: string[]) => updateRoster(config, id, (r) => [...r, ...names]);

/** Removes agents from a roster (names not on it are a 404 so a typo is not silent). */
export function unassignAgents(config: Config, id: string, names: string[]): Config {
  const roster = rosterOf(config, id);
  const off = names.filter((n) => !roster.includes(n));
  if (off.length) fail(`not on the "${id}" roster: ${off.join(", ")}`, "not_found");
  return updateRoster(config, id, (r) => r.filter((n) => !names.includes(n))).config;
}

/** Makes `id` the division for managers started at `project` (an absolute path) without --division. "default" clears nothing: it pins the implicit Default. */
export function setProjectDefault(config: Config, id: string, project: string): Config {
  if (id !== DEFAULT_DIVISION_ID) findDivision(config, id);
  const current = divisionsOf(config);
  return withDivisions(config, { ...current, projectDefaults: { ...current.projectDefaults, [normalizeHiddenPath(project)]: id } });
}

/** Stops `project` from defaulting to division `id` (managers started there fall back to a parent's default or Default). */
export function clearProjectDefault(config: Config, id: string, project: string): Config {
  const key = normalizeHiddenPath(project);
  const current = divisionsOf(config);
  if (current.projectDefaults?.[key] !== id) fail(`"${key}" is not a project default of division "${id}"`, "not_found");
  const { [key]: _gone, ...rest } = current.projectDefaults!;
  const { projectDefaults: _old, ...list } = current;
  return withDivisions(config, Object.keys(rest).length ? { ...list, projectDefaults: rest } : list);
}

/** Drops `name` from every roster, Default's included; T1's fire calls this when it removes a hired or custom agent. */
export function dropFromRosters(config: Config, name: string): Config {
  const current = divisionsOf(config);
  if (!current.list.some((d) => d.roster.includes(name)) && !current.defaultRoster?.includes(name)) return config;
  const list = current.list.map((d) => ({ ...d, roster: d.roster.filter((n) => n !== name) }));
  return withDivisions(config, { ...current, list, ...(current.defaultRoster ? { defaultRoster: current.defaultRoster.filter((n) => n !== name) } : {}) });
}

/** Puts a just-added agent on each division in `ids` ("default" too) in the same config write; an unknown id is a 404 and fails the whole write. */
export function assignToDivisions(config: Config, name: string, ids: unknown): Config {
  if (ids === undefined) return config;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) fail("divisions must be an array of division ids");
  return (ids as string[]).reduce((c, id) => assignAgents(c, id, [name]).config, config);
}

/** Edits a division's text fields and manager; an empty string clears `rules`/`scope`/`purpose`. The roster changes only through assign/unassign. */
export function updateDivision(config: Config, id: string, patch: Partial<Pick<Division, "name" | "purpose" | "manager" | "rules" | "scope" | "icon" | "color">>): Config {
  const d = findDivision(config, id);
  const { rules, scope, ...kept } = { ...d, ...patch };
  const next = parseDivision({ ...kept, ...(rules ? { rules } : {}), ...(scope ? { scope } : {}) });
  assertManager(config, next);
  assertRoster(config, next.roster, next.manager);
  const current = divisionsOf(config);
  return withDivisions(config, { ...current, list: current.list.map((x) => (x.id === id ? next : x)) });
}

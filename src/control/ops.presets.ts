import { CliError } from "../cli.error.ts";
import { PROTECT_MODES } from "../policy/policy.presets.ts";
import { MODE_TEXT, MODES } from "../policy/preset.builtin.ts";
import type { PresetsResponse, PresetView } from "../server/presets.types.ts";
import type { EtagSource, Field, Op, Values } from "./control.types.ts";

// `claude-manager preset`: the permission presets of the Protection page.

const BASE = "/api/policy/presets";
const ETAG: EtagSource = { path: () => BASE, pick: (b) => b.etag as string | undefined };
const before = () => BASE;
const CONFIRM: Field = { name: "confirm", type: "bool" };
const FIELDS: Field[] = [
  { name: "mode", type: "text", values: [...MODES, "manual"], hint: "permission mode" }, { name: "protect", type: "text", values: PROTECT_MODES },
  { name: "cells", type: "list", nullable: true, hint: "agent.cap=decision,...|none" }, { name: "notes", type: "text" }, CONFIRM,
];

/** `coder.push=deny,main.web=ask` as the cells of a preset. */
function bodyOf({ cells, ...rest }: Values): Values {
  if (cells === undefined) return rest;
  const overrides: Record<string, Record<string, string>> = {};
  for (const item of (cells ?? []) as string[]) {
    const m = /^([^=]+)\.([a-z]+)=([a-z]+)$/.exec(item);
    if (!m) throw new CliError(`cells: "${item}" is not agent.capability=decision, for example coder.push=deny`, 2);
    overrides[m[1]!] = { ...(Object.hasOwn(overrides, m[1]!) ? overrides[m[1]!] : {}), [m[2]!]: m[3]! };
  }
  return { ...rest, overrides };
}

/** The active preset, the list, and what overrides it. */
export function presetListText(result: unknown): string {
  const { presets, active, current, notes, projects, why } = result as PresetsResponse;
  const now = presets.find((p) => p.id === active);
  const width = Math.max(...presets.map((p) => p.id.length));
  return [
    `Active: ${now ? `${now.name} (${now.id})` : "your own settings"}, mode ${current.label}, protection ${current.protect}`, "",
    ...presets.map((p) => `${p.id === active ? "*" : " "} ${p.id.padEnd(width)}  ${p.ready ? "" : `${p.name}. `}${p.disabled ?? p.bestFor}`), "",
    ...notes, ...(why ? [why] : []), ...projects.map((p) => `${p.name}: ${p.effect} (${p.path})`),
    "Switch: claude-manager preset use <preset>",
  ].join("\n");
}

const cellsText = (o: PresetView["overrides"]) => Object.entries(o).flatMap(([row, cells]) => Object.entries(cells).map(([cap, d]) => `${row}.${cap}=${d}`)).join(", ");

/** One preset in plain sentences. */
export function presetText(result: unknown): string {
  const p = result as PresetView & { active: boolean };
  const cells = cellsText(p.overrides);
  return [
    `${p.name} (${p.id})${p.active ? ", active" : ""}`, p.bestFor, ...(p.notes ? [p.notes] : []),
    `By itself: ${p.itself}`, `Asks: ${p.asks}`, `Never: ${p.never}`, `Mode: ${MODE_TEXT[p.mode].label}. Protection: ${p.protect}.${cells ? ` Set by hand: ${cells}.` : ""}`,
    ...(p.disabled ? [p.disabled] : []),
  ].join("\n");
}

export const PRESET_OPS: readonly Op[] = [
  { id: "preset.list", method: "GET", path: BASE, text: presetListText, summary: "Every preset, the active one, and what overrides it (auto, manual, accept-edits, plan, skip and your own); preset alone does the same" },
  { id: "preset.show", method: "GET", path: `${BASE}/:preset`, text: presetText, summary: "One preset: what Claude does by itself, asks and never does" },
  { id: "preset.use", method: "PUT", path: `${BASE}/:preset/use`, summary: "Switch to a preset for sessions started from now on, in all projects (skip needs --confirm true and your yes in a terminal)", etag: ETAG, before, fields: [CONFIRM] },
  { id: "preset.create", method: "POST", path: BASE, summary: "Create your own preset from what is in effect now, or from another one", etag: ETAG, before, body: bodyOf,
    fields: [{ name: "name", type: "text", required: true, hint: "preset name" }, { name: "from", type: "text", hint: "preset" }, ...FIELDS, { name: "use", type: "bool" }] },
  { id: "preset.edit", method: "PATCH", path: `${BASE}/:preset`, summary: "Change your own preset; the active one is applied at once", etag: ETAG, before, body: bodyOf,
    fields: [{ name: "name", type: "text", hint: "preset name" }, ...FIELDS] },
  { id: "preset.delete", method: "DELETE", path: `${BASE}/:preset`, summary: "Delete your own preset (deleting the active one switches to Auto)", etag: ETAG, before, destructive: true },
  { id: "preset.undo", method: "POST", path: `${BASE}/undo`, summary: "Put back what the last preset change replaced", etag: ETAG, before, body: () => ({}) },
];

import { CliError } from "../cli.error.ts";
import { PROTECT_MODES } from "../policy/policy.presets.ts";
import { MODES } from "../policy/preset.builtin.ts";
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

export const PRESET_OPS: readonly Op[] = [
  { id: "preset.list", method: "GET", path: BASE, summary: "Every preset, the active one, and what overrides it (auto, manual, accept-edits, plan, skip and your own)" },
  { id: "preset.show", method: "GET", path: `${BASE}/:preset`, summary: "One preset: what Claude does by itself, asks and never does" },
  { id: "preset.use", method: "PUT", path: `${BASE}/:preset/use`, summary: "Switch to a preset for sessions started from now on, in all projects (skip needs --confirm true and your yes in a terminal)", etag: ETAG, before, fields: [CONFIRM] },
  { id: "preset.create", method: "POST", path: BASE, summary: "Create your own preset from what is in effect now, or from another one", etag: ETAG, before, body: bodyOf,
    fields: [{ name: "name", type: "text", required: true, hint: "preset name" }, { name: "from", type: "text", hint: "preset" }, ...FIELDS, { name: "use", type: "bool" }] },
  { id: "preset.edit", method: "PATCH", path: `${BASE}/:preset`, summary: "Change your own preset; the active one is applied at once", etag: ETAG, before, body: bodyOf,
    fields: [{ name: "name", type: "text", hint: "preset name" }, ...FIELDS] },
  { id: "preset.delete", method: "DELETE", path: `${BASE}/:preset`, summary: "Delete your own preset (deleting the active one switches to Auto)", etag: ETAG, before, destructive: true },
  { id: "preset.undo", method: "POST", path: `${BASE}/undo`, summary: "Put back what the last preset change replaced", etag: ETAG, before, body: () => ({}) },
];

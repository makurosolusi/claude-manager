import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { changeSetting, settingOf, settingRow, type SettingRow } from "../control/config.change.ts";
import { CONFIG_ELSEWHERE, SETTINGS } from "../control/config.settings.ts";
import { callerOf, withOwnerYes } from "../control/control.caller.ts";
import { type CliDeps, jsonErrors } from "../control/control.cli.ts";
import { openDb } from "../db/db.schema.ts";
import type { Command } from "./command.types.ts";

const EXIT_USAGE = 2;
const USAGE = `Usage: claude-manager config <subcommand>

  config list [--json]
      Every setting: value, allowed values, default, what it does and when it applies
  config get <key> [--json]
      One setting
  config set <key> <value> [--dry-run] [--json]
      Change it, with the same effects as the page (agents re-rendered, policy recompiled, host told)
  config reset <key> [--dry-run] [--json]
      Back to the default

Keys:
${SETTINGS.map((s) => `  ${s.key.padEnd(30)} ${s.summary}`).join("\n")}

Set elsewhere: ${Object.entries(CONFIG_ELSEWHERE).filter(([k]) => k !== "smart" && k !== "tiers").map(([k, v]) => `${k} (${v})`).join(", ")}.
"none" clears a setting that can be empty. A change made from an agent session is recorded (Protection page, "What happened").
Exit codes: 0 done, 1 failed or refused, 2 wrong usage.`;

const show = (v: unknown) => (v === null ? "none" : Array.isArray(v) ? (v.length ? v.join(",") : "(empty)") : String(v));
const line = (r: SettingRow) => `${r.key} = ${show(r.value)}\n    ${r.summary}. Allowed: ${r.allowed}. Default: ${show(r.default)}. Applies: ${r.applies}.`;
const usage = (problem: string) => new CliError(`config: ${problem}\n\n${USAGE}`, EXIT_USAGE);

/** Runs `claude-manager config ...`; returns the exit code. */
export async function runConfig(args: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => void console.log(t));
  return jsonErrors(args.includes("--json"), out, async () => {
    const { values: v, positionals: [sub, key, value, ...extra] } = parseArgs({ args, allowPositionals: true, options: { json: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false } } });
    if (extra.length || (value !== undefined && sub !== "set") || (key !== undefined && sub === "list")) throw usage("too many arguments");
    if (sub === "list" || sub === "get") {
      const config = await loadConfig();
      const rows = (sub === "get" ? [settingOf(key)] : SETTINGS).map((s) => settingRow(s, config));
      if (v.json) out(JSON.stringify(sub === "get" ? { ok: true, setting: rows[0] } : { ok: true, settings: rows }));
      else for (const r of rows) out(line(r));
      return 0;
    }
    if (sub !== "set" && sub !== "reset") throw usage(sub ? `unknown subcommand "${sub}"` : "missing subcommand");
    const s = settingOf(key);
    if (sub === "set" && value === undefined) throw new CliError(`missing value\nUsage: claude-manager config set ${s.key} <${settingRow(s, await loadConfig()).allowed}>`, EXIT_USAGE);
    const db = openDb();
    try {
      const caller = callerOf(deps.env);
      const r = await withOwnerYes(caller, deps.ask, () => changeSetting(s.key, sub === "set" ? { value } : null, { db, caller, dryRun: v["dry-run"] }));
      if (v.json) out(JSON.stringify(r));
      else if (r.dryRun) out(`${r.key}: ${show(r.from)} -> ${show(r.to)} (dry run, nothing changed)`);
      else out(`${r.key}: ${r.changed ? `${show(r.from)} -> ${show(r.to)}` : `already ${show(r.to)}`}. Applies: ${r.applies}.`);
      return 0;
    } finally {
      db.close();
    }
  });
}

export const configCommand: Command = { name: "config", summary: "List, read, change or reset any setting", usage: USAGE, run: (args) => runConfig(args) };

// The three files of the claude-manager mod (PLAN/14 §2.1 shapes), embedded in the binary as text.
import pkg from "../../package.json" with { type: "json" };
import registerJs from "./register.js" with { type: "text" };

/** Install dir name under `appDir()/mod/`. */
export const MOD_DIR_NAME = "claude-manager";
/** The plugin's name: `validate` reserves names starting with `claude-`, so it can't be the dir's. */
export const MOD_PLUGIN_NAME = "cm-smart";

/** `.claude-plugin/plugin.json`: `author` is required for `claude plugin validate --strict` (PLAN/14 S1). */
export const PLUGIN_JSON = `${JSON.stringify(
  {
    name: MOD_PLUGIN_NAME,
    version: pkg.version,
    description: "claude-manager: subagent routing, plan-mode model guard and the terminal budget gate",
    author: { name: "claude-manager" },
    license: pkg.license,
  },
  null,
  2,
)}\n`;

/** `hooks/hooks.json`: one module path, relative to this file. */
export const HOOKS_JSON = `${JSON.stringify({ modules: ["./register.js"] }, null, 2)}\n`;

export const REGISTER_JS: string = registerJs;

/** Plugin-relative path → content, in a fixed order (the hash covers them in this order). */
export const MOD_FILES: ReadonlyArray<readonly [string, string]> = [
  [".claude-plugin/plugin.json", PLUGIN_JSON],
  ["hooks/hooks.json", HOOKS_JSON],
  ["hooks/register.js", REGISTER_JS],
];

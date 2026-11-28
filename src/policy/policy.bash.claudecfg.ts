// Claude Code's own config as host control: a worker that rewrites it can drop the policy hook or add `Bash(*)`, and the
// dashboard's write token is one `curl` away. Text rules only; the `claude plugin|mcp` launch rule lives with the launcher code.

/** Config files as whole path tokens (`~/.claude/settings.json`, `/x/.mcp.json`); `.claude.jsonl` and bare `settings.json` don't count. */
const CONFIG_FILE_RE =
  /(?:^|[\s/=<>@:,(`~])(?:\.claude\/settings(?:\.local)?\.json|managed-settings(?:\.json|\.d)?|\.claude\.json|\.mcp\.json)(?=$|[\s/;&|()<>`,:])/;
/** The dashboard's token endpoint and header: whoever holds it can write through the API. */
const DASHBOARD_TOKEN_RE = /\/api\/session|x-cm-token/;
/** Mutating `claude plugin(s)` / `claude mcp` subcommands; `list`, `get` and `validate` stay read-only. */
const MUTATING_SUBS = ["install", "uninstall", "enable", "disable", "update", "marketplace", "add", "add-json", "add-from-claude-desktop", "remove", "reset-project-choices", "prune", "configure"];

/** True when `flat` (unquoted, lowercased) names a Claude Code config file or the dashboard token endpoint. */
export const namesClaudeConfig = (flat: string) => CONFIG_FILE_RE.test(flat) || DASHBOARD_TOKEN_RE.test(flat);

/** True when a `claude` launch's argument words (leading env assignments already dropped) are a mutating plugin/mcp call. */
export const isClaudeConfigCall = (ws: string[]) => ["plugin", "plugins", "mcp"].includes(ws[0] ?? "") && MUTATING_SUBS.includes(ws[1] ?? "");

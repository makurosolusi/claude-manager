import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { callerOf, terminalAsk, withOwnerYes } from "../control/control.caller.ts";
import { marketRefreshTick } from "../host/market.refresh.tick.ts";
import { inspectMarket } from "../market/market.client.ts";
import { addMarketEntry, removeMarketEntry } from "../market/market.config.ts";
import { asCliError } from "../market/market.error.ts";
import { marketFireBuild } from "../market/market.fire.ts";
import { marketHireBuild, planHire, type MarketHirePreview } from "../market/market.hire.ts";
import { marketUpdateBuild, planUpdate, type UpdatePreview } from "../market/market.update.ts";
import { fingerprint } from "../market/market.verify.ts";
import { makeMarketReads, pickMarket } from "../server/market.read.api.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { PUBLISH_USAGE, publishVerbs } from "./market.publish.command.ts";

const USAGE = `Usage: claude-manager market <add|list|remove|search|show|hire|update|fire|publish|token> [options]

  market add <url> [--yes]                  Add an agent market; shows its name and key fingerprint first (the key is pinned)
  market list [--refresh]                   Markets and the agents you hired from them; --refresh checks for updates and revocations now
  market remove <url|name>                  Forget a market (agents you hired stay)  (alias: rm)
  market search <query> [--market <name>] [--limit 20]
  market show <author/slug> [--market <name>]
  market hire <author/slug> [--market <name>] [--as <name>] [--divisions <id,...>] [--accept-code] [--yes]
                                            Verify and copy a market agent into your pool (author/slug@version pins a version); free worker agents only.
                                            It joins only the --divisions you name ("default" is the plain manager's team).
                                            A bundled skill is code that runs on your machine: its files are listed and --accept-code confirms them
  market update <name> [--keep|--take] [--accept-new-tools] [--accept-code] [--allow-downgrade] [--yes]
                                            Update a hired agent; an edited copy needs --keep (keep yours) or --take (yours is backed up)
                                            If the newest version was withdrawn, you keep yours; --allow-downgrade installs the market's latest instead
  market fire <name> [--force] [--yes]      Remove an agent hired from a market; --force removes an edited one (backed up first)
${PUBLISH_USAGE}

  Every command takes --json. Agents run with your tools: review the preview before you hire.

Examples:
  claude-manager market add https://agents.example.com
  claude-manager market hire acme/code-reviewer --yes`;

const OPTIONS = {
  yes: { type: "boolean", default: false }, json: { type: "boolean", default: false }, refresh: { type: "boolean", default: false },
  market: { type: "string" }, as: { type: "string" }, divisions: { type: "string" }, limit: { type: "string" }, keep: { type: "boolean", default: false },
  take: { type: "boolean", default: false }, force: { type: "boolean", default: false }, "accept-new-tools": { type: "boolean", default: false }, "accept-code": { type: "boolean", default: false }, "allow-downgrade": { type: "boolean", default: false },
  division: { type: "string" }, "dry-run": { type: "boolean", default: false }, bump: { type: "string" }, link: { type: "boolean", default: false },
} as const;
const SEARCH_LIMIT = 20;

type Out = (line: string) => void;
const ask = (question: string, yes: boolean, what: string): boolean => {
  if (yes) return true;
  const asker = terminalAsk();
  if (!asker) throw new CliError(`${what}; pass --yes when not on a terminal`);
  return asker(question);
};
const risky = (tools: { name: string; risk: string }[] | null): string => (tools ? tools.map((t) => (t.risk === "high" ? `${t.name} [risky]` : t.name)).join(", ") : "all tools except Agent [risky]");
const stamp = (r: { revoked: unknown; update: boolean; edited: boolean; disabled: boolean }) =>
  [r.revoked ? "REVOKED" : "", r.disabled ? "disabled" : "", r.update ? "update available" : "", r.edited ? "edited" : ""].filter(Boolean).join(", ");

function showCode(code: { files: { path: string; size: number; mode: string }[]; totalBytes: number } | undefined, out: Out): void {
  if (!code) return;
  out(`  Contains code that runs on your machine: ${code.files.length} files, ${code.totalBytes} bytes`);
  for (const f of code.files) out(`    ${f.path}  ${f.size} bytes  ${f.mode}`);
}

function showHire(p: MarketHirePreview, out: Out): void {
  out(`Hire ${p.market.id}@${p.market.version} from ${p.market.name} as "${p.name}"${p.market.stale ? " (market unreachable: cached copy)" : ""}`);
  out(`  tier: ${p.tier}\n  tools: ${risky(p.tools)}\n  prompt: ${p.promptWords} words\n  Agents run with your tools. Review before hiring.`);
  if (p.dropped.length) out(`  not copied: ${p.dropped.join(", ")}`);
  if (p.droppedTools.length) out(`  unknown tools left out: ${p.droppedTools.join(", ")}`);
  showCode(p.code, out);
}

function showUpdate(p: UpdatePreview, out: Out): void {
  out(`Update "${p.name}" ${p.from} -> ${p.to}\n  tools: ${risky(p.tools)}${p.toolsAdded.length ? `\n  adds tools: ${p.toolsAdded.join(", ")} [risky]` : ""}`);
  const c = p.codeChanged;
  if (c && (c.added.length || c.removed.length || c.changed.length))
    out(`  skill files: ${[...c.added.map((x) => `+${x}`), ...c.removed.map((x) => `-${x}`), ...c.changed.map((x) => `~${x}`)].join(" ")}${p.codeConsent ? "  [code changes: --accept-code]" : ""}`);
  showCode(p.code, out);
  if (p.edited) out("  your copy was edited: --keep keeps your text, --take uses the market's (yours is backed up)");
}

async function apply<T>(build: Parameters<typeof applyConfig>[0]): Promise<{ applied: number }> {
  const caller = callerOf();
  return withOwnerYes(caller, undefined, () => applyConfig(build, { caller }));
}

type Values = ReturnType<typeof parse>["values"];
const parse = (args: string[]) => parseArgs({ args, allowPositionals: true, options: OPTIONS });
const one = (pos: string[], what: string): string => {
  if (pos.length !== 1) throw usageError("market", `give exactly one ${what}`, USAGE);
  return pos[0]!;
};

type Verb = (pos: string[], v: Values, out: Out) => Promise<unknown>;
const VERBS: Record<string, Verb> = {
  async add(pos, v, out) {
    const c = await inspectMarket(one(pos, "<url>")).catch((err) => { throw asCliError(err); });
    const fp = fingerprint(c.entry.publicKey);
    out(`${c.entry.name} (${c.entry.url})\n  signing key ${c.entry.keyId}, fingerprint ${fp}`);
    if (!ask("Trust this market and pin its key? [y/N]", v.yes, "add needs a confirmation")) throw new CliError("Cancelled, nothing changed.");
    await addMarketEntry(c.entry);
    out(`added market ${c.entry.name}`);
    return { name: c.entry.name, url: c.entry.url, fingerprint: fp };
  },

  async list(_pos, v, out) {
    const refreshed = v.refresh ? await marketRefreshTick({ log: (l) => console.error(l) }) : [];
    const reads = makeMarketReads();
    const { markets } = await reads.markets();
    const { items } = await reads.installed();
    if (!markets.length) out("no markets added; try: claude-manager market add <url>");
    for (const m of markets) out(`${m.name}  ${m.url}  key ${m.fingerprint}  ${m.agents} agents${m.fetchedAt ? `  checked ${m.fetchedAt}` : ""}`);
    for (const i of items) out(`  ${i.name}  ${i.id}@${i.version}${i.latest && i.update ? ` -> ${i.latest}` : ""}  ${stamp(i)}`.trimEnd());
    for (const r of refreshed.filter((x) => !x.ok)) out(`  ${r.name}: refresh failed: ${r.error}`);
    return { markets, installed: items, refreshed };
  },

  async remove(pos, _v, out) {
    const hit = await removeMarketEntry(one(pos, "<url|name>"));
    out(`removed market ${hit.name}; agents you hired from it stay`);
    return { removed: hit.name };
  },

  async search(pos, v, out) {
    const q = new URLSearchParams({ q: pos.join(" "), limit: v.limit ?? String(SEARCH_LIMIT) });
    if (v.market) q.set("market", v.market);
    const page = await makeMarketReads().agents(new URL(`http://local/?${q}`));
    for (const a of page.items) out(`${a.id}  ${a.latestVersion}  ${a.downloads} downloads  ${a.rating.average ?? "-"}/5  ${a.title}: ${a.summary}  [${a.tools.join(", ")}]${a.installed ? `  (hired as ${a.installed.name})` : ""}`);
    if (!page.items.length) out(`nothing found on ${page.market.name}`);
    if (page.stale) out(`(${page.market.name} is unreachable: cached results)`);
    return page;
  },

  async show(pos, v, out) {
    const d = await makeMarketReads().detail(new URL(`http://local/?${v.market ? `market=${encodeURIComponent(v.market)}` : ""}`), one(pos, "<author/slug>"));
    const a = d.agent;
    out(`${a.id}  ${a.latestVersion}  by ${a.author.handle}${a.author.verified ? " (verified)" : ""}  ${a.license}\n${a.title}: ${a.summary}\n  tools: ${a.tools.join(", ")}\n  ${a.downloads} downloads, rating ${a.rating.average ?? "-"} (${a.rating.count})`);
    for (const r of d.revoked) out(`  REVOKED ${r.version ?? "all versions"}: ${r.reason}`);
    for (const r of d.reviews?.items.slice(0, 3) ?? []) out(`  review ${r.rating}/5 by ${r.handle}: ${r.body.slice(0, 120)}`);
    for (const w of d.warnings) out(`  (${w})`);
    return d;
  },

  async hire(pos, v, out) {
    const [id, version] = one(pos, "<author/slug>[@version]").split("@") as [string, string | undefined];
    const market = pickMarket((await loadConfig()).markets ?? [], v.market ?? null);
    const plan = await planHire(market, id, { version, as: v.as });
    showHire(plan.preview, out);
    if (!ask("Hire it? [y/N]", v.yes, "hire needs a confirmation")) throw new CliError("Cancelled, nothing changed.");
    const { build, done } = marketHireBuild(plan, v.as, v.divisions?.split(",").filter(Boolean), v["accept-code"], callerOf());
    const { applied } = await apply(build);
    out(`hired ${done.name} (${id}@${plan.version}); re-applied ${applied} install(s)`);
    if (done.mapped?.dropped.length) out(`not copied: ${done.mapped.dropped.join(", ")}`);
    return { name: done.name, id, version: plan.version, dropped: done.mapped?.dropped ?? [] };
  },

  async update(pos, v, out) {
    if (!pos.length) {
      const rows = await marketRefreshTick({ log: (l) => console.error(l) });
      const due = rows.flatMap((r) => r.updates.map((u) => `${r.name}: ${u.id} ${u.installed} -> ${u.latest}`));
      due.forEach((l) => out(l));
      out(due.length ? "update one with: claude-manager market update <name>" : "all market agents are up to date");
      return { results: rows };
    }
    if (v.keep && v.take) throw usageError("market", "--keep and --take exclude each other", USAGE);
    const plan = await planUpdate(one(pos, "<name>"), undefined, {}, { allowDowngrade: v["allow-downgrade"] });
    showUpdate(plan.preview, out);
    if (!ask("Update it? [y/N]", v.yes, "update needs a confirmation")) throw new CliError("Cancelled, nothing changed.");
    const { build, done } = marketUpdateBuild(plan, v.keep ? "keep" : v.take ? "take" : undefined, v["accept-new-tools"], v["accept-code"], callerOf());
    const { applied } = await apply(build);
    out(`${v.keep ? "kept your text of" : "updated"} ${plan.install.name} -> ${plan.preview.to}; re-applied ${applied} install(s)${done.backup || done.bundleBackup ? "; your copy was backed up" : ""}`);
    return { name: plan.install.name, version: plan.preview.to, backedUp: done.backup !== undefined, skillBackedUp: done.bundleBackup !== undefined };
  },

  async fire(pos, v, out) {
    const name = one(pos, "<name>");
    if (!ask(`Fire "${name}"? Its agent file is removed. [y/N]`, v.yes, "fire needs a confirmation")) throw new CliError("Cancelled, nothing changed.");
    const { build, done } = marketFireBuild(name, v.force);
    const { applied } = await apply(build);
    out(`fired ${name}; re-applied ${applied} install(s)${done.backup || done.bundleBackup ? "; the edited copy was backed up" : ""}`);
    return { name, backedUp: done.backup !== undefined, skillBackedUp: done.bundleBackup !== undefined };
  },
};
VERBS.rm = VERBS.remove!;
Object.assign(VERBS, publishVerbs());

export const marketCommand: Command = {
  name: "market",
  summary: "Browse agent markets and hire, update or fire agents from them",
  usage: USAGE,
  async run(args) {
    const { values, positionals } = parse(args);
    const [verb, ...rest] = positionals;
    const run = verb ? VERBS[verb] : undefined;
    if (!run) throw usageError("market", verb ? `unknown subcommand "${verb}"` : "give a subcommand", USAGE);
    const result = await run(rest, values, values.json ? () => {} : (l) => console.log(l));
    if (values.json) console.log(JSON.stringify({ ok: true, op: `market.${verb === "rm" ? "remove" : verb}`, result }));
    return 0;
  },
};

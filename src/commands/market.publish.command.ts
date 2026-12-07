import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { auditChange, callerOf, terminalAsk } from "../control/control.caller.ts";
import { connectMarketToken, readMarketCredential, removeMarketToken } from "../market/market.credentials.ts";
import { previewPackPublish, publishDivision, type PackPreview, type PackPublishResult } from "../market/market.publish.pack.ts";
import { previewAgentPublish, publishAgent, type AgentPreview, type AgentPublishResult } from "../market/market.publish.ts";
import type { MarketDeps } from "../market/market.types.ts";
import { assertAgentMayPublish, ownerOnly } from "../policy/policy.owner.ts";
import { findMarket } from "../market/market.config.ts";
import { pickMarket } from "../server/market.read.api.ts";
import { readStdin } from "./hook.stdin.ts";

// `market publish` and `market token`, wired into market.command.ts. The token is read from stdin or a hidden prompt,
// never argv (a command line is visible to every process and kept in shell history).

export const PUBLISH_USAGE = `  market publish <agent> [--market <name>] [--dry-run] [--yes] [--bump major] [--link]
  market publish --division <division> [--market <name>] [--dry-run] [--yes] [--bump major] [--link]
                                            Publish your own agent or division; shows exactly what is uploaded first.
                                            A manager may publish only after the owner turns on "Let the manager publish" (config marketAgentPublish)
                                            --link updates your agent of the same name already on the market
  market token set|clear [--market <name>]  Save (from stdin or a hidden prompt, never the command line) or forget your publish token`;

export interface PublishValues { division?: string; market?: string; "dry-run"?: boolean; yes?: boolean; bump?: string; link?: boolean }
type Out = (line: string) => void;
export interface PublishDeps { market?: MarketDeps; readToken?: () => Promise<string>; ask?: ((q: string) => boolean) | null }

const TOKEN_MAX_BYTES = 4096;
export const UNKNOWN_MARKET = "Unknown market. The token is read from stdin; don't pass it as an argument.";

/** Reads a line without echo on a terminal; else the whole of stdin. */
async function readTokenDefault(): Promise<string> {
  if (!process.stdin.isTTY) return (await readStdin(TOKEN_MAX_BYTES)).trim();
  process.stderr.write("Market publish token (input hidden): ");
  return new Promise((resolve, reject) => {
    let text = "";
    const stdin = process.stdin;
    const done = (fn: () => void) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      fn();
    };
    const onData = (buf: Buffer) => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return done(() => resolve(text));
        if (ch === "\u0003") return done(() => reject(new CliError("Cancelled, nothing changed.")));
        if (ch === "\u007f" || ch === "\b") text = text.slice(0, -1);
        else if (ch >= " ") text += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

function showAgent(p: AgentPreview, out: Out): void {
  out(`${p.action === "unchanged" ? "Nothing to publish" : `Publish ${p.local} as ${p.id ?? p.slug} v${p.version} (${p.action})`}`);
  out(`  listing: ${p.listing.title} | ${p.listing.category} | ${p.listing.license}`);
  out(`  lint: ${p.lint ? (p.lint.ok ? `ok (quality ${p.lint.quality ?? "-"})` : `refused: ${[p.lint.error, ...p.lint.issues].filter(Boolean).map((i) => i!.message).join("; ")}`) : "not run (no publish token)"}`);
  if (p.files.length) out(`  skill files (${p.files.length}):`);
  if (p.ignored?.length) out(`  ignored: ${p.ignored.join(", ")}`);
  for (const f of p.files) out(`    ${f.path}  ${f.size} bytes  ${f.mode}  sha256 ${f.sha256}`);
  for (const f of p.scrub) out(`  ${f.level === "refuse" ? "REMOVE" : "check"} ${f.rule} at ${f.where}:${f.line}: ${f.excerpt}`);
}

function showPack(p: PackPreview, out: Out): void {
  out(`${p.action === "unchanged" ? "Nothing to publish" : `Publish division ${p.divisionId} as ${p.id ?? p.slug} v${p.version} (${p.action})`}`);
  for (const m of p.members) showAgent(m, (l) => out(`  ${l}`));
  out("  team:");
  for (const r of p.roster) out(`    ${r.name}: ${r.source}${r.listingId ? ` ${r.listingId}@${r.version ?? "?"}` : r.version ? ` (claude-manager ${r.version})` : ""}`);
  for (const n of p.notIncluded) out(`  left out: ${n.name} (${n.reason})`);
  for (const w of p.warnings) out(`  note: ${w}`);
  for (const f of p.scrub) out(`  ${f.level === "refuse" ? "REMOVE" : "check"} ${f.rule} at ${f.where}:${f.line}: ${f.excerpt}`);
}

function showResult(r: AgentPublishResult | PackPublishResult, out: Out): void {
  if (r.outcome === "published") out(`published ${r.id} v${r.version}${"status" in r && r.status === "review" ? " (waiting for review)" : ""}`);
  else if (r.outcome === "unchanged") out(`nothing to publish: ${r.id} v${r.version} is current`);
  else if (r.outcome === "pending") out(`Waiting for review (${r.waiting.length}): ${r.waiting.join(", ")}; run the same command again once they are approved`);
  else if (r.outcome === "rate_limited") out(`the market asked to slow down${r.retryAfterSec ? `; try again in ${r.retryAfterSec}s` : ""}. Published so far: ${r.published.join(", ") || "none"}; a rerun resumes`);
  else out(`you already have "${r.slug}" on this market${"member" in r ? ` (member ${r.member})` : ""}; run again with --link to publish onto it`);
}

const confirm = (deps: PublishDeps, yes: boolean | undefined): boolean => {
  if (yes) return true;
  const asker = deps.ask === undefined ? terminalAsk() : deps.ask;
  if (!asker) throw new CliError("publish needs a confirmation; pass --yes when not on a terminal");
  return asker("Upload exactly this? [y/N]");
};

/** The `publish` and `token` verbs; `deps` are injectable for tests. */
export function publishVerbs(deps: PublishDeps = {}) {
  const marketOf = async (wanted: string | undefined) => pickMarket((await loadConfig()).markets ?? [], wanted ?? null);
  return {
    async publish(pos: string[], v: PublishValues, out: Out): Promise<unknown> {
      if (Boolean(v.division) === Boolean(pos.length) || pos.length > 1) throw new CliError("give one <agent> or --division <id>");
      if (v.bump !== undefined && v.bump !== "major") throw new CliError('--bump: only "major" (minor and patch follow from the change)');
      const caller = callerOf();
      const market = await marketOf(v.market);
      if (!v["dry-run"]) assertAgentMayPublish(await loadConfig(), caller, { major: v.bump === "major", hasToken: readMarketCredential(market.url) !== undefined });
      const opts = { major: v.bump === "major", link: v.link };
      const preview = v.division ? await previewPackPublish(market, v.division, opts, deps.market) : await previewAgentPublish(market, pos[0]!, opts, deps.market);
      if (v.division) showPack(preview as PackPreview, out);
      else showAgent(preview as AgentPreview, out);
      if (v["dry-run"] || preview.action === "unchanged") return { preview };
      if (!confirm(deps, v.yes)) throw new CliError("Cancelled, nothing changed.");
      const sha = { ...opts, previewSha: preview.previewSha };
      const name = `${v.division ?? pos[0]}@${preview.version}`;
      let result: AgentPublishResult | PackPublishResult;
      try {
        result = v.division ? await publishDivision(market, v.division, sha, deps.market) : await publishAgent(market, pos[0]!, sha, deps.market);
      } catch (err) {
        auditChange(caller, `market-publish:${name}`, false);
        throw err;
      }
      auditChange(caller, `market-publish:${name}`, result.outcome === "published");
      showResult(result, out);
      return { result };
    },

    async token(pos: string[], v: PublishValues, out: Out): Promise<unknown> {
      const [action, wanted, ...extra] = pos;
      if (action !== "set" && action !== "clear") throw new CliError("market token: give set or clear");
      ownerOnly(callerOf(), "set the market publish token");
      const markets = (await loadConfig()).markets ?? [];
      const named = wanted ?? v.market;
      // A word that names no market may be a pasted token: it is refused without being repeated anywhere.
      const found = named === undefined ? undefined : findMarket(markets, named);
      if (extra.length || (named !== undefined && !found)) throw new CliError(UNKNOWN_MARKET);
      const market = found ?? pickMarket(markets, null);
      if (action === "clear") {
        const removed = removeMarketToken(market.url);
        out(removed ? `forgot the publish token for ${market.name}` : `no publish token saved for ${market.name}`);
        return { removed };
      }
      const view = await connectMarketToken(market, await (deps.readToken ?? readTokenDefault)(), deps.market);
      out(`saved the publish token for ${market.name} (account ${view.handle})`);
      return { token: view };
    },
  };
}

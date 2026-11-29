// What an owner order may cover (v1.0.0): the owner-only families a command needs, and the narrow command shapes an
// order lifts (M1 push scope, M2 whitelists). Anything off these shapes falls back to the owner-only ask.
// Hook fast path: the bash text helpers only.
import { stripCommitMessages } from "./policy.bash.commit.ts";
import { unquote } from "./policy.bash.host.ts";
import type { OrderAction } from "./policy.orders.ts";

const WORD_SPLIT_RE = /[\s;&|()<>$`{}=,:/]+/; // as policy.bash.ts `words`
const FAMILY: Record<string, OrderAction> = {
  push: "push", "send-pack": "push", dcommit: "push", release: "release", publish: "publish", deploy: "deploy", vercel: "deploy",
};
const TAG_FLAGS = ["--tags", "--follow-tags"];

/**
 * The order families an owner-only command needs: `git push` -> push (plus tags with `--tags`/`--follow-tags`),
 * `gh release` -> release, `npm pub…` -> publish, `vercel`/`deploy` -> deploy, `gh … merge|sync` -> merge. Null when
 * it names another owner-only word (`unpublish`, a snapshot extra), which no order lifts.
 */
export function commandFamilies(cmd: string, tokens: Set<string>): OrderAction[] | null {
  const ws = unquote(stripCommitMessages(cmd)).toLowerCase().split(WORD_SPLIT_RE).filter(Boolean);
  const out = new Set<OrderAction>();
  for (const w of ws) {
    const tail = w.slice(w.lastIndexOf("-") + 1);
    const f = FAMILY[w] ?? FAMILY[tail];
    if (f) out.add(f);
    else if (ws.includes("npm") && w.length >= 3 && "unpublish".startsWith(w)) return null;
    else if (ws.includes("npm") && w.length >= 2 && "publish".startsWith(w)) out.add("publish");
    else if (tokens.has(w) || tokens.has(tail)) return null;
  }
  if (ws.includes("gh") && ws.some((w) => w === "merge" || w === "sync")) out.add("merge");
  if (out.has("push") && ws.some((w) => TAG_FLAGS.includes(w))) out.add("tags");
  return out.size ? [...out] : null;
}

/** A configured remote's name: no URL (`://`, `user@host:`), no path (`/`, `.`), so a push can't go to an address. */
const REMOTE_NAME_RE = /^[a-z0-9_][\w.-]*$/;
export const isRemoteName = (r: string): boolean => REMOTE_NAME_RE.test(r) && !r.includes("..");

/**
 * The only push flags an order covers, exactly as written: git accepts any unambiguous prefix of a long option
 * (`--del` = `--delete`, `--mirro`, `--rep=`), so a denylist can't hold. Everything else (force, delete, mirror, prune,
 * --repo, --receive-pack, clusters like `-uf`, unknown flags) asks.
 */
const PUSH_FLAGS = new Set([
  "-u", "--set-upstream", "--tags", "--follow-tags", "--atomic", "-q", "--quiet", "-v", "--verbose", "-n", "--dry-run",
]);
/** Push flags whose value is the next word (not a remote or refspec). */
const PUSH_VALUE_FLAGS = ["-o", "--push-option"];
const pushFlagOk = (w: string) => PUSH_FLAGS.has(w) || PUSH_VALUE_FLAGS.includes(w) || w.startsWith("--push-option=");
/** A refspec naming a tag: `refs/tags/x`, `v1.2.3`, `1.2`. */
const TAG_REF_RE = /^(?:refs\/tags\/.+|v?\d+(?:\.\d+)+(?:[-+][\w.]+)?)$/;

/** The positional words of `git push` args (flag values skipped), as [lowercased, as written]; null on a flag no order covers. */
function pushWords(args: string[], orig: string[]): [string, string][] | null {
  const pos: [string, string][] = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (!w.startsWith("-")) pos.push([w, orig[i] ?? w]);
    else if (!pushFlagOk(w)) return null;
    else if (PUSH_VALUE_FLAGS.includes(w)) i++; // -o <push option>: the value is not a remote
  }
  return pos;
}

/**
 * `git push [flags] [remote [refspec…]]` within M1: push (+ tags with a tag flag, a tag-looking ref, or a ref
 * `isTag` finds under refs/tags), else null.
 */
function pushShape(args: string[], orig: string[], remote: string | undefined, isTag: (ref: string) => boolean): OrderAction[] | null {
  const pos = pushWords(args, orig);
  if (!pos) return null;
  let tags = args.some((w) => TAG_FLAGS.includes(w));
  const [target, ...refs] = pos.map(([w]) => w);
  if (target === undefined ? remote !== undefined : !isRemoteName(target) || (remote !== undefined && target !== remote)) return null;
  for (const [i, r] of refs.entries()) {
    if (r.startsWith("+") || r.includes(":")) return null; // forced or remote-named refspec
    if (r === "tag" || TAG_REF_RE.test(r) || isTag(pos[i + 1]![1])) tags = true;
  }
  return tags ? ["push", "tags"] : ["push"];
}

/** The remote a `git push` names (first positional; flag values skipped), or undefined for a bare push or another command. */
export function pushTarget(cmd: string): string | undefined {
  const ws = unquote(stripCommitMessages(cmd)).trim().toLowerCase().split(/\s+/);
  if (ws[0] !== "git" || ws[1] !== "push") return undefined;
  for (let i = 2; i < ws.length; i++) {
    if (PUSH_VALUE_FLAGS.includes(ws[i]!)) i++;
    else if (!ws[i]!.startsWith("-")) return ws[i];
  }
  return undefined;
}

const GH_REPO =(w: string) => w === "-r" || w === "--repo" || w.startsWith("--repo=");
const PLAIN_FLAG_RE = /^--?[a-z][a-z-]*$/;

/**
 * The families `cmd` needs when it is one of the command shapes an order covers; else null. Push: M1 above. Deploy:
 * `vercel` / `vercel deploy` with only `--prod`/`--yes`. Release: `gh release create|upload|edit`. Merge: `gh pr merge`
 * (not `--admin`). Publish: `npm|bun|cargo publish` with plain flags only. `gh` never with `--repo`. `remote`: the one
 * the owner named, which the push must name too. `isTag`: whether a pushed ref (as written) is a tag in the repo.
 */
export function orderShape(cmd: string, remote?: string, isTag: (ref: string) => boolean = () => false): OrderAction[] | null {
  const orig = unquote(stripCommitMessages(cmd)).trim().split(/\s+/);
  const ws = orig.map((w) => w.toLowerCase());
  const [a = "", b = "", c = ""] = ws;
  if (a === "git" && b === "push") return pushShape(ws.slice(2), orig.slice(2), remote, isTag);
  if (a === "vercel") return ws.slice(b === "deploy" ? 2 : 1).every((w) => w === "--prod" || w === "--yes") ? ["deploy"] : null;
  if (a === "gh" && b === "release" && ["create", "upload", "edit"].includes(c)) return ws.some(GH_REPO) ? null : ["release"];
  if (a === "gh" && b === "pr" && c === "merge") return ws.some((w) => GH_REPO(w) || w === "--admin") ? null : ["merge"];
  if (["npm", "bun", "cargo"].includes(a) && b === "publish") return ws.slice(2).every((w) => PLAIN_FLAG_RE.test(w)) ? ["publish"] : null;
  return null;
}

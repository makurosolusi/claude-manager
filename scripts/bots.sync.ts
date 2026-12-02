/**
 * Copies the bot kit (src/web/bots/*, plus src/bots/bot.ids.ts it imports) into agent-market's src/web/bots/, replacing what is there, plus a SOURCE file
 * naming this repo's commit. The kit is edited here only; re-run this after every change.
 * Usage: bun scripts/bots.sync.ts [path-to-agent-market]   (default ../agent-market)
 */
import { cp, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const target = resolve(process.argv[2] ?? join(root, "..", "agent-market"));
const from = join(root, "src", "web", "bots");
const to = join(target, "src", "web", "bots");

if (!(await Bun.file(join(target, "package.json")).exists())) throw new Error(`sync bots: ${target} is not a project folder (no package.json)`);
const git = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root });
if (git.exitCode !== 0) throw new Error(`sync bots: git rev-parse in ${root} failed: ${git.stderr.toString().trim()}`);
const sha = git.stdout.toString().trim();
await rm(to, { recursive: true, force: true });
await mkdir(to, { recursive: true });
await cp(from, to, { recursive: true });
// The kit's one import from outside its folder (also used by config validation); it travels with the kit.
await mkdir(join(target, "src", "bots"), { recursive: true });
await cp(join(root, "src", "bots", "bot.ids.ts"), join(target, "src", "bots", "bot.ids.ts"));
await Bun.write(join(to, "SOURCE"), `claude-manager ${sha}\nsynced by scripts/bots.sync.ts; do not edit, change claude-manager's src/web/bots and re-run the script\n`);
console.log(`synced bot kit to ${to} @ ${sha}`);

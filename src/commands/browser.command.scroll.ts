import { parseArgs } from "node:util";
import type { CliError } from "../cli.error.ts";
import { SCROLL_DIRS, scrollPage, viewportOf, type ScrollDir } from "../browser/browser.page.ts";
import { defaultSession, printFail, sessionIdArg, type BrowserIo } from "./browser.command.io.ts";

/** A page's height when the viewport cannot be read. */
const FALLBACK_PAGE_PX = 600;

/**
 * `browser scroll [up|down] [px] --slow [--session id]`: the scroll in small steps over about 2 s (browser.page.ts), each
 * one a full verb with the lock check and audit; prints scrollY before, after each step and at the end. Without --slow
 * the caller passes the command on to agent-browser as before.
 */
export async function runSlowScroll(args: string[], io: BrowserIo, usage: (problem: string) => CliError): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { slow: { type: "boolean" }, session: { type: "string" } }, allowPositionals: true });
  if (positionals.length > 2) throw usage(`scroll: unexpected "${positionals[2]}"`);
  const dir = (positionals[0] ?? "down") as ScrollDir;
  if (!SCROLL_DIRS.includes(dir)) throw usage(`scroll --slow: the direction is ${SCROLL_DIRS.join(" or ")}`);
  const px = positionals[1] === undefined ? undefined : Number(positionals[1]);
  if (px !== undefined && (!Number.isInteger(px) || px < 1)) throw usage("scroll --slow: the amount is a whole number of pixels");
  const id = sessionIdArg((values.session as string | undefined) ?? defaultSession(io.caller), io.caller, "scroll");
  const amount = px ?? (await viewportOf(id, io.deps)) ?? FALLBACK_PAGE_PX;
  const r = await scrollPage(id, dir, amount, true, io.caller, io.deps, io.sleep);
  if (r.code !== 0) return printFail({ ...r, err: `${r.err.trim()}${r.steps ? `\n(stopped after ${r.steps} steps)` : ""}` }, io);
  io.out(`scrolled ${dir} ${amount}px in ${r.steps} steps: scrollY ${r.before ?? "?"} -> ${[...r.trail].join(" -> ") || (r.after ?? "?")}${r.before === r.after ? " (the page did not move)" : ""}`);
  return 0;
}

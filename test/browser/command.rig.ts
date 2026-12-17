// Shared setup for the `browser` command tests: a fake agent-browser, a local page and the captured output of each run.
import { afterEach, beforeEach } from "bun:test";
import { runBrowser } from "../../src/commands/browser.command.ts";
import type { BrowserIo } from "../../src/commands/browser.command.io.ts";
import { start, type PageServer } from "./page.server";
import { caller, makeRig, type Rig } from "./session.deps";

export interface CommandRig {
  rig: Rig;
  site: PageServer;
  said: string[];
  errs: string[];
  /** Runs `browser <args>` as the test agent; `io` overrides the env or stdin a secret is read from. */
  run(args: string[], io?: Partial<BrowserIo>): Promise<number>;
  /** The page every test opens. */
  page(): string;
}

/** Registers the hooks and returns the context object they fill in; read its fields inside tests only. */
export function useCommandRig(): CommandRig {
  const ctx = {} as CommandRig;
  beforeEach(async () => {
    ctx.rig = makeRig();
    ctx.site = await start();
    ctx.said = [];
    ctx.errs = [];
    ctx.run = (args, io = {}) => runBrowser(args, { deps: ctx.rig.deps, caller: caller(), out: (t) => void ctx.said.push(t), err: (t) => void ctx.errs.push(t), ...io });
    ctx.page = () => `${ctx.site.url}/account`;
  });
  afterEach(async () => {
    await ctx.site.stop();
    ctx.rig.stop();
  });
  return ctx;
}

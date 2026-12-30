import { CliError } from "../cli.error.ts";
import type { Ask } from "../control/control.caller.ts";
import { wrapHook } from "../install/hook.command.form.ts";
import { liveBinPath } from "../install/live.binary.ts";
import { readDataVersions, readPrevious } from "../install/previous.binary.ts";
import { realPath } from "../storage/path.real.ts";
import { backDeps, type BackDeps, goBackBlocker, NOTHING_EARLIER, runGoBack } from "./update.back.ts";
import { assertUpdatableNow } from "./update.helper.ts";
import { withUpdateLock } from "./update.lock.ts";
import { FINAL_PHASES, type FileProgress, stderrProgress, type UpdateRunState } from "./update.progress.ts";
import { finishIn } from "./update.rollback.ts";

// `claude-manager update --back`: the same run as the dashboard's, here in the terminal. It restarts the engine and the
// dashboard itself, so there is no page to wait for.

export interface TerminalBackOptions { yes: boolean; noLink: boolean; ask: Ask | null }

export async function goBackFromTerminal(current: string, opts: TerminalBackOptions, over: Partial<BackDeps> = {}): Promise<number> {
  const target = realPath(process.execPath);
  const deps = backDeps(target, current, {
    assertReady: async () => {
      await assertUpdatableNow();
      wrapHook(liveBinPath(), []); // throws, before any write, for a path the hooks can't run from
    },
    answers: async () => true, // not asked: nothing is awaited here
    finish: () => finishIn(target, { noLink: opts.noLink }),
    previous: readPrevious,
    data: readDataVersions,
    ...over,
  });
  // Checked before asking: nobody is asked about something that will be refused.
  await deps.assertReady();
  const previous = await deps.previous();
  const blocked = goBackBlocker(current, previous, deps.data());
  if (blocked || !previous) throw new CliError(blocked ?? NOTHING_EARLIER);
  if (!opts.yes) {
    if (!opts.ask) throw new CliError("going back needs a confirmation; pass --yes when not on a terminal");
    if (!opts.ask(`Go back to ${previous.version}? Your chats and settings stay. ${current} is not offered here again. [y/N]`)) throw new CliError("Cancelled, nothing changed.");
  }
  const ui = stderrProgress();
  let last: Partial<UpdateRunState> = {};
  const p: FileProgress = {
    ...ui,
    set: (patch) => {
      last = { ...last, ...patch };
      if (patch.step && !FINAL_PHASES.includes(patch.phase ?? "starting")) ui.step(patch.step);
    },
  };
  const code = await withUpdateLock(() => runGoBack(p, { awaitDashboard: false }, deps));
  if (code === 0) console.log(`went back ${current} -> ${previous.version}`);
  else console.error(`${last.step}: ${last.error}`);
  return code;
}

/**
 * Behaviours that tests depend on without importing the file that implements them (a subprocess, a rendered page, a
 * string another module prints). A changed file matching `files` also runs `tests`. Paths are relative to the project
 * root; a test that does not exist in the project is skipped. Add an entry when CI fails on a test the selection missed.
 */
export interface AlsoRun {
  /** Why these tests depend on these files. */
  why: string;
  /** Source file paths or globs (`*` within a folder). */
  files: string[];
  tests: string[];
}

export const ALSO_RUN: AlsoRun[] = [
  {
    why: "the identity line put before a manager's first turn",
    files: ["src/host/manager.label*.ts", "src/commands/hook.lifecycle.ts", "src/host/host.brain.inject.ts", "src/host/connection.announce.ts"],
    tests: ["test/workspace.dispatch.test.ts", "test/hook.lifecycle.test.ts", "test/host.brain.inject.test.ts", "test/manager.identity.test.ts"],
  },
  {
    why: "the handoff menu, its texts and the session menus that show it",
    files: ["src/web/lib/handoff*.ts", "src/web/components/handoff.*", "src/web/components/manager.session.*", "src/web/components/managers.row.menu.tsx", "src/web/components/workspace.terminal.tsx"],
    tests: ["test/web.term.tab.test.ts", "test/web.handoff.test.ts"],
  },
  {
    why: "approvals: the queue, the audit and what the owner sees",
    files: ["src/host/approvals*.ts", "src/server/approvals.api.ts", "src/web/components/approval.*", "src/web/lib/approval.*"],
    tests: ["test/approvals.test.ts", "test/manager.approvals.test.ts", "test/manager.approvals.identity.test.ts", "test/manager.approvals.grace.test.ts", "test/manager.approvals.unattended.test.ts"],
  },
  // Rule tests read every file under a folder instead of importing it, so no import ever leads to them. Each takes a second or less.
  {
    why: "rules every page keeps: words, frames, icons, buttons, clocks",
    files: ["src/web/**/*.ts", "src/web/**/*.tsx", "src/web/**/*.css"],
    tests: ["test/web.calm.surfaces.test.ts", "test/icons.motion.test.ts", "test/web.standard.parts.test.ts", "test/web.card.buttons.test.ts", "test/web.lang.test.ts", "test/web.words.test.ts", "test/web.one.clock.test.ts", "test/web.managers.activity.test.ts", "test/tailwind.run-together.test.ts"],
  },
  {
    why: "rules all code keeps: file access, paths, windows opened, commands named, what the command line can do",
    files: ["src/**/*.ts", "src/**/*.tsx"],
    tests: ["test/fs.guard.test.ts", "test/path.real.test.ts", "test/tcc.protected.test.ts", "test/chat.window.spawns.test.ts", "test/cli.hints.test.ts", "test/control.parity.test.ts", "test/host.say.test.ts", "test/context.nudge.test.ts"],
  },
  {
    why: "the installed manager and agent files, pinned byte for byte",
    files: ["src/roles/*.ts", "src/roles/prompts/*.ts"],
    tests: ["test/install.divisions.test.ts"],
  },
  {
    why: "links in the release notes open a page",
    files: ["changes/*.md", "CHANGELOG.md", "src/web/app.routes.tsx", "src/web/lib/settings.*"],
    tests: ["test/changes.links.test.ts"],
  },
];

/** Whether `file` (relative, `/` separated) matches `pattern`. */
const matches = (pattern: string, file: string): boolean => new Bun.Glob(pattern).match(file);

/** The extra tests for the changed files, each with the entry that asked for it. */
export function alsoRunFor(changed: string[]): { test: string; why: string }[] {
  const out = new Map<string, string>();
  for (const e of ALSO_RUN) {
    if (!changed.some((c) => e.files.some((p) => matches(p, c.replace(/\\/g, "/"))))) continue;
    for (const t of e.tests) if (!out.has(t)) out.set(t, e.why);
  }
  return [...out].map(([test, why]) => ({ test, why }));
}

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { RISKY_RE } from "../src/browser/browser.gate.ts";
import { TABLES } from "../src/lang/lang.ts";
import { RISKY_NAME } from "../src/web/lib/drive.guard.ts";
import { twinsIn, WORDS } from "../src/web/lib/workspace.words.ts";
import { shownStrings } from "./shown.strings.ts";

// The page in two languages (docs/plans/indonesian-interface.md, "How to translate a component").

const SRC = join(import.meta.dir, "..", "src");

/**
 * Files (under src/web) that are translated: every word they show stands in a `words()` table. Add a file when it is done; never take one off.
 * One path per line, sorted. components/workspace.monaco.ts and lib/workspace.monaco.menu.ts stay out: Monaco's own menus are English for good
 * (docs/plans/indonesian-interface.md), and the two names the dashboard gives it ("Save", "Leave the editor") sit in those menus.
 */
const DONE: readonly string[] = [
  "components/act.mark.tsx",
  "components/activity.all.tsx",
  "components/activity.chips.tsx",
  "components/activity.outcome.tsx",
  "components/activity.team.compact.tsx",
  "components/activity.team.tsx",
  "components/agent.banner.tsx",
  "components/agent.card.tsx",
  "components/agent.cells.tsx",
  "components/agent.copy.tsx",
  "components/agent.default.banner.tsx",
  "components/agent.division.dialog.tsx",
  "components/agent.hire.dialog.tsx",
  "components/agent.menu.tsx",
  "components/agent.name.cell.tsx",
  "components/agent.notice.tsx",
  "components/agent.ops.tsx",
  "components/agent.peek.tsx",
  "components/agent.permissions.tsx",
  "components/agent.readonly.tsx",
  "components/agent.usedby.tsx",
  "components/agentfile.install.button.tsx",
  "components/agents.bulk.bar.tsx",
  "components/agents.columns.tsx",
  "components/agents.compare.tsx",
  "components/agents.hierarchy.tsx",
  "components/agents.insight.tsx",
  "components/agents.list.tsx",
  "components/agents.tabs.tsx",
  "components/agents.team.header.tsx",
  "components/answer.parts.tsx",
  "components/answers.log.tsx",
  "components/approval.actions.tsx",
  "components/approval.card.tsx",
  "components/approval.parts.tsx",
  "components/approval.question.tsx",
  "components/bgshell.drawer.tsx",
  "components/break.button.tsx",
  "components/chat.attachments.delete.tsx",
  "components/chat.attachments.select.tsx",
  "components/chat.bubble.tsx",
  "components/chat.hit.line.tsx",
  "components/chat.link.images.tsx",
  "components/chat.link.tsx",
  "components/chat.next.tsx",
  "components/chat.path.tsx",
  "components/chat.peek.tsx",
  "components/chat.peer.tsx",
  "components/chat.picture.mark.tsx",
  "components/chat.preview.tsx",
  "components/chat.system.cards.tsx",
  "components/chat.system.tsx",
  "components/chat.tool.blocks.tsx",
  "components/chat.tool.group.tsx",
  "components/claude.md.preview.tsx",
  "components/client.table.tsx",
  "components/code.scroll.tsx",
  "components/companion.subtitle.tsx",
  "components/confirm.dialog.tsx",
  "components/conversation.button.tsx",
  "components/cost.cell.tsx",
  "components/dock.expand.tsx",
  "components/dock.expanded.body.tsx",
  "components/dock.resize.tsx",
  "components/empty.state.tsx",
  "components/face.stack.tsx",
  "components/facet.filter.tsx",
  "components/files.tree.cells.tsx",
  "components/job.form.advanced.tsx",
  "components/job.form.limits.tsx",
  "components/job.form.tsx",
  "components/job.form.what.tsx",
  "components/job.form.when.tsx",
  "components/job.history.tsx",
  "components/job.picker.tsx",
  "components/job.toast.tsx",
  "components/jobs.float.list.tsx",
  "components/jobs.float.tsx",
  "components/manager.abilities.tsx",
  "components/manager.chat.composer.tsx",
  "components/manager.chat.empty.tsx",
  "components/manager.chat.list.tsx",
  "components/manager.chat.text.tsx",
  "components/manager.chat.tool.tsx",
  "components/manager.exists.dialog.tsx",
  "components/manager.model.picker.tsx",
  "components/manager.session.actions.tsx",
  "components/manager.session.brain.tsx",
  "components/manager.session.cards.tsx",
  "components/manager.session.chat.tsx",
  "components/manager.session.division.tsx",
  "components/manager.session.header.tsx",
  "components/manager.session.header.words.ts",
  "components/manager.session.health.tsx",
  "components/manager.session.menu.tsx",
  "components/manager.session.outside.tsx",
  "components/manager.session.rail.props.ts",
  "components/manager.session.rename.tsx",
  "components/manager.session.state.tsx",
  "components/manager.session.states.tsx",
  "components/manager.session.stop.tsx",
  "components/manager.session.switch.tsx",
  "components/manager.session.tabs.tsx",
  "components/manager.session.view.tsx",
  "components/manager.session.worker.list.tsx",
  "components/manager.session.worker.row.tsx",
  "components/manager.session.worker.sync.ts",
  "components/manager.session.workers.tsx",
  "components/manager.timeline.items.ts",
  "components/manager.timeline.tsx",
  "components/managers.host.health.tsx",
  "components/mic.button.tsx",
  "components/needs.act.tsx",
  "components/needs.all.tsx",
  "components/needs.badge.tsx",
  "components/needs.history.tsx",
  "components/needs.host.down.tsx",
  "components/needs.list.tsx",
  "components/needs.peek.tsx",
  "components/needs.row.tsx",
  "components/needs.swipe.tsx",
  "components/needs.view.tsx",
  "components/notes.author.tsx",
  "components/notes.body.tsx",
  "components/notes.filter.tsx",
  "components/notes.float.note.tsx",
  "components/notes.group.tsx",
  "components/notes.list.tsx",
  "components/notes.new.tsx",
  "components/notice.row.tsx",
  "components/pager.tsx",
  "components/paginated.list.tsx",
  "components/panel.section.tsx",
  "components/people.list.tsx",
  "components/people.view.tsx",
  "components/policy.authority.scope.tsx",
  "components/policy.decisions.tsx",
  "components/policy.request.card.tsx",
  "components/presence.menu.tsx",
  "components/presence.pill.tsx",
  "components/protection.card.tsx",
  "components/protection.cells.tsx",
  "components/protection.notices.tsx",
  "components/read.error.tsx",
  "components/readonly.chip.tsx",
  "components/recording.panel.tsx",
  "components/recording.start.tsx",
  "components/recording.text.tsx",
  "components/recording.wave.tsx",
  "components/reminder.bars.tsx",
  "components/reminder.chips.tsx",
  "components/reminder.empty.tsx",
  "components/reminder.filters.tsx",
  "components/reminder.history.tsx",
  "components/reminder.item.tsx",
  "components/reminder.line.tsx",
  "components/reminder.list.tsx",
  "components/reminder.modal.tsx",
  "components/reminder.quick.add.tsx",
  "components/reminder.sheet.tsx",
  "components/reminder.snooze.menu.tsx",
  "components/reminders.badge.tsx",
  "components/reminders.float.list.tsx",
  "components/reminders.float.tsx",
  "components/reminders.recent.tsx",
  "components/request.similar.tsx",
  "components/request.usual.tsx",
  "components/requests.columns.tsx",
  "components/requests.grouped.tsx",
  "components/requests.table.tsx",
  "components/screenshot.button.tsx",
  "components/shell.sidebar.tsx",
  "components/shell.system.details.tsx",
  "components/shell.system.tsx",
  "components/show.more.tsx",
  "components/show.toast.tsx",
  "components/sleep.panel.tsx",
  "components/speech.buttons.tsx",
  "components/speech.controls.tsx",
  "components/subtitle.bar.tsx",
  "components/table.pagination.tsx",
  "components/table.toolbar.tsx",
  "components/tasks.activity.tsx",
  "components/tasks.analytics.table.tsx",
  "components/tasks.analytics.tsx",
  "components/tasks.attention.tsx",
  "components/tasks.board.card.tsx",
  "components/tasks.card.docs.tsx",
  "components/tasks.card.run.tsx",
  "components/tasks.create.tsx",
  "components/tasks.doc.actions.tsx",
  "components/tasks.drawer.tsx",
  "components/tasks.inbox.tsx",
  "components/tasks.list.tsx",
  "components/tasks.panel.tsx",
  "components/tasks.sendback.tsx",
  "components/tasks.toggle.tsx",
  "components/tasks.toolbar.tsx",
  "components/tasks.view.tsx",
  "components/theme.toggle.tsx",
  "components/turn.error.line.tsx",
  "components/usage.chips.tsx",
  "components/whatsnew.entry.tsx",
  "components/work.card.debt.tsx",
  "components/work.card.tsx",
  "components/workspace.active.body.tsx",
  "components/workspace.active.data.tsx",
  "components/workspace.active.foot.tsx",
  "components/workspace.active.header.tsx",
  "components/workspace.active.stand.tsx",
  "components/workspace.active.strips.tsx",
  "components/workspace.active.tsx",
  "components/workspace.activity.tsx",
  "components/workspace.answer.scroll.tsx",
  "components/workspace.answer.tsx",
  "components/workspace.archived.tsx",
  "components/workspace.ask.switch.tsx",
  "components/workspace.attach.chips.tsx",
  "components/workspace.board.column.tsx",
  "components/workspace.board.picker.tsx",
  "components/workspace.board.tsx",
  "components/workspace.browser.agent.tsx",
  "components/workspace.browser.tsx",
  "components/workspace.budget.strip.tsx",
  "components/workspace.central.row.tsx",
  "components/workspace.changes.diff.tsx",
  "components/workspace.changes.pill.tsx",
  "components/workspace.changes.tsx",
  "components/workspace.changes.undo.tsx",
  "components/workspace.chat.menu.tsx",
  "components/workspace.chat.tsx",
  "components/workspace.chats.divider.tsx",
  "components/workspace.chats.found.tsx",
  "components/workspace.chats.list.tsx",
  "components/workspace.chips.tsx",
  "components/workspace.cleanup.tsx",
  "components/workspace.composer.fold.tsx",
  "components/workspace.composer.tsx",
  "components/workspace.context.menu.tsx",
  "components/workspace.delegation.tsx",
  "components/workspace.dock.browser.tsx",
  "components/workspace.dock.cards.tsx",
  "components/workspace.dock.coming.tsx",
  "components/workspace.dock.contacts.tsx",
  "components/workspace.dock.customize.tsx",
  "components/workspace.dock.elsewhere.tsx",
  "components/workspace.dock.images.tsx",
  "components/workspace.dock.learning.tsx",
  "components/workspace.dock.notes.tsx",
  "components/workspace.dock.now.tsx",
  "components/workspace.dock.people.tsx",
  "components/workspace.dock.reach.tsx",
  "components/workspace.dock.rules.tsx",
  "components/workspace.dock.session.tsx",
  "components/workspace.dock.since.tsx",
  "components/workspace.dock.suggestion.tsx",
  "components/workspace.dock.telegram.tsx",
  "components/workspace.dock.tsx",
  "components/workspace.dock.work.tabs.ts",
  "components/workspace.dock.work.tsx",
  "components/workspace.editor.conflict.tsx",
  "components/workspace.editor.tsx",
  "components/workspace.empty.tsx",
  "components/workspace.fate.tsx",
  "components/workspace.feedback.menu.tsx",
  "components/workspace.file.icon.tsx",
  "components/workspace.folder.browser.tsx",
  "components/workspace.folder.dialogs.tsx",
  "components/workspace.frame.tsx",
  "components/workspace.header.more.tsx",
  "components/workspace.header.tsx",
  "components/workspace.hero.tsx",
  "components/workspace.host.bar.tsx",
  "components/workspace.journey.timeline.tsx",
  "components/workspace.journey.tsx",
  "components/workspace.mention.chips.tsx",
  "components/workspace.mention.menu.tsx",
  "components/workspace.message.tsx",
  "components/workspace.new.tsx",
  "components/workspace.next.chat.tsx",
  "components/workspace.next.step.tsx",
  "components/workspace.open.folder.tsx",
  "components/workspace.panel.tabbar.tsx",
  "components/workspace.panel.tsx",
  "components/workspace.panel.ui.tsx",
  "components/workspace.phone.tsx",
  "components/workspace.plan.tsx",
  "components/workspace.preview.tsx",
  "components/workspace.projects.dialogs.tsx",
  "components/workspace.projects.find.tsx",
  "components/workspace.projects.group.tsx",
  "components/workspace.projects.header.tsx",
  "components/workspace.projects.mark.tsx",
  "components/workspace.projects.menus.tsx",
  "components/workspace.projects.notice.tsx",
  "components/workspace.projects.row.tsx",
  "components/workspace.projects.strip.tsx",
  "components/workspace.projects.tagdrop.tsx",
  "components/workspace.projects.temp.tsx",
  "components/workspace.projects.tidy.tsx",
  "components/workspace.projects.tree.tsx",
  "components/workspace.projects.tsx",
  "components/workspace.projects.worktrees.tsx",
  "components/workspace.queue.tsx",
  "components/workspace.rail.auth.tsx",
  "components/workspace.rail.compact.tsx",
  "components/workspace.rail.latest.tsx",
  "components/workspace.rail.resize.tsx",
  "components/workspace.rail.tsx",
  "components/workspace.recents.parts.tsx",
  "components/workspace.recents.tsx",
  "components/workspace.reopen.tsx",
  "components/workspace.reply.tsx",
  "components/workspace.shell.tsx",
  "components/workspace.side.question.tsx",
  "components/workspace.side.view.tsx",
  "components/workspace.signin.tsx",
  "components/workspace.silent.tsx",
  "components/workspace.slash.tsx",
  "components/workspace.speaker.tsx",
  "components/workspace.split.tsx",
  "components/workspace.starters.tsx",
  "components/workspace.states.tsx",
  "components/workspace.suggest.tsx",
  "components/workspace.suggestions.tsx",
  "components/workspace.tabs.tsx",
  "components/workspace.team.switcher.tsx",
  "components/workspace.team.tsx",
  "components/workspace.terminal.tsx",
  "components/workspace.toast.tsx",
  "components/workspace.tree.clip.ts",
  "components/workspace.tree.create.tsx",
  "components/workspace.tree.menu.tsx",
  "components/workspace.tree.ops.tsx",
  "components/workspace.tree.search.tsx",
  "components/workspace.tree.select.tsx",
  "components/workspace.tree.tsx",
  "components/workspace.worker.panel.tsx",
  "components/workspace.worker.relay.tsx",
  "components/workspace.worker.tree.tsx",
  "lib/abilities.text.ts",
  "lib/act.ts",
  "lib/activity.feed.ts",
  "lib/activity.strip.ts",
  "lib/agents.facets.ts",
  "lib/agents.hierarchy.ts",
  "lib/agents.insight.ts",
  "lib/agents.live.ts",
  "lib/agents.owner.ts",
  "lib/agents.table.ts",
  "lib/approval.always.ts",
  "lib/approval.keys.ts",
  "lib/approval.rules.ts",
  "lib/approval.sentence.ts",
  "lib/approval.shell.ts",
  "lib/approval.summary.ts",
  "lib/brain.model.ts",
  "lib/browser.labels.ts",
  "lib/chat.draft.saver.ts",
  "lib/chat.draft.use.ts",
  "lib/chat.keys.ts",
  "lib/chat.links.open.ts",
  "lib/chat.links.ts",
  "lib/chat.locate.ts",
  "lib/chat.next.ts",
  "lib/chat.paths.context.ts",
  "lib/chat.paths.lookup.ts",
  "lib/chat.paths.ts",
  "lib/chat.read.ts",
  "lib/chat.reopen.ts",
  "lib/chat.runs.ts",
  "lib/chat.search.client.ts",
  "lib/chat.system.ts",
  "lib/chat.tool.line.ts",
  "lib/claude.retry.ts",
  "lib/companion.mouth.ts",
  "lib/companion.pip.ts",
  "lib/companion.ready.ts",
  "lib/decisions.client.ts",
  "lib/dock.running.ts",
  "lib/files.undo.ts",
  "lib/handoff.ts",
  "lib/health.action.ts",
  "lib/host.say.ts",
  "lib/host.words.ts",
  "lib/job.form.model.ts",
  "lib/job.schedule.ts",
  "lib/jobs.client.ts",
  "lib/made.files.ts",
  "lib/manager.callname.ts",
  "lib/manager.rules.ts",
  "lib/manager.tabs.ts",
  "lib/managers.actions.ts",
  "lib/managers.attention.ts",
  "lib/managers.list.ts",
  "lib/managers.reason.ts",
  "lib/managers.row.use.ts",
  "lib/managers.status.ts",
  "lib/message.fate.ts",
  "lib/needs.group.ts",
  "lib/needs.store.ts",
  "lib/next.step.ts",
  "lib/notice.detail.ts",
  "lib/overview.suggest.ts",
  "lib/persona.text.ts",
  "lib/plain.words.ts",
  "lib/policy.audit.query.ts",
  "lib/reminders.actions.ts",
  "lib/reminders.client.ts",
  "lib/reminders.recent.ts",
  "lib/reminders.view.ts",
  "lib/request.similar.ts",
  "lib/request.usual.ts",
  "lib/requests.facets.ts",
  "lib/reroute.ts",
  "lib/sessions.day.ts",
  "lib/shells.view.ts",
  "lib/stand.still.ts",
  "lib/system.status.ts",
  "lib/tasks.activity.ts",
  "lib/tasks.analytics.ts",
  "lib/tasks.client.ts",
  "lib/tasks.inbox.ts",
  "lib/tasks.signals.ts",
  "lib/tasks.view.ts",
  "lib/telegram.history.client.ts",
  "lib/voice.replies.ts",
  "lib/workspace.agent.ts",
  "lib/workspace.attach.text.ts",
  "lib/workspace.autosave.ts",
  "lib/workspace.background.ts",
  "lib/workspace.badges.ts",
  "lib/workspace.board.ts",
  "lib/workspace.browser.ts",
  "lib/workspace.changes.ts",
  "lib/workspace.chats.clean.ts",
  "lib/workspace.chats.panel.ts",
  "lib/workspace.chats.rail.ts",
  "lib/workspace.chats.use.ts",
  "lib/workspace.dock.order.ts",
  "lib/workspace.dock.reach.ts",
  "lib/workspace.dock.read.ts",
  "lib/workspace.dock.reorder.ts",
  "lib/workspace.dock.rule.ts",
  "lib/workspace.dock.settle.ts",
  "lib/workspace.dock.usage.ts",
  "lib/workspace.files.menu.ts",
  "lib/workspace.files.search.ts",
  "lib/workspace.files.ts",
  "lib/workspace.files.view.ts",
  "lib/workspace.floats.ts",
  "lib/workspace.fs.ts",
  "lib/workspace.hero.ts",
  "lib/workspace.journey.ts",
  "lib/workspace.layout.ts",
  "lib/workspace.mention.ts",
  "lib/workspace.monaco.load.ts",
  "lib/workspace.notify.ts",
  "lib/workspace.now.hints.ts",
  "lib/workspace.panel.notices.ts",
  "lib/workspace.panel.ts",
  "lib/workspace.panel.use.ts",
  "lib/workspace.plan.ts",
  "lib/workspace.preview.ts",
  "lib/workspace.rail.width.ts",
  "lib/workspace.recents.ts",
  "lib/workspace.send.ts",
  "lib/workspace.shells.ts",
  "lib/workspace.sidebar.forget.ts",
  "lib/workspace.sidebar.keys.ts",
  "lib/workspace.sidebar.last.ts",
  "lib/workspace.sidebar.managers.ts",
  "lib/workspace.sidebar.model.ts",
  "lib/workspace.sidebar.ops.ts",
  "lib/workspace.sidebar.order.ts",
  "lib/workspace.sidebar.others.ts",
  "lib/workspace.sidebar.pane.ts",
  "lib/workspace.sidebar.sync.ts",
  "lib/workspace.sidebar.use.ts",
  "lib/workspace.sidebar.words.ts",
  "lib/workspace.silent.ts",
  "lib/workspace.still.ts",
  "lib/workspace.suggest.ts",
  "lib/workspace.task.mode.ts",
  "lib/workspace.tree.ignored.ts",
  "lib/workspace.tree.ts",
  "lib/workspace.worktree.ts",
  "pages/agents.page.tsx",
  "pages/logs.page.tsx",
  "pages/workspace.page.tsx",
];
/** Shown the same in both languages: names of products and keys, key combinations and commands. */
const SAME = new Set(["Claude", "Claude Code", "claude-manager", "GitHub", "Telegram", "WhatsApp", "Monaco", "Enter", "Escape", "Esc", "Tab", "Shift", "Alt", "Control", "Meta", "Backspace", "Delete",
  "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Meta+", "Alt+", "Shift+", "Alt+Shift+9", "Meta+, Control+,", "Ctrl+,", "Ctrl+\\\\", "Ctrl K", "claude-manager run", "claude-manager dashboard", "claude auth login", "claude --resume 9", "claude-manager install", "claude-manager divisions default default",
  "Grep", "Glob", "WebFetch", "WebSearch", "TodoWrite",
  // The brain note managers read: saved as it is, so shown as it is (lib/agents.insight.ts).
  "For coding work, prefer the coder agent over general-purpose."]);
/** Strings allowed in one file only: code values, never a sentence. */
const ALLOWED: Record<string, readonly string[]> = {
  // The phrase the owner types to confirm a removal: compared as typed, so the same in both languages.
  "components/agent.ops.tsx": ["remove 9"],
  // Status words the code compares (shown through `status` in the table), and the name of the hash.
  "lib/agents.owner.ts": ["Active", "Off", "Unknown", "sha256 9"],
  // "port" is the Indonesian word too.
  "lib/browser.labels.ts": ["(port 9)"],
};
const ONE_WORD_CLASSES = "grayscale|flex|grid|block|inline|hidden|contents|relative|absolute|fixed|sticky|truncate|border|rounded|underline|italic|uppercase|outline|shadow|group|peer|transition|container|(?:group|peer)\\/[a-z-]+";
/** Tailwind classes kept in a constant: nothing but lower-case parts with a "-", ":" or "[" in them, or one of the classes without. */
const isClasses = (text: string): boolean => text.split(" ").every((w) => new RegExp(`^(?:${ONE_WORD_CLASSES}|9|(?=.*[-:[])[^A-Z\\s]+|\\S*\\[\\S+\\]\\S*)$`).test(w));

/** The strings a source shows that stand in no word table. */
const untranslated = (tsx: string): string[] => shownStrings(tsx, true).filter((s) => /\p{L}{2}/u.test(s) && !SAME.has(s) && !isClasses(s));

/** Every text of both sides that belongs together: by key, and for a function what it says for the same arguments. */
type Pair = { at: string; en: string; id: string };
/** Arguments to try a function with: it may take a count, a name, a flag or a record. */
const SAMPLES: readonly unknown[] = [1, 3, "Rima", true, false, null, {}, ["Rima", "Budi"]];
function pairs(en: unknown, id: unknown, at: string): Pair[] {
  if (typeof en === "string") return [{ at, en, id: String(id) }];
  if (typeof en === "function") {
    const found = SAMPLES.flatMap((sample) => {
      const args = Array(en.length).fill(sample);
      try { return pairs(en(...args), (id as (...a: unknown[]) => unknown)(...args), `${at}(${JSON.stringify(sample)})`); } catch { return []; /* it takes something else */ }
    });
    if (!found.length) throw new Error(`${at}: no sample argument fits this function; add one to SAMPLES`);
    return found;
  }
  if (en && typeof en === "object") return Object.entries(en).flatMap(([k, v]) => pairs(v, (id as Record<string, unknown>)[k], `${at}.${k}`));
  return [];
}

/** Every table of the app: importing a file makes its tables. */
async function allPairs(): Promise<Pair[]> {
  for await (const f of new Bun.Glob("**/*.{ts,tsx}").scan(SRC)) {
    const text = await Bun.file(join(SRC, f)).text();
    if (/import [^;]*\bwords\b[^;]* from "[^"]*lang\/lang\.ts"/.test(text)) await import(join(SRC, f));
  }
  return TABLES.flatMap(({ en, id }, i) => pairs(en, id, `table ${i} (${Object.keys(en as object).slice(0, 3).join(", ")})`));
}
/** English words the guard stops by accident ("repair" has "pair"; a pressed keyboard key is no secret key); their Indonesian names are ordinary. */
const BY_ACCIDENT = /repair|pressed a key/gi;
const guards = { "the dashboard's guard": RISKY_NAME, "the browser's held clicks": RISKY_RE };
const looser = ({ en, id }: Pick<Pair, "en" | "id">): string[] => Object.entries(guards).flatMap(([who, re]) => (re.test(en.replace(BY_ACCIDENT, "")) && !re.test(id) ? [who] : []));

describe("word tables", () => {
  test("no empty text and no banned twin on either side", async () => {
    const all = await allPairs();
    expect(all.length).toBeGreaterThan(10);
    expect(all.filter((p) => (p.en.trim() === "") !== (p.id.trim() === "") || (!p.at.includes("(") && p.en.trim() === ""))).toEqual([]);
    expect(all.flatMap((p) => [...twinsIn(p.en, "en"), ...twinsIn(p.id, "id")].map((t) => `${p.at}: ${t.found} -> ${t.say}`))).toEqual([]);
  });

  test("a name the guard stops in English has an Indonesian name it stops too", async () => {
    expect((await allPairs()).flatMap((p) => looser(p).map((who) => `${p.at}: ${who} stops "${p.en}" but not "${p.id}"`))).toEqual([]);
    expect(WORDS.filter((w) => looser({ en: w.say, id: w.id.say }).length).map((w) => w.say)).toEqual([]);
    expect(looser({ en: "Delete for good", id: "Lenyapkan" })).toHaveLength(2); // the check itself sees one
  });
});

describe("translated files", () => {
  test("a string outside a table is found; classes, keys, names and tables are not", () => {
    const found = untranslated(`import { words } from "../../lang/lang.ts";
      const SAY = words({ a: "Open it", f: (n: number) => \`\${n} (many) chats\` }, { a: "Buka", f: (n) => "Banyak chat" });
      const ROW = "flex min-h-7 items-center max-sm:min-h-11 hover:[&>i]:p-1";
      const Row = () => <li className="a b" title={SAY().a} aria-label="Close it" onKeyDown={(e) => e.key === "Enter"}>{\`\${n} left\`}<b>Claude</b></li>;`);
    expect(found.sort()).toEqual(["9 left", "Close it"]);
  });
  test("values of the code are not words, and the words beside each are still found", () => {
    const found = (source: string) => untranslated(source).sort();
    expect(found(`apiJson("POST", "/x"); call<number>("GET", url); fetch(url, { method: "PUT", headers: { "If-Match": tag } }); toast("DELETE"); toast("Sent it");`)).toEqual(["DELETE", "Sent it"]);
    expect(found(`const B = () => <button aria-keyshortcuts="Meta+P" aria-label="Find it">Press now</button>;`)).toEqual(["Find it", "Press now"]);
    expect(found(`switch (e.key) { case "ContextMenu": return "Menu opened"; } if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || types.includes("Files")) say("Type here"); const all = ["Open files", "Files"];`)).toEqual(["Files", "Menu opened", "Type here"]);
    expect(found(`const R = () => <a className="group/row relative flex" rel="noopener noreferrer" title="Open row">New window</a>;`)).toEqual(["New window", "Open row"]);
    expect(found(`const Q = \`(max-width: \${PX - 1}px)\`; const hint = "(optional: leave it)"; const TERM_PREFIX = "term:"; const label = "Name:";`)).toEqual(["(optional: leave it)", "Name:"]);
    expect(found(`Row.displayName = "Project Row"; class E extends Error { constructor() { super(); this.name = "FilesError"; } } row.title = "Row title";`)).toEqual(["Row title"]);
    expect(found(`const h = { "Content-Type": type, ...{ "X-CM-Token": token } }; const s = on ? "Read-Only" : "Can Edit";`)).toEqual(["Can Edit", "Read-Only"]);
    expect(found(`export const get = <T>(path: string): Promise<T> => apiJson<T>("GET", path); const why = "Could not read it";`)).toEqual(["Could not read it"]);
    expect(() => shownStrings("const = <<")).toThrow();
  });
  test("a quote inside a regular expression after an arrow or a block is not the start of a string", () => {
    expect(untranslated(`const q = (w: string) => /["')\\]]*$/.test(w) ? 1 : 0; if (q("a")) {} /'/.test("b"); const s = "Seen after it";`)).toEqual(["Seen after it"]);
  });
  test("a source read wrongly throws instead of hanging or passing", () => {
    // \`+\` before a regular expression is not one of the places the reader knows, so its quote opens a string.
    expect(() => shownStrings(`const n = 1 + /"/.source.length;`)).toThrow("string never closed");
    expect(() => shownStrings("const n = 1 + /`/.source.length;")).toThrow("template never closed");
    expect(() => shownStrings("const n = {} / 2;")).toThrow("regular expression never closed");
  });
  test("the list is sorted and names each file once", () => expect(DONE).toEqual([...new Set(DONE)].sort()));
  test("every file on the list shows only words from a table", async () => {
    const hits: string[] = [];
    for (const f of DONE) hits.push(...untranslated(await Bun.file(join(SRC, "web", f)).text()).filter((s) => !ALLOWED[f]?.includes(s)).map((s) => `${f}: "${s}"`));
    expect(hits).toEqual([]);
  });
});

test("nothing on the page is looked up by its shown name", async () => {
  const hits: string[] = [];
  for await (const f of new Bun.Glob("**/*.{ts,tsx,css}").scan(join(SRC, "web"))) if (/\[aria-label|\[title[=^*$~|]/.test(await Bun.file(join(SRC, "web", f)).text())) hits.push(f);
  expect(hits).toEqual([]);
});

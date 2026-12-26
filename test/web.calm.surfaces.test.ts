import { expect, test } from "bun:test";
import { join } from "node:path";

// docs/ux.md "Separating things" (T-1800): things are told apart by background and space, not by stripes and frames.

const WEB = join(import.meta.dir, "..", "src", "web");

/** A thick or coloured stripe down a side. `after:w-0.5` (a resize handle's hover) is not one: it shows only while pointed at. */
const STRIPE = /(?<![\w:-])(?:border-[lr]-(?:[1-9]|\[|(?:tone|role|primary|brand|current|ring|model|ext)\b)|w-0\.5(?![\w.])|w-\[3px\])|before:w-/;
/** The strong control border on anything that is no form control and takes no focus: a frame around content. */
const FRAME = (line: string): boolean => /(?<![\w-])border-input(?![\w/-])/.test(line) && !/focus|FOCUS|<(?:input|select|textarea)\b/.test(line);

/** file → why its line stays. It may only shrink: an entry that matches nothing fails. */
const ALLOWED: Record<string, string> = {
  "components/claude.md.preview.tsx": "Markdown blockquote: the typographic convention, one neutral thin line",
  "components/companion.balloon.tsx": "the tail of a speech balloon: two sides of a turned square",
  "components/gantt.header.tsx": "the today marker on a time axis",
  "components/ui/button.tsx": "the outline button is a control; its focus style is on the shared base line",
  "components/ui/input.tsx": "the shared text input; its focus style is on the next line",
};

async function offenders(): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(WEB)) {
    const lines = (await Bun.file(join(WEB, file)).text()).split("\n");
    const bad = lines.filter((line) => STRIPE.test(line) || FRAME(line)).map((line) => line.trim().slice(0, 120));
    if (bad.length) found.set(file, bad);
  }
  return found;
}

/** A frame: a border on a rounded box, or lines between rows. Controls, focus and floating layers (a large shadow) keep theirs. */
const BOX_FRAME = (line: string): boolean =>
  !/^\s*(?:\/\/|\/?\*)/.test(line) && !/focus|FOCUS|CHIP_CLICKABLE|shadow-(?:md|lg|xl)|<(?:input|select|textarea|button|Button)\b/.test(line) &&
  (/(?<![\w-])divide-[xy](?![\w-])/.test(line) || (/(?<![\w:-])border(?![\w-])/.test(line) && /(?<![\w-])rounded(?![\w])/.test(line)));

/**
 * Files not yet cleaned of frames (a name without a folder is in components/). It may only shrink: a listed file with no
 * frame left fails, and so does a frame in a file that is not listed.
 */
const FRAMED = `
bots/bot.gallery.tsx activity.digest.tsx agent.banner.tsx agent.card.tsx agent.cells.tsx agent.default.banner.tsx agent.form.fields.tsx agent.form.tools.tsx agent.hero.tsx
agent.overview.panels.tsx agent.panels.tsx agent.prompt.panel.tsx agentfile.body.tsx agents.compare.tsx agents.hierarchy.tsx agents.insight.tsx agents.list.tsx
agents.team.header.tsx answers.log.tsx approval.parts.tsx approval.question.tsx bgshell.drawer.tsx brain.global.tsx brain.history.tsx brain.item.tsx brain.note.row.tsx
brain.sections.tsx browser.advice.tsx browser.chooser.tsx browser.dialog.tsx browser.downloads.tsx browser.hands.tsx browser.history.detail.tsx browser.history.list.tsx
browser.history.timeline.tsx browser.history.tsx browser.lightbox.tsx browser.permission.tsx browser.profiles.tsx browser.recent.cards.tsx browser.seen.tile.tsx browser.start.tsx
browser.tabs.tsx browser.tile.tsx budget.panel.tsx central.handoffs.tsx central.news.tsx central.projects.tsx central.today.tsx chat.attachments.delete.tsx
chat.attachments.select.tsx chat.bubble.tsx chat.images.tsx chat.log.tsx chat.preview.tsx chat.system.cards.tsx chat.tool.blocks.tsx claude.connection.tsx
claude.connections.backups.tsx claude.connections.history.tsx claude.hooks.group.tsx claude.list.tsx claude.marketplaces.tsx claude.mcp.tsx claude.md.card.tsx claude.md.preview.tsx
claude.md.tab.tsx claude.memory.tsx claude.plugins.tsx claude.setting.chips.tsx claude.settings.group.tsx claude.settings.raw.tsx claude.statusline.tsx claude.version.card.tsx
column.menu.tsx command.palette.body.tsx command.palette.tsx companion.layer.tsx companion.menu.tsx conversation.button.tsx devices.dialog.tsx devices.pair.tsx
division.assign.picker.tsx division.card.tsx division.controls.tsx division.create.tsx division.look.tsx division.member.tsx division.overview.tsx division.peek.tsx
division.projects.tsx division.settings.tsx division.team.tsx drive.layer.tsx drive.pointer.tsx empty.state.tsx feedback.banner.tsx feedback.inbox.tsx files.info.panel.tsx
files.toolbar.tsx gantt.frame.tsx gantt.history.tsx handoff.menu.tsx host.down.notice.tsx inbox.feedback.tsx inbox.list.tsx inbox.new.tsx inbox.people.tsx inbox.request.tsx
inbox.thread.tsx install.app.tsx job.empty.tsx job.form.advanced.tsx job.form.limits.tsx job.form.tsx job.form.when.tsx journey.timeline.days.tsx journey.timeline.view.tsx
kpi.card.tsx machine.advice.tsx machine.cleanup.dialog.tsx machine.disk.tsx machine.head.tsx machine.memory.tsx machine.pictures.tsx main.agent.start.tsx manager.avatar.tsx
manager.chat.text.tsx manager.exists.dialog.tsx manager.session.division.tsx manager.session.health.tsx manager.session.states.tsx manager.session.worker.list.tsx
manager.session.workers.tsx manager.team.tsx manager.timeline.tsx managers.failure.tsx managers.list.tsx managers.others.tsx managers.profile.tsx managers.sections.tsx
managers.states.tsx managers.unified.cells.tsx managers.view.tsx market.actions.tsx market.add.dialog.tsx market.browse.tsx market.card.tsx market.code.consent.tsx market.detail.tsx
market.hire.dialog.tsx market.installed.tab.tsx market.markets.tab.tsx market.pack.detail.tsx market.pack.plan.tsx market.packs.tab.tsx market.publish.review.tsx market.welcome.tsx
memory.detail.tsx memory.note.tsx memory.sections.tsx memory.worktrees.tsx message.popup.tsx model.picker.tsx needs.ask.tsx needs.history.tsx needs.host.down.tsx
nodes.thread.principal.tsx nodes.thread.tsx notes.conflict.tsx notes.decisions.tsx notes.editor.tsx notes.filter.tsx notes.history.tsx notes.items.tsx notes.list.tsx
notes.notice.tsx notes.trash.tsx notice.bar.tsx notice.row.tsx overview.empty.tsx overview.error.tsx panel.tsx peers.chat.file.tsx peers.invite.list.tsx peers.invite.tsx
people.list.tsx people.menu.tsx people.thread.tsx pointing.chip.tsx policy.authority.overlays.tsx policy.request.card.tsx policy.request.group.tsx policy.sleep.report.tsx
policy.sleep.status.tsx presence.pill.tsx preset.cards.tsx preset.editor.tsx privacy.control.tsx project.card.tsx project.detail.sections.tsx project.detail.tsx project.grid.tsx
project.select.flow.tsx project.select.tsx project.summary.tsx project.tree.toolbar.tsx proof.card.tsx protection.cells.tsx range.picker.tsx readonly.chip.tsx recording.panel.tsx
recording.wave.tsx reminder.bars.tsx reminder.chips.tsx reminder.empty.tsx reminder.history.tsx reminder.quick.add.tsx reminders.float.list.tsx remote.add.wizard.tsx
remote.edit.inline.tsx remote.forwards.tsx remote.reports.tsx remote.skeleton.tsx remotes.empty.tsx requests.screen.tsx roles.view.switch.tsx screenshot.editor.tsx search.field.tsx
service.card.tsx session.archive.bar.tsx session.panels.tsx session.row.tsx session.side.panel.tsx session.side.sections.tsx session.tabs.tsx sessions.summary.strip.tsx
settings.bind.open.tsx settings.feedback.tsx settings.generic.tsx settings.messages.tsx settings.models.tsx settings.sections.tsx shell.chip.tsx shell.ended.tsx shell.status.tsx
shell.system.tsx shortcuts.sheet.tsx sleep.banner.tsx sleep.panel.tsx smart.sections.tsx speech.gallery.tsx speech.order.tsx speech.player.tsx speech.providers.tsx
speech.realtime.try.tsx speech.role.tsx speech.try.tsx speech.usage.tsx speech.voice.card.tsx speech.voice.hero.tsx status.pill.tsx storage.clean.dialog.tsx storage.lists.tsx
subtitle.bar.tsx task.body.tsx tasks.analytics.tsx tasks.attention.tsx tasks.board.tsx tasks.list.tsx tasks.toolbar.tsx team.recap.tsx team.spend.tsx telegram.bubble.tsx
telegram.pair.tsx telegram.prefs.tsx telegram.qr.tsx telegram.remotes.tsx telegram.steps.tsx telegram.wizard.tsx theme.toggle.tsx tier.card.tsx tier.editor.tsx timeline.view.tsx
tone.badge.tsx tools.chips.tsx tools.detail.tsx tools.list.tsx tools.toolbox.tsx turn.error.line.tsx ui/card.tsx ui/fold.tsx ui/input.tsx ui/switch.tsx update.card.tsx
usage.answer.tsx video.widget.tsx view.age.tsx voice.abilities.tsx voice.button.tsx voice.cues.tsx voice.status.tsx voice.step.tsx whatsnew.item.tsx whatsnew.release.tsx
work.board.tsx work.card.tsx work.panel.tsx workspace.active.tsx workspace.activity.tsx workspace.attach.chips.tsx workspace.board.column.tsx workspace.board.picker.tsx
workspace.board.tsx workspace.changes.tsx workspace.chat.details.sections.tsx workspace.delegation.tsx workspace.dock.coming.tsx workspace.dock.tsx workspace.folder.browser.tsx
workspace.hero.tsx workspace.ideas.tsx workspace.journey.details.tsx workspace.journey.tsx workspace.mention.chips.tsx workspace.plan.tsx workspace.projects.group.tsx
workspace.projects.menus.tsx workspace.projects.notice.tsx workspace.projects.tidy.tsx workspace.recents.parts.tsx workspace.reopen.tsx workspace.side.question.tsx
workspace.states.tsx workspace.team.tsx workspace.toast.tsx workspace.tray.tsx workspace.tree.create.tsx workspace.worker.panel.tsx workspace.worker.relay.tsx
pages/agent-detail.page.tsx pages/brain.page.tsx pages/browser.page.tsx pages/divisions.page.tsx pages/memory.page.tsx pages/policy.page.tsx pages/reminders.page.tsx
pages/session-detail.page.tsx
`.trim().split(/\s+/).map((f) => (/^(?:bots|pages)\//.test(f) ? f : `components/${f}`));

test("the frame pattern catches a framed box and divided rows, and leaves controls and floating layers alone", () => {
  for (const bad of ["rounded-lg border bg-card", "flex flex-col divide-y", "rounded border p-2"]) expect(BOX_FRAME(bad)).toBe(true);
  for (const fine of ["rounded-lg bg-card", "rounded-md border-t pt-2", "rounded-xl border bg-background shadow-xl", '<button className="rounded border px-3">', "rounded border focus-ring"]) expect(BOX_FRAME(fine)).toBe(false);
});

test("no new frames around content in src/web", async () => {
  const found: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(WEB)) {
    if ((await Bun.file(join(WEB, file)).text()).split("\n").some(BOX_FRAME)) found.push(file);
  }
  expect(found.filter((file) => !FRAMED.includes(file))).toEqual([]);
  expect(FRAMED.filter((file) => !found.includes(file))).toEqual([]);
});

/** A lost space joins two classes into one unknown name, so both are dropped: `py-2text-sm`, `text-[13px]text-muted`. */
const GLUED = /(?:[\d\])]|(?<=-)(?:sm|md|lg|xl|xs|foreground|muted|full|none))(?:(?:text|bg|border|rounded|font|shadow|ring|flex|grid|items|justify|gap|min-w|max-w|p[xytblr]?|m[xytblr]?)-|(?:hover|focus|dark|max-sm):)/;
const STRINGS = /"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;

/** The class-like words of every string literal; comment lines are skipped so a stray backtick cannot pair up. */
const words = (source: string): string[] =>
  (source.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "").match(STRINGS) ?? []).flatMap((s) => s.slice(1, -1).split(/\s+/));

test("the glued class pattern catches a lost space and leaves real class names alone", () => {
  for (const bad of ["py-2text-sm", "text-[13px]text-muted-foreground", "text-smtext-muted-foreground", "px-4hover:bg-muted"]) expect(GLUED.test(bad)).toBe(true);
  for (const fine of ["py-2", "text-sm", "max-sm:min-h-touch", "dark:hover:bg-brand/15", "[&_p]:my-0", "2xl:grid-cols-3", "grid-cols-[1fr_auto]"]) expect(GLUED.test(fine)).toBe(false);
});

test("no class name in src/web is glued to the next one", async () => {
  const found: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(WEB)) {
    for (const word of words(await Bun.file(join(WEB, file)).text())) if (GLUED.test(word)) found.push(`${file}: ${word}`);
  }
  expect(found).toEqual([]);
});

test("the patterns catch a stripe and a frame, and leave controls and hairlines alone", () => {
  for (const bad of ["border-l-4 border-l-tone-danger", "rounded border-l-2 pl-2", "before:w-0.5", "w-[3px] rounded-full", "w-0.5 self-stretch"]) expect(STRIPE.test(bad)).toBe(true);
  for (const fine of ["border-l pl-3", "min-w-0.5 rounded", "after:w-0.5", "border-r-0", "gap-0.5"]) expect(STRIPE.test(fine)).toBe(false);
  expect(FRAME("rounded-xl border border-input bg-muted")).toBe(true);
  expect(FRAME("rounded-md border border-input focus-ring")).toBe(false);
});

test("no side stripes and no control borders around content in src/web", async () => {
  const found = await offenders();
  expect([...found].filter(([file]) => !ALLOWED[file])).toEqual([]);
  expect(Object.keys(ALLOWED).filter((file) => !found.has(file))).toEqual([]);
});

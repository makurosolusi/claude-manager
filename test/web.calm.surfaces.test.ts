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
  "components/audio.player.tsx": "where the playing is, on the sound's time axis",
  "components/claude.md.preview.tsx": "Markdown blockquote: the typographic convention, one neutral thin line",
  "components/companion.balloon.tsx": "the tail of a speech balloon: two sides of a turned square",
  "components/gantt.header.tsx": "the today marker on a time axis",
  "components/ui/button.tsx": "the outline button is a control; its focus style is on the shared base line",
  "components/ui/input.tsx": "the shared text input; its focus style is on the next line",
  "components/workspace.shell.panes.tsx": "where a dragged terminal tab lands: seen only during the drag",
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

/** file → why it keeps an outline. It may only shrink: an entry with no frame left fails. */
const KEPT: Record<string, string> = {
  "bots/bot.gallery.tsx": "each face is a button (a choice tile)",
  "components/column.menu.tsx": "the button that opens the column menu",
  "components/companion.layer.tsx": "the talk button",
  "components/companion.menu.tsx": "a floating status bubble",
  "components/division.look.tsx": "a colour swatch: a data mark",
  "components/drive.layer.tsx": "the driver's name tag, floating over any content",
  "components/drive.pointer.tsx": "the driver's name tag beside the pointer, floating over any content",
  "components/files.toolbar.tsx": "segmented controls: their buttons share one outline",
  "components/gantt.history.tsx": "bars and markers on the time axis: data marks",
  "components/people.menu.tsx": "a floating menu",
  "components/speech.chip.tsx": "the speaking controls in the message box: one pill of buttons with a soft blue edge, as the owner decided",
  "components/voice.button.tsx": "a voice note's own row above the message box, set apart from the chat",
  "components/screenshot.editor.tsx":"the text input drawn on the picture",
  "components/ui/input.tsx": "the shared text input",
  "components/view.age.tsx": "a pill floating over the page",
  "components/manager.avatar.tsx": "the manager's identity ring in its own hue: a data mark",
  "components/telegram.wizard.tsx":"the numbered step ring of a progress line: a data mark",
  "components/ui/switch.tsx": "the switch is a control; its outline is its off state (WCAG 1.4.11)",
  "components/voice.cues.tsx": "the icon button that plays a sound",
  "components/workspace.dock.people.tsx": "the owner asked for clear borders between people, computers and chats",
  "components/workspace.dock.reach.tsx": "the owner asked for clear borders between people, computers and chats",
};

/**
 * Files not yet cleaned of frames (a name without a folder is in components/). It may only shrink: a listed file with no
 * frame left fails, and so does a frame in a file that is not listed.
 * Outlines kept on purpose on the Workspace board and project list: inputs (board search and brief, group name), the
 * floating board dialog and the colour swatch in the project menu.
 */
const FRAMED = `
chat.attachments.select.tsx ui/fold.tsx
workspace.board.picker.tsx workspace.board.tsx
workspace.projects.menus.tsx workspace.recents.parts.tsx workspace.reopen.tsx
workspace.tree.create.tsx workspace.worker.relay.tsx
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
  expect(found.filter((file) => !FRAMED.includes(file) && !KEPT[file])).toEqual([]);
  expect([...FRAMED, ...Object.keys(KEPT)].filter((file) => !found.includes(file))).toEqual([]);
});

/** Files whose chips, tabs and toolbar buttons are fills: no outline on a rounded control and no underlined tab. */
const FILLED = `
activity.chips activity.team.compact agent.card agent.hero agent.peek browser.start claude.list.toolbar empty.state filter.chips
gantt.frame job.form.what journey.timeline.view notes.author reminders.recent repeat.chip voice.step.connect workspace.hero
`.trim().split(/\s+/);
const OUTLINE = /(?<![\w:-])border(?![\w-])[^\n]*(?<![\w-])rounded(?![\w])|(?<![\w-])rounded(?![\w])[^\n]*(?<![\w:-])border(?![\w-])|border-b-2/;

test("the chips, tabs and timeline buttons have no outline", async () => {
  for (const bad of ["rounded-full border px-2", "border rounded", "border-b-2 px-1"]) expect(OUTLINE.test(bad)).toBe(true);
  for (const fine of ["rounded-full px-2", "rounded-t-md border-t"]) expect(OUTLINE.test(fine)).toBe(false);
  const found: string[] = [];
  for (const name of FILLED) {
    for (const line of (await Bun.file(join(WEB, "components", `${name}.tsx`)).text()).split("\n")) if (OUTLINE.test(line)) found.push(`${name}: ${line.trim().slice(0, 120)}`);
  }
  expect(found).toEqual([]);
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

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { cutNote } from "../src/host/crash.cut.ts";
import { HOST_RESTART_NOTE } from "../src/host/crash.recovery.ts";
import { driveWakeText } from "../src/host/drive.rules.ts";
import { nudgeNote } from "../src/tasks/tasks.inbox.ts";
import { MessageList } from "../src/web/components/manager.chat.list.tsx";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { quietLine } from "../src/web/lib/chat.system.ts";

// F25: notes the host writes only to steer the manager are not shown to the owner. The texts come from the code that writes them, so a
// reworded note fails here instead of coming back into the chat.
const noop = () => undefined;
const NUDGE = nudgeNote([{ id: 7, text: "Fix the menu\nplease" }, { id: 8, text: "And the footer" }] as never);
const DRIVE = driveWakeText([{ id: 3, title: "Menu", status: "todo" }] as never);
const CUT = cutNote({ reason: "budget" } as never);

const viewOf = (...texts: string[]) => texts.reduce((v, text, i) => reduceView(v, { type: "user", uuid: `u${i}`, text } as never), emptyView());
const earlier = (...texts: string[]) => ({ items: texts.map((text, i) => ({ id: `o${i}`, role: "user", text, tools: [] })), before: null, loading: false, error: null }) as never;
const props = { onLoadEarlier: noop, hasTranscript: true, pending: [], onDismissPending: noop, running: false };
const thread = (live: string[], old: string[] = []) => renderToStaticMarkup(<ChatThread {...props} view={viewOf(...live)} earlier={earlier(...old)} />);
const list = (live: string[], old: string[] = []) => renderToStaticMarkup(<MessageList {...props} view={viewOf(...live)} earlier={earlier(...old)} />);

describe("F25: notes for the manager are one quiet line in the chat, not the note", () => {
  test("in new and in older messages, in both chat pages", () => {
    for (const draw of [thread, list]) for (const note of [NUDGE, DRIVE, CUT]) {
      for (const html of [draw(["hello", note]), draw(["hello"], [note])]) {
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain(quietLine([note]).replaceAll("'", "&#x27;"));
        expect(html).not.toContain("claude-manager]");
      }
      expect(draw(["hello", NUDGE, note])).toContain("(2×)");
    }
  });
  test("a note about the owner's work stays, and so do his own words behind a manager note", () => {
    expect(thread([HOST_RESTART_NOTE])).toContain("The host restarted");
    for (const note of [NUDGE, CUT]) expect(thread([`${note}\n\nPaint it blue`])).toContain("Paint it blue");
  });
});

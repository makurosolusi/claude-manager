import { describe, expect, mock, test } from "bun:test";
import { escSendBack } from "../src/web/components/tasks.attention.tsx";
import { escClosesTasks } from "../src/web/lib/tasks.route.ts";

// T-461 visual QC. Repro: Workspace > Tasks > Needs you, click "Send back" on a review card (or focus it and press `b`), type a note,
// press Escape inside the note box. Observed: the whole Tasks panel closes (workspace.float.shell.tsx / tasks.panel.tsx listen on the
// document) and the typed note is lost. Expected: Esc closes the Send back box only and keeps the note; a second Esc closes the panel.

const keydown = (key: string) => Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key });

/** The panel's document listener as tasks.panel.tsx registers it: it runs only if the event reaches the document. */
function bubbleToPanel(ev: Event & { key: string }, close: () => void) {
  if (!ev.cancelBubble && escClosesTasks(ev, false, false)) close();
}

describe("Tasks Needs you: Send back box", () => {
  test("Escape closes the box, not the panel, and the note survives a reopen", () => {
    const close = mock(() => {});
    const ev = keydown("Escape");
    const next = escSendBack(ev, "Please add tests");
    bubbleToPanel(ev, close);
    expect(next?.back).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(true);
    expect(ev.cancelBubble).toBe(true);
    // Reopening the box (Send back button or `b`) starts from the kept note.
    const reopened: string | null = next!.kept;
    expect(reopened).toBe("Please add tests");
  });

  test("a second Escape, outside the box, still closes the panel", () => {
    const close = mock(() => {});
    bubbleToPanel(keydown("Escape"), close);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test("other keys are left alone", () => {
    const ev = keydown("a");
    expect(escSendBack(ev, "note")).toBeNull();
    expect(ev.defaultPrevented).toBe(false);
    expect(ev.cancelBubble).toBe(false);
  });
});

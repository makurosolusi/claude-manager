import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActiveStrips } from "../src/web/components/workspace.active.strips.tsx";
import { SessionBody } from "../src/web/components/workspace.dock.session.tsx";
import { authStatus } from "../src/web/components/workspace.rail.tsx";
import { pausedResumable } from "../src/web/lib/workspace.model.ts";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const act = { busy: null, error: null, clearError() {}, actions: { recover() {} } } as never;
const strips = (o: { canResume?: boolean; readOnly?: boolean }) => html(
  <ActiveStrips chat="m1" stand={{ kind: "line", tone: "info", text: "Paused to free up room.", button: o.canResume ? { label: "Resume", act: { do: "resume", note: false } } : null }} rest={[]} readOnly={!!o.readOnly} act={act} onStand={() => {}} comingUp={false} why={null} modeNote={null} wentOn={null} usage={null} modeError={null} onDismissModeError={() => {}} />,
);

describe("chat dock (phase C)", () => {
  test("a paused chat offers Resume; a terminal-held one or a read-only dashboard does not", () => {
    expect(strips({ canResume: true })).toContain(">Resume<");
    expect(strips({ canResume: false })).not.toContain("Resume");
    expect(strips({ canResume: true, readOnly: true })).not.toContain("Resume");
  });
  test("Resume is for a reaped or restarted chat that is not already waking for a send", () => {
    const reaped = { status: "suspended", exit: { reason: "reaped" } };
    expect(pausedResumable(reaped, false)).toBe(true);
    expect(pausedResumable(reaped, true)).toBe(false);
    expect(pausedResumable({ ...reaped, outside: {} }, false)).toBe(false);
    expect(pausedResumable({ status: "running", exit: null }, false)).toBe(false);
  });
  test("an unknown sign-in says Check now and opens the sheet; a first read shows a skeleton, not text", () => {
    expect(authStatus({ view: null, err: "boom" } as never)).toMatchObject({ text: "Unknown · Check now", sheet: true });
    expect(authStatus({ view: null, err: null } as never)).toMatchObject({ checking: true, sheet: false });
  });
  test("a chat with no cost yet says so in words, not a dash", () => {
    const out = html(<SessionBody session={{ model: "sonnet", usedPct: null, costUsd: 0 } as never} />);
    expect(out).toContain("not reported yet");
    expect(out).not.toContain("—");
  });
  test("the cost row says what it measures", () => {
    const out = html(<SessionBody session={{ model: "sonnet", usedPct: null, costUsd: 12.5 } as never} />);
    expect(out).toContain("Cost so far (est.)");
    expect(out).toContain("$12.50");
  });
});

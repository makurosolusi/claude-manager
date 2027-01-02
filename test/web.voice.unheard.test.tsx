import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { listenVoice } from "../src/web/lib/voice.told.ts";
import { useUnheard } from "../src/web/lib/voice.unheard.ts";

const g = globalThis as Record<string, unknown>;
const had = g.window;
beforeAll(() => { g.window ??= {}; });
afterAll(() => { g.window = had; });

/** What the hook gives the message box now. */
function note(): ReturnType<typeof useUnheard> {
  let got: ReturnType<typeof useUnheard> = null;
  renderToStaticMarkup(createElement(() => { got = useUnheard(); return null; }));
  return got;
}

function line() {
  const on = new Map<string, (f: never) => void>();
  const socket = { up: false, sendVoice: () => true, on: (type: string, fn: (f: never) => void) => { on.set(type, fn); return () => void on.delete(type); } };
  const stop = listenVoice(socket as never, () => {});
  return { stop, say: (type: string, f: object) => on.get(type)!(f as never) };
}

describe("the line that says he does not hear the reply", () => {
  test("comes with the server's sign and goes with it", () => {
    const l = line();
    expect(note()).toBeNull();
    l.say("vunheard", { on: true });
    expect(note()?.text).toBe("This plays on this Mac. Screen sharing carries no sound."); // a fact, nothing for him to do
    l.say("vunheard", { on: false });
    expect(note()).toBeNull();
    l.stop();
  });

  test("dismissed, it stays away until the sign goes off and on again", () => {
    const l = line();
    l.say("vunheard", { on: true });
    note()!.onDismiss();
    l.say("vunheard", { on: true });
    expect(note()).toBeNull();
    l.say("vunheard", { on: false });
    l.say("vunheard", { on: true });
    expect(note()).not.toBeNull();
    l.stop();
  });

  test("a dropped connection and the end of listening take it away", () => {
    const l = line();
    l.say("vunheard", { on: true });
    l.say("connection", { up: false });
    expect(note()).toBeNull();
    l.say("vunheard", { on: true });
    l.stop();
    expect(note()).toBeNull();
  });
});

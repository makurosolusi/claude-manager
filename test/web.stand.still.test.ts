import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { COMPOSER_ID, WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import type { HealthItem } from "../src/server/managers.types.ts";
import { restartWords } from "../src/web/lib/host.words.ts";
import { standStill, type StandInput, type Stand } from "../src/web/lib/stand.still.ts";

afterEach(() => setCurrentLang("en"));

const item = (code: string, severity: HealthItem["severity"] = "warn"): HealthItem => ({ code, severity, message: `sent ${code}`, primaryAction: { label: `do ${code}`, verb: "recover", args: {} } });
const chat = (status: string, reason?: string) => ({ status, exit: reason ? { reason } : null });
const at = (o: Partial<StandInput> = {}): StandInput => ({ health: [], chat: chat("idle"), startup: false, budget: false, sending: false, words: false, unsent: false, hostDown: false, ...o });
const cut = (o: Partial<StandInput> = {}) => at({ chat: chat("suspended", "host-restart"), health: [item("host-restart")], ...o });
const line = (s: Stand | null) => (s?.kind === "line" ? [s.text, s.button?.label ?? null, s.button?.act ?? null] : s);

test("the message box's Send is the last button of its card, which the strip's Send presses", () => {
  const html = renderToStaticMarkup(createElement(WorkspaceComposer, { onSend: async () => true, working: true, onStop: () => {}, onNewChat: () => {}, onSendNow: async () => true, meta: {} as never, attach: { items: [] } as never, placeholder: "Reply" }));
  const card = html.slice(html.indexOf(`id="${COMPOSER_ID}"`));
  expect(card.slice(card.lastIndexOf("<button")).startsWith(`<button type="button" aria-label="Send message"`)).toBe(true);
});

describe("one strip for a chat that stands still", () => {
  test("a chat that runs or rests has none", () => {
    expect(standStill(at()).stand).toBeNull();
    expect(standStill(at({ words: true })).stand).toBeNull(); // he is only writing
  });

  test("cut off by a restart: Resume tells it what happened; with words in the box, Send", () => {
    expect(line(standStill(cut()).stand)).toEqual(["Cut off by a restart in the middle of the work.", "Resume", { do: "resume", note: true }]);
    expect(line(standStill(cut({ words: true })).stand)).toEqual(["Cut off by a restart. Your message has not been sent yet.", "Send", { do: "send" }]);
  });

  test("once it runs again the restart is over, though the host still lists it", () => {
    expect(standStill(cut({ chat: chat("idle", "host-restart") })).stand).toBeNull();
  });

  test("a message the chat stopped before reading is said with its words, and Send takes it along", () => {
    const unread = { ...item("message-unsent"), facts: { said: "halo", more: 0 } };
    expect(line(standStill(cut({ health: [unread] })).stand)).toEqual(["Cut off by a restart. Your message has not been sent yet. “halo”", "Send", { do: "resume", note: true }]);
  });

  test("an open git or approval step keeps its warning, with and without a message", () => {
    const unsafe = { chat: chat("suspended", "crash-unsafe"), health: [{ ...item("crash-unsafe"), message: "Check the result before it retries." }] };
    expect(line(standStill(at(unsafe)).stand)).toEqual(["Check the result before it retries.", "do crash-unsafe", { do: "resume", note: true }]);
    expect(line(standStill(at({ ...unsafe, words: true })).stand)).toEqual(["Check the result before it retries. Your message has not been sent yet.", "Send", { do: "send" }]);
  });

  test("a stop, a pause, a terminal and a message that did not go", () => {
    expect(line(standStill(at({ chat: chat("exited", "owner") })).stand)).toEqual(["This chat is stopped.", "Resume", { do: "resume", note: false }]);
    expect(line(standStill(at({ chat: chat("suspended", "reaped") })).stand)).toEqual(["Paused to free up room. Send a message and Claude picks up where you left off.", "Resume", { do: "resume", note: false }]);
    expect(line(standStill(at({ chat: { ...chat("idle"), outside: {} } })).stand)).toEqual(["Running in a terminal. Watch it here; reply there.", null, null]);
    expect(line(standStill(at({ words: true, unsent: true })).stand)).toEqual(["Not sent yet. Send it now?", "Send", { do: "send" }]);
  });

  test("while a send wakes it, there is no button", () => {
    expect(line(standStill(cut({ sending: true })).stand)).toEqual(["Picking up where you left off…", null, null]);
  });

  test("blockers come before limits, limits before a restart, and the other warnings stay apart", () => {
    const all = [item("claude-outdated"), item("host-restart"), item("connection-waiting"), item("crash-loop", "error"), item("managed-blocking")];
    const first = standStill(cut({ health: all }));
    expect(first.stand).toEqual({ kind: "warning", item: all[3]! });
    expect(first.rest.map((h) => h.code)).toEqual(["claude-outdated", "managed-blocking"]);
    expect(standStill(cut({ health: all.filter((h) => h.code !== "crash-loop") })).stand).toEqual({ kind: "warning", item: all[2]! });
    expect(standStill(cut({ budget: true })).stand).toEqual({ kind: "budget" });
    expect(standStill(cut({ startup: true, health: [item("startup-failed", "error")] })).stand).toEqual({ kind: "startup" });
  });

  test("while Claude is not running its own bar speaks", () => {
    expect(standStill(cut({ hostDown: true, words: true })).stand).toBeNull();
  });

  test("both languages, and never the word host or engine", () => {
    for (const lang of ["en", "id"] as const) {
      setCurrentLang(lang);
      const said = [cut(), cut({ words: true }), at({ chat: chat("exited", "owner") })].map((i) => String(line(standStill(i).stand)));
      expect(said.join(" ")).not.toMatch(/host|engine/i);
    }
    expect(line(standStill(cut()).stand)).not.toContain("Cut off by a restart in the middle of the work.");
  });

  test("the timeline says a restart in the strip's words", () => {
    for (const old of ["Host restarted while this manager was working", "Host restarted"]) expect(restartWords(old)).toBe("Cut off by a restart in the middle of the work.");
    expect(restartWords("Restarted with the host · 2×")).toBe("Started again after a restart · 2×");
    expect(restartWords("Restarted after crash · 2/3")).toBe("Restarted after crash · 2/3");
    expect(restartWords("Context compacted")).toBe("Context compacted");
  });
});

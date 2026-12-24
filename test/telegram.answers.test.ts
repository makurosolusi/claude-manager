import { describe, expect, test } from "bun:test";
import type { HostEvent } from "../src/host/host.types.ts";
import { detectLang, pickLang } from "../src/telegram/telegram.lang.ts";
import { createRelay, RELAY_ACK_MS } from "../src/telegram/telegram.relay.ts";
import { createWatchdog, WATCHDOG_ALERT_MS, WATCHDOG_PING_MS } from "../src/telegram/telegram.watchdog.ts";
import { MD_MARK } from "../src/telegram/telegram.text.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";

// The 12:56 incident: the owner asked "Sekarang udah berapa persen?" while the manager was deep in a long turn.
const QUESTION = "Sekarang udah berapa persen?";

function setup(language: string | null = null) {
  const sent: string[] = [];
  const resent: { text: string; uuid: string }[] = [];
  const clock = { t: 1_000_000 };
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const relay = createRelay({
    push: (i: OutItem) => void sent.push(i.text.startsWith(MD_MARK) ? i.text.slice(MD_MARK.length) : i.text),
    nameOf: () => "manajer",
    now: () => clock.t,
    language: () => language,
    resend: (_id, text, uuid) => void resent.push({ text, uuid }),
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (h) => void ((h as { live: boolean }).live = false),
  });
  const fire = (ms: number) => timers.filter((t) => t.live && t.ms === ms).forEach((t) => ((t.live = false), t.fn()));
  return { relay, sent, resent, clock, fire };
}
const ev = (e: unknown): HostEvent => ({ type: "ev", managerId: "m", ev: e });
const user = (uuid: string, text = "x") => ev({ type: "user", uuid, text });
const message = (text: string) => ev({ type: "message", msgId: "m", text, toolUses: [] });
const turnEnd = (uuid: string | null) => ev({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid });

describe("telegram answers: ack, binding, re-ask, language", () => {
  test("a question during a long turn gets an Indonesian ack at 5 s naming the work, then the bound answer", () => {
    const { relay, sent, clock, fire } = setup();
    relay.onEvent(user("n1", "<task-notification>Migrasi database tahap 3</task-notification>"));
    clock.t += 120_000;
    relay.track("m", "q1", QUESTION);
    fire(RELAY_ACK_MS);
    expect(sent).toEqual(["Saya sedang mengerjakan Migrasi database tahap 3 (sudah 2 mnt); saya jawab setelah giliran ini."]);
    relay.onEvent(turnEnd("n1")); // the long turn ends: not the asked message's turn
    relay.onEvent(user("q1", QUESTION));
    relay.onEvent(message("Sekitar 90%."));
    relay.onEvent(turnEnd("q1"));
    expect(sent.at(-1)).toBe("Sekitar 90%.");
    expect(sent).toHaveLength(2);
  });

  test("an answer within 5 s needs no ack", () => {
    const { relay, sent, fire } = setup();
    relay.track("m", "q1", QUESTION);
    relay.onEvent(user("q1"));
    relay.onEvent(message("Sekitar 90%."));
    relay.onEvent(turnEnd("q1"));
    fire(RELAY_ACK_MS);
    expect(sent).toEqual(["Sekitar 90%."]);
  });

  test("another turn's text is never sent as the answer", () => {
    const { relay, sent } = setup();
    relay.onEvent(user("n1"));
    relay.track("m", "q1", QUESTION);
    relay.onEvent(message("The host freeze is fixed on office.")); // text of the earlier, unrelated turn
    relay.onEvent(turnEnd("n1"));
    expect(sent).toEqual([]);
    expect(relay.pending().map((p) => p.key)).toEqual(["q1"]);
  });

  test("an unanswered turn is re-asked once, quoted; the answer to the new message goes out", () => {
    const { relay, sent, resent } = setup();
    relay.track("m", "q1", QUESTION);
    relay.onEvent(user("q1"));
    relay.onEvent(turnEnd("q1")); // ended with no text
    expect(sent).toEqual(["Belum menjawab pertanyaan Anda, saya ulangi."]);
    expect(resent).toHaveLength(1);
    expect(resent[0]!.text).toContain(`> ${QUESTION}`);
    const again = resent[0]!.uuid;
    expect(again).not.toBe("q1");
    relay.onEvent(user(again));
    relay.onEvent(turnEnd(again)); // still nothing: no second re-ask
    expect(resent).toHaveLength(1);
    expect(sent.at(-1)).toBe("manajer selesai tanpa jawaban tertulis.");
    expect(relay.size()).toBe(0);
  });

  test("a re-asked question is answered by the turn of the new message", () => {
    const { relay, sent, resent } = setup();
    relay.track("m", "q1", QUESTION);
    relay.onEvent(user("q1"));
    relay.onEvent(turnEnd("q1"));
    const again = resent[0]!.uuid;
    relay.onEvent(user(again));
    relay.onEvent(message("Sudah 95%."));
    relay.onEvent(turnEnd(again));
    expect(sent.at(-1)).toBe("Sudah 95%.");
  });

  test("an Indonesian owner never gets an English host note", () => {
    const { relay, sent } = setup();
    const english = /\b(the|was|turn|failed|stopped|interrupted|working|answer)\b/i;
    relay.track("m", "q1", QUESTION);
    relay.onEvent(user("q1"));
    relay.onEvent(message("separuh"));
    relay.onEvent(ev({ type: "turn_end", subtype: "interrupted", isError: false, costUsd: 0, durationMs: 1, terminalReason: "interrupted", userMessageUuid: "q1" }));
    relay.track("m", "q2", QUESTION);
    relay.onEvent(user("q2"));
    relay.onEvent(ev({ type: "turn_end", subtype: "error_during_execution", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: "q2" }));
    relay.track("m", "q3", QUESTION);
    relay.onEvent({ type: "status", managerId: "m", status: "exited" } as HostEvent);
    const notes = sent.filter((s) => s !== "separuh");
    expect(notes).toHaveLength(3);
    for (const n of notes) expect(n).not.toMatch(english);
  });

  test("the configured language wins over the owner's words", () => {
    expect(pickLang("English", QUESTION)).toBe("en");
    expect(pickLang("Indonesian", "what is the status?")).toBe("id");
    expect(pickLang(null, QUESTION)).toBe("id");
    expect(pickLang(null, "how far along is it now?")).toBe("en");
    expect(detectLang("")).toBe("en");
    const { relay, sent, fire } = setup("en");
    relay.track("m", "q1", QUESTION);
    fire(RELAY_ACK_MS);
    expect(sent[0]).toBe("I am working on an earlier turn; I will answer after this turn.");
  });
});

describe("telegram silence watchdog", () => {
  function dog(status: "working" | "suspended" = "working", reason?: string) {
    const { relay, sent, clock } = setup();
    const logs: string[] = [];
    const watchdog = createWatchdog({
      pending: () => relay.pending(), push: (i) => void sent.push(i.text), nameOf: () => "manajer", lang: () => relay.lang(), doing: (id) => relay.doing(id),
      managers: () => [{ id: "m", status, exit: reason ? ({ reason } as never) : null }], now: () => clock.t, log: (l) => void logs.push(l),
    });
    relay.onEvent(user("n1", "Migrasi database"));
    relay.track("m", "q1", QUESTION);
    return { watchdog, sent, clock, logs, relay };
  }

  test("pings once at 3 min and alerts once at 10 min with the cause, logged as a bug", () => {
    const { watchdog, sent, clock, logs } = dog();
    watchdog.tick();
    expect(sent).toEqual([]);
    clock.t += WATCHDOG_PING_MS;
    watchdog.tick();
    watchdog.tick();
    expect(sent).toEqual(["manajer belum menjawab pesan Anda (3 mnt). Sedang berjalan: Migrasi database."]);
    clock.t += 60_000;
    watchdog.tick();
    expect(sent).toHaveLength(1); // never twice for one message
    clock.t = clock.t - WATCHDOG_PING_MS - 60_000 + WATCHDOG_ALERT_MS;
    watchdog.tick();
    watchdog.tick();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe("manajer belum menjawab setelah 10 mnt: masih sibuk dengan Migrasi database.");
    expect(logs).toEqual(["bug: owner message to m unanswered after 10 min (busy)"]);
  });

  test("the watchdog's ping and alert are marked as answers to him, so the gate sends them", () => {
    const { relay, clock } = setup();
    const items: OutItem[] = [];
    const watchdog = createWatchdog({
      pending: () => relay.pending(), push: (i) => void items.push(i), nameOf: () => "manajer", lang: () => relay.lang(), doing: (id) => relay.doing(id),
      managers: () => [{ id: "m", status: "working", exit: null }], now: () => clock.t, log: () => undefined,
    });
    relay.track("m", "q1", QUESTION);
    clock.t += WATCHDOG_PING_MS;
    watchdog.tick();
    clock.t += WATCHDOG_ALERT_MS;
    watchdog.tick();
    expect(items.map((i) => i.why)).toEqual(["answer", "answer"]);
  });

  test("names a suspended session or a connection problem as the cause; an answered message is left alone", () => {
    const s = dog("suspended");
    s.clock.t += WATCHDOG_ALERT_MS;
    s.watchdog.tick();
    expect(s.sent).toEqual(["manajer belum menjawab setelah 10 mnt: sesi dihentikan (suspended)."]);
    const c = dog("working", "connection");
    c.clock.t += WATCHDOG_ALERT_MS;
    c.watchdog.tick();
    expect(c.sent[0]).toContain("masalah koneksi");
    const done = dog();
    done.relay.onEvent(user("q1"));
    done.relay.onEvent(message("Sudah."));
    done.relay.onEvent(turnEnd("q1"));
    done.clock.t += WATCHDOG_ALERT_MS;
    done.watchdog.tick();
    expect(done.sent).toEqual(["Sudah."]);
  });
});

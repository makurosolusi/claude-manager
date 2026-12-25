import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnSwitchCause, ConnSwitchEvent } from "../src/claude/connections.types.ts";
import { BACK_RETRY_MS, OUTAGE_DEDUPE_MS,OutageAlerts, fileAlertStore, outageAnnouncer, type AlertState, type AlertStore } from "../src/host/outage.alert.ts";
import { ownerAlert, type PushResult } from "../src/telegram/telegram.milestone.ts";

// test-only fixtures: a fake clock and an in-memory store that outlives one OutageAlerts (a host restart)
const T0 = Date.parse("2026-12-16T08:00:00Z");
const ref = (name: string) => ({ id: name, name, fp: null });
const ev = (kind: ConnSwitchEvent["kind"], cause: ConnSwitchCause, o: Partial<ConnSwitchEvent> = {}): ConnSwitchEvent =>
  ({ at: new Date(T0).toISOString(), host: "h", from: ref("A"), to: null, cause, managers: ["m1"], workers: 0, kind, ...o });
const out = (cause: ConnSwitchCause = "401") => ev("all-exhausted", cause);
const heal = (n = 2) => ev("owner-pick", "owner", { from: null, to: ref("B"), managers: Array.from({ length: n }, (_, i) => `m${i}`) });

function rig(store: AlertStore = memoryStore(), clock = { t: T0 }, until: number | null = null) {
  const sent = { notify: [] as string[], telegram: [] as string[][], report: [] as string[][], log: [] as string[] };
  const alerts = new OutageAlerts({
    notify: (t) => sent.notify.push(t), telegram: (t, b) => sent.telegram.push([t, b]), report: (t, b) => sent.report.push([t, b]), until: () => until,
    store, now: () => clock.t, log: (l) => sent.log.push(l),
  });
  return { alerts, sent, clock, store };
}
function memoryStore(): AlertStore & { state: AlertState } {
  const s = { state: { sent: {}, open: null } as AlertState, load: () => structuredClone(s.state), save: (n: AlertState) => void (s.state = structuredClone(n)) };
  return s;
}

describe("all connections out: one alert", () => {
  test("sends once on notification, Telegram and the node report, with the plain cause and the one fix", () => {
    const { alerts, sent } = rig();
    expect(alerts.onEvent(out("401"))).toBe("alerted");
    expect(sent.notify).toHaveLength(1);
    expect(sent.telegram).toHaveLength(1);
    expect(sent.report).toHaveLength(1);
    expect(sent.notify[0]).toContain("rejected");
    expect(sent.notify[0]).toContain("Settings > Claude > Connections");
  });

  test("a rate limit names the time it ends; a network failure says to check the internet", () => {
    const until = new Date(2026, 11, 16, 14, 5).getTime();
    const limited = rig(undefined, undefined, until);
    limited.alerts.onEvent(out("429"));
    expect(limited.sent.notify[0]).toContain("until 14:05");
    const net = rig();
    net.alerts.onEvent(out("timeout"));
    expect(net.sent.notify[0]).toContain("internet connection");
  });

  test("a refused request says so, in both languages, and names no quota or network", () => {
    const { alerts, sent } = rig();
    alerts.onEvent(out("refused"));
    expect(sent.notify).toEqual(["A refused the request and no other Claude connection is free; chats wait and send it again by themselves."]);
    expect(sent.telegram).toEqual([["A menolak permintaan dan belum ada koneksi Claude lain yang bisa dipakai.", "Chat menunggu dan mengirimnya lagi sendiri."]]);
  });

  test("an empty balance: whose, when Claude is back, one notice for the whole outage", () => {
    const { alerts, sent } = rig(undefined, undefined, new Date(2026, 11, 16, 17, 40).getTime());
    const announce = outageAnnouncer(alerts, { notify: (t) => sent.notify.push(t), log: () => undefined, history: () => undefined, report: () => (sent.report.push(["raw"]), true) });
    announce(ev("dead", "billing", { from: ref("deepseek"), to: null })); // the failover tells the mark, then the all-out
    announce(ev("all-exhausted", "billing", { from: ref("deepseek") }));
    expect(sent.notify).toEqual(["The balance of deepseek is empty and no other Claude connection is free. Chats wait and go on by themselves at about 17:40. A top-up helps sooner; it is checked again by itself."]);
    expect(sent.report).toHaveLength(1);
    expect(sent.telegram).toEqual([["Saldo deepseek habis dan belum ada koneksi Claude lain yang bisa dipakai.", "Chat menunggu dan lanjut sendiri sekitar jam 17:40.\nYang bisa kamu lakukan: isi ulang saldonya; dicek lagi otomatis."]]);
    const open = rig();
    open.alerts.onEvent(out("billing"));
    expect(open.sent.notify[0]).toContain("Chats wait and go on by themselves when one works again.");
    expect(open.sent.telegram[0]![1]).toContain("Chat menunggu dan lanjut sendiri saat ada yang pulih.");
  });

  test("does not repeat the same cause within 6 h, repeats after, and a different cause alerts at once", () => {
    const { alerts, sent, clock } = rig();
    alerts.onEvent(out("401"));
    clock.t += OUTAGE_DEDUPE_MS - 1;
    expect(alerts.onEvent(out("403"))).toBe("deduped"); // 403 is the same cause (rejected) as 401
    expect(sent.notify).toHaveLength(1);
    expect(alerts.onEvent(out("429"))).toBe("alerted");
    clock.t += 2;
    expect(alerts.onEvent(out("401"))).toBe("alerted");
    expect(sent.notify).toHaveLength(3);
  });

  test("the dedupe survives a host restart (a new instance over the same state)", () => {
    const a = rig();
    a.alerts.onEvent(out("401"));
    const b = rig(a.store, { t: T0 + 3_600_000 });
    expect(b.alerts.onEvent(out("401"))).toBe("deduped");
    expect(b.sent.notify).toHaveLength(0);
  });

  test("a failing channel is logged and the others still go", () => {
    const sent: string[] = [], log: string[] = [];
    const alerts = new OutageAlerts({ notify: () => { throw new Error("no notifier"); }, report: (t) => sent.push(t), store: memoryStore(), now: () => T0, log: (l) => log.push(l) });
    alerts.onEvent(out());
    expect(sent).toHaveLength(1);
    expect(log.some((l) => l.includes("notifying failed: no notifier"))).toBe(true);
  });

  test("an alert Telegram refused is not deduped: the next all-out sends it again, then it is", () => {
    let answer = "refused";
    const tg: string[] = [];
    const alerts = new OutageAlerts({ notify: () => undefined, telegram: (t) => (tg.push(t), answer), report: () => undefined, store: memoryStore(), now: () => T0, log: () => undefined });
    alerts.onEvent(out());
    answer = "queued";
    expect(alerts.onEvent(out())).toBe("alerted");
    expect(alerts.onEvent(out())).toBe("deduped");
    expect(tg).toHaveLength(2);
  });

  test("through the production Telegram adapter: refused is not sent, so not deduped; node and queued are", () => {
    const tg = { push: "refused" as PushResult, node: false, pushed: 0 };
    const telegram = (t: string, b: string) => ownerAlert({ sendable: () => true, push: () => (tg.pushed++, tg.push), now: () => T0, isNode: () => tg.node }, t, b);
    const log: string[] = [];
    const alerts = new OutageAlerts({ notify: () => undefined, telegram, report: () => undefined, store: memoryStore(), now: () => T0, log: (l) => void log.push(l) });
    expect(alerts.onEvent(out())).toBe("alerted"); // refused by the outbox
    expect(alerts.onEvent(out())).toBe("alerted");
    expect([tg.pushed, log.filter((l) => l.includes("sending to Telegram failed")).length]).toEqual([2, 2]);
    tg.node = true; // a node: its report is the alert
    expect(alerts.onEvent(out())).toBe("alerted");
    expect(alerts.onEvent(out())).toBe("deduped");
    expect(alerts.onEvent(out("429"))).toBe("alerted");
    tg.node = false;
    tg.push = "queued";
    expect(alerts.onEvent(out("timeout"))).toBe("alerted");
    expect(alerts.onEvent(out("timeout"))).toBe("deduped");
  });

  test("a host without Telegram (off) alerts once per 6 hours across several spells and a restart", () => {
    const clock = { t: T0 };
    const store = memoryStore();
    const notified: string[] = [];
    const make = () => new OutageAlerts({ notify: (t) => void notified.push(t), telegram: (t, b) => ownerAlert({ sendable: () => false, push: () => "queued", now: () => clock.t, isNode: () => false }, t, b), report: () => undefined, store, now: () => clock.t, log: () => undefined });
    let alerts = make();
    for (let i = 0; i < 4; i++) { // four outage spells, an hour apart, a host restart in the middle
      if (i === 2) alerts = make();
      alerts.onEvent(out());
      alerts.onEvent(heal(1));
      clock.t += 3_600_000;
    }
    expect(notified.filter((t) => !t.includes("Kembali normal"))).toHaveLength(1);
    clock.t = T0 + OUTAGE_DEDUPE_MS;
    expect(alerts.onEvent(out())).toBe("alerted");
  });
});

describe("a connection works again: one kembali normal", () => {
  test("exactly one note on the same channels, then none", () => {
    const { alerts, sent } = rig();
    alerts.onEvent(out());
    expect(alerts.onEvent(heal(2))).toBe("healed");
    expect(sent.notify).toHaveLength(2);
    expect(sent.notify[1]).toContain("Kembali normal");
    expect(sent.notify[1]).toContain("2 chats resumed");
    expect(sent.telegram).toHaveLength(2);
    expect(sent.report).toHaveLength(2);
    expect(alerts.onEvent(heal(1))).toBeNull();
    expect(sent.notify).toHaveLength(2);
  });

  test("no note without an alert before it, and none for an alert that was deduped away", () => {
    const { alerts, sent, clock } = rig();
    expect(alerts.onEvent(heal())).toBeNull();
    alerts.onEvent(out());
    alerts.onEvent(heal());
    clock.t += 1000;
    expect(alerts.onEvent(out())).toBe("deduped");
    expect(alerts.onEvent(heal())).toBeNull();
    expect(sent.notify).toHaveLength(2);
  });

  test("a restart between the alert and the heal still sends the one note", () => {
    const a = rig();
    a.alerts.onEvent(out());
    const b = rig(a.store);
    expect(b.alerts.onEvent(heal())).toBe("healed");
    expect(b.sent.notify).toHaveLength(1);
  });
});

describe("a back message Telegram refused", () => {
  test("is offered again after ten minutes, also after a restart, until taken", () => {
    let answer = "queued";
    const tg: string[] = [];
    const clock = { t: T0 };
    const store = memoryStore();
    const make = () => new OutageAlerts({ notify: () => undefined, telegram: (t) => (tg.push(t), answer), report: () => undefined, store, now: () => clock.t, log: () => undefined });
    const a = make();
    a.onEvent(out());
    answer = "refused";
    a.onEvent(heal());
    a.retry();
    expect(tg).toHaveLength(2);
    clock.t += BACK_RETRY_MS;
    make().retry();
    expect(tg).toHaveLength(3);
    clock.t += BACK_RETRY_MS;
    answer = "queued";
    make().retry();
    clock.t += BACK_RETRY_MS;
    make().retry();
    expect(tg).toEqual([tg[0]!, "Koneksi Claude kembali normal.", "Koneksi Claude kembali normal.", "Koneksi Claude kembali normal."]);
  });

  test("is dropped when everything is out again", () => {
    let answer = "queued";
    const tg: string[] = [];
    const clock = { t: T0 };
    const alerts = new OutageAlerts({ notify: () => undefined, telegram: (t) => (tg.push(t), answer), report: () => undefined, store: memoryStore(), now: () => clock.t, log: () => undefined });
    alerts.onEvent(out());
    answer = "refused";
    alerts.onEvent(heal());
    answer = "queued";
    alerts.onEvent(out("429"));
    clock.t += BACK_RETRY_MS;
    alerts.retry();
    expect(tg).toHaveLength(3);
  });
});

describe("a chat moves to a backup: one plain Indonesian line", () => {
  const sw = (cause: ConnSwitchCause = "429", to = "openai") => ev("switch", cause, { from: ref("Claude"), to: ref(to) });

  test("Telegram and the notification get the sentence, with the facts when wired; no node report", () => {
    const { alerts, sent } = rig();
    const wired = new OutageAlerts({
      notify: (t) => sent.notify.push(t), telegram: (t, b) => sent.telegram.push([t, b]), report: (t, b) => sent.report.push([t, b]),
      facts: (id) => (id === "openai" ? { model: "gpt-6.2-sol", vision: true } : undefined), topUntil: () => new Date(2026, 11, 16, 14, 0).getTime(),
      store: memoryStore(), now: () => T0, log: () => undefined,
    });
    expect(alerts.onEvent(sw())).toBe("switched");
    expect(sent.telegram[0]![0]).toBe("Kuota Claude habis, sementara pakai koneksi openai.");
    expect(sent.report).toHaveLength(0);
    expect(wired.onEvent(sw())).toBe("switched");
    expect(sent.notify[1]).toBe("Kuota Claude habis, sementara pakai gpt-6.2-sol lewat koneksi openai; gambar tetap terbaca. Kembali otomatis sekitar jam 14:00.");
  });

  test("once per destination for 30 minutes, another destination is not held back, and it survives a restart", () => {
    const a = rig();
    expect(a.alerts.onEvent(sw())).toBe("switched");
    a.clock.t += 29 * 60_000;
    expect(a.alerts.onEvent(sw("401"))).toBe("deduped");
    expect(a.alerts.onEvent(sw("429", "gemini"))).toBe("switched");
    expect(rig(a.store, a.clock).alerts.onEvent(sw())).toBe("deduped");
    a.clock.t += 2 * 60_000;
    expect(a.alerts.onEvent(sw())).toBe("switched");
    expect(a.sent.telegram).toHaveLength(3);
  });

  test("a rejected token and the return to the top", () => {
    const { alerts, sent } = rig();
    alerts.onEvent(ev("dead", "401", { from: ref("X"), to: ref("Y") }));
    expect(sent.telegram[0]![0]).toBe("Token X ditolak; sementara pakai koneksi Y. Ganti token di Settings › Claude.");
    alerts.onEvent(ev("back-to-primary", "429", { from: ref("Y"), to: ref("Claude") }));
    expect(sent.telegram[1]![0]).toBe("Kembali ke Claude.");
  });

  test("a failed send is not counted as sent, so the next event tries again", () => {
    const store = memoryStore();
    const alerts = new OutageAlerts({ notify: () => { throw new Error("no notifier"); }, report: () => undefined, store, now: () => T0, log: () => undefined });
    alerts.onEvent(sw());
    expect(store.state.moved).toBeUndefined();
  });
});

describe("announcer and file store", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  test("owned events keep their history line but leave notification and report to the alert; other events pass through", () => {
    const { alerts, sent } = rig();
    const base = { notify: (t: string) => sent.notify.push(`base:${t}`), log: () => undefined, history: (e: ConnSwitchEvent) => sent.log.push(`history:${e.kind}`), report: () => true };
    const announce = outageAnnouncer(alerts, base);
    announce(out());
    announce(ev("dead", "401", { to: ref("B") }));
    announce(ev("dead", "401", { from: null, to: null }));
    expect(sent.log.filter((l) => l.startsWith("history:"))).toEqual(["history:all-exhausted", "history:dead", "history:dead"]);
    expect(sent.notify.filter((n) => n.startsWith("base:"))).toHaveLength(1); // only the event without a destination keeps its own notice
    expect(sent.notify.filter((n) => !n.startsWith("base:"))).toHaveLength(2); // the all-out alert and the plain switch line
  });

  test("the file store round-trips, treats a missing file as empty and names the path of a bad one", () => {
    const dir = mkdtempSync(join(tmpdir(), "outage-"));
    dirs.push(dir);
    const store = fileAlertStore(join(dir, "alerts.json"));
    expect(store.load()).toEqual({ sent: {}, open: null });
    store.save({ sent: { rejected: T0 }, open: "rejected", moved: { b: T0 } });
    expect(store.load()).toEqual({ sent: { rejected: T0 }, open: "rejected", moved: { b: T0 } });
    void Bun.write(join(dir, "bad.json"), "{nope");
    expect(() => fileAlertStore(join(dir, "bad.json")).load()).toThrow(/bad\.json/);
  });
});

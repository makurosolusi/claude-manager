import { describe, expect, test } from "bun:test";
import type { HostArgs, HostResult, HostVerb } from "../src/host/host.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { OutboxItem } from "../src/nodes/nodes.types.ts";
import { createFastLane, FASTLANE_WORKERS_MAX } from "../src/telegram/telegram.fastlane.ts";
import { isStatusQuestion } from "../src/telegram/telegram.fastlane.match.ts";
import { createInbound } from "../src/telegram/telegram.inbound.ts";
import { createRelay } from "../src/telegram/telegram.relay.ts";
import { createWatchdog, WATCHDOG_ALERT_MS } from "../src/telegram/telegram.watchdog.ts";
import type { OutItem, TgMessage } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

const OWNER = 42; // test-only ids
const NOW = 1_800_000_000_000;
useTempHome();

describe("fast lane matcher", () => {
  test.each(["Sekarang udah berapa persen?", "sudah berapa persen total pengerjaannya ?", "berapa persen keseluruhan", "overall progress", "berapa persen","Sudah berapa persen?", "sekarang udah berapa persen?", "status", "Status!", "progress", "gimana progresnya", "status dong", "what's the status?", "how is the progress", "how far are we?", "what percent done"])("%s is a status question", (t) => {
    expect(isStatusQuestion(t)).toBe(true);
  });
  test.each(["status of the build is wrong, fix it", "fix the progress bar", "berapa persen diskon untuk pelanggan baru kita", "tolong cek status deploy production sekarang juga", "push", "", "hello", "status build gagal"])("%s goes to the manager", (t) => {
    expect(isStatusQuestion(t)).toBe(false);
  });
});

const worker = (i: number): WorkerView => ({ taskId: `w${i}`, agentId: null, type: "coder", description: `Task title ${i}`, status: "running", by: null, startedAt: "2026-12-16T00:00:00Z", lastTool: null, unsafe: false, transcriptPath: null });
const digest = { at: NOW, counts: { backlog: 1, todo: 1, in_progress: 2, review: 0, done: 6, blocked: 0, cancelled: 3 }, open: [] };

function lane(o: { workers?: WorkerView[]; fail?: HostVerb; language?: string | null; logs?: string[] } = {}) {
  const workers = o.workers ?? [1, 2, 3, 4, 5, 6, 7].map(worker);
  return createFastLane({
    target: () => "m1", nameOf: () => "chat-m1", doing: () => "Migrasi database tahap 3", queued: () => 1, machine: () => "office", language: () => o.language === undefined ? "id" : o.language,
    call: async <V extends HostVerb>(verb: V, _a: HostArgs<V>) => {
      if (verb === o.fail) throw new Error("store busy");
      return (verb === "tasks.digest" ? digest : { workers }) as HostResult<V>;
    },
    now: () => NOW, log: (l) => void o.logs?.push(l),
  });
}

describe("fast lane reply", () => {
  test("Indonesian reply: percent, workers capped at 5, doing, last node report, queue, closing line", async () => {
    const f = lane();
    f.noteReports("mini", [{ id: "r1", title: "Deploy staging done", createdAt: NOW - 5 * 60_000 } as OutboxItem]);
    const text = (await f.answer("Sekarang udah berapa persen?"))!;
    expect(text).toContain("Tugas: 6/10 selesai (60%).");
    expect(text).toContain("Pekerja berjalan: 7");
    expect(text.match(/^- coder: /gm)).toHaveLength(FASTLANE_WORKERS_MAX);
    expect(text).toContain("- coder: Task title 5");
    expect(text).not.toContain("Task title 6");
    expect(text).toContain("…dan 2 lagi.");
    expect(text).toContain("chat-m1 sedang mengerjakan: Migrasi database tahap 3");
    expect(text).toContain("Laporan node terakhir: Deploy staging done (5 mnt lalu).");
    expect(text).toContain("Pesan Anda yang menunggu manager: 1.");
    expect(text.startsWith("office · ")).toBe(true);
    expect(text.endsWith("Ingin jawaban manager? Tulis pertanyaan lengkap.")).toBe(true);
  });

  test("English when the owner language is English or undetected", async () => {
    expect((await lane({ language: "English" }).answer("status"))!).toContain("Tasks: 6/10 done (60%).");
    expect((await lane({ language: null }).answer("status"))!).toContain("Want the manager's answer? Write the full question.");
  });

  test("a reader that fails leaves its line out and is logged; the rest is still answered", async () => {
    const logs: string[] = [];
    const text = (await lane({ fail: "workers.list", logs }).answer("status"))!;
    expect(text).toContain("Tugas: 6/10");
    expect(text).not.toContain("Pekerja");
    expect(logs.join("\n")).toContain("left out the workers: store busy");
  });

  test("anything but a status question is not answered", async () => {
    expect(await lane().answer("status of the build is wrong, fix it")).toBeNull();
  });
});

describe("fast lane in the inbound path", () => {
  function wired() {
    const pushed: OutItem[] = [];
    const delivered: string[] = [];
    const clock = { t: NOW };
    const relay = createRelay({ push: (i) => void pushed.push(i), nameOf: () => "chat-m1", now: () => clock.t, setTimer: () => 0, clearTimer: () => undefined });
    const f = lane();
    const inbound = createInbound({
      pairing: { isOwner: (from: { id: number } | undefined) => from?.id === OWNER, claim: () => null, owner: () => ({ userId: OWNER, chatId: OWNER, name: "O", username: null, pairedAt: 1 }) } as never,
      callbacks: {} as never, api: () => null, push: (i) => void pushed.push(i), target: () => "m1", managers: () => [], nameOf: () => "chat-m1", sessionOf: (id) => id,
      deliver: async (_id, text) => void delivered.push(text), call: (async () => ({})) as never, recordOrder: () => undefined,
      track: (id, uuid, text) => relay.track(id, uuid, text), fastLane: f.answer, setAfk: () => undefined, onCandidate: () => undefined, now: () => clock.t, log: () => undefined,
    });
    const say = (text: string) => inbound.onUpdate({ update_id: 1, message: { message_id: 1, from: { id: OWNER, is_bot: false, first_name: "O" }, chat: { id: OWNER, type: "private" }, date: 1, text } satisfies TgMessage });
    return { say, pushed, delivered, relay, clock };
  }

  test("a status question is answered by the host and not delivered to the manager", async () => {
    const w = wired();
    await w.say("berapa persen?");
    expect(w.delivered).toEqual([]);
    expect(w.pushed).toHaveLength(1);
    expect(w.pushed[0]!.text).toContain("Tugas: 6/10 selesai (60%).");
    expect(w.relay.size()).toBe(0);
  });

  test("a longer message still goes to the manager", async () => {
    const w = wired();
    await w.say("status of the build is wrong, fix it");
    expect(w.delivered).toHaveLength(1);
    expect(w.relay.size()).toBe(1);
  });

  test("the silence watchdog never fires for a fast-lane message", async () => {
    const w = wired();
    const sent: OutItem[] = [];
    const dog = createWatchdog({ pending: () => w.relay.pending(), push: (i) => void sent.push(i), nameOf: () => "chat-m1", lang: () => "id", doing: () => null, managers: () => [], now: () => w.clock.t, log: () => undefined });
    await w.say("sudah berapa persen?");
    w.clock.t += WATCHDOG_ALERT_MS + 60_000;
    dog.tick();
    expect(w.relay.pending()).toEqual([]);
    expect(sent).toEqual([]);
  });
});

// P13: while he writes, one line names the finished request that says the same and how it went; else what this kind usually takes.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { Task, TaskDetail, TaskHistory, TaskRun } from "../src/tasks/tasks.types.ts";
import { Draft, PastWork } from "../src/web/components/request.similar.tsx";
import { howItWent, similarRequest, type PastRequest } from "../src/web/lib/request.similar.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const DAY = 86_400_000, HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 23, 10);
const TITLE = "Tambah tombol simpan di halaman pembayaran";
const req = (id: number, title: string, over: Partial<PastRequest> = {}): PastRequest => ({ id, title, status: "done", kind: "request", doneAt: NOW - 40 * DAY, updatedAt: NOW, managerId: "m2", ...over });
const detail = (task: Partial<Task> = {}, over: Partial<Pick<TaskDetail, "history" | "runs" | "bounces">> = {}) =>
  ({ task: { id: 5, title: TITLE, status: "done", startedAt: NOW - 3 * HOUR, doneAt: NOW, unverified: false, ...task } as Task, history: [], runs: [], bounces: 0, ...over });
const blocked = (why: string) => ({ kind: "status", new: "blocked", why }) as TaskHistory;
const run = (outcome: TaskRun["outcome"]) => ({ outcome }) as TaskRun;

describe("which request", () => {
  test("a finished one from weeks ago, when each says what the other says", () => {
    expect(similarRequest("tambah tombol simpan di halaman pembayaran", [req(2, TITLE)], NOW)?.id).toBe(2);
  });
  test("an old one that only shares words with a long new text stays unnamed; a fresh one does not", () => {
    const long = `${TITLE} lalu kirim laporan penjualan mingguan kepada seluruh pelanggan melalui surat elektronik dengan lampiran rekapitulasi lengkap`;
    expect(similarRequest(long, [req(2, TITLE)], NOW)).toBeNull();
    expect(similarRequest(long, [req(2, TITLE, { doneAt: NOW - DAY })], NOW)?.id).toBe(2);
  });
});

describe("how it went", () => {
  test("when, how long after its start, and what went wrong", () => {
    expect(howItWent(detail())).toBe("done 23 Dec, 3h after it started");
    expect(howItWent(detail({ unverified: true }, { bounces: 2, history: [blocked("no access to the shop")], runs: [run("failed")] }))).toBe("done 23 Dec, 3h after it started · sent back 2 times · got stuck: no access to the shop · closed without a check");
    expect(howItWent(detail({ startedAt: null }, { bounces: 1, runs: [run("failed"), run("verified")] }))).toBe("done 23 Dec · sent back once · 1 helper failed");
  });
  test("in Indonesian", () => {
    setCurrentLang("id");
    try { expect(howItWent(detail({}, { bounces: 2 }))).toBe("selesai 23 Des, 3 jam setelah dimulai · dikembalikan 2 kali"); }
    finally { setCurrentLang("en"); }
  });
  test("one that is not finished has no such story",() => expect(howItWent(detail({ status: "review", doneAt: null }))).toBeNull());
});

describe("over the box", () => {
  let restore = () => {};
  const real = globalThis.fetch;
  beforeAll(() => {
    restore = installTinyDom();
    const old = { id: 5, title: TITLE, status: "done", kind: "request", doneAt: Date.now() - 40 * DAY, updatedAt: Date.now(), managerId: "m2" };
    globalThis.fetch = (async (url: string) => {
      const path = String(url);
      if (path.includes("/usual")) return Response.json({ usual: { build: { min: [20, 40] } } });
      if (path.includes("/api/tasks/5")) return Response.json(detail({}, { history: [blocked("<b>no access</b>")] }));
      if (path.includes("/api/tasks")) return Response.json({ items: path.includes("status=done") ? [old] : [], next: null, counts: {} });
      return Response.json({ token: "t", on: false });
    }) as unknown as typeof fetch;
  });
  afterAll(async () => { globalThis.fetch = real; await Bun.sleep(20); restore(); });
  test("never two lines: the old request with how it went stands for the usual time, which comes back without it", async () => {
    const draft = new Draft();
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(createElement(PastWork, { draft, project: "p" })));
    draft.type("tambah tombol simpan di halaman pembayaran");
    await Bun.sleep(900);
    flushSync(() => {});
    const html = markupOf(box);
    expect(html).toContain("Looks like:");
    expect(html).toContain("got stuck: <b>no access</b>"); // text of the row: this box writes text as it is
    expect(html).not.toContain("Usually");
    expect(html.match(/role="status"/g)).toHaveLength(1);
    // The language changes while the line is up: how it went follows, though it was read before.
    try {
      setCurrentLang("id");
      flushSync(() => root.render(createElement(PastWork, { draft, project: "p" })));
      expect(markupOf(box)).toContain("Mirip dengan:");
      expect(markupOf(box)).toContain("sempat macet: <b>no access</b>");
      expect(markupOf(box)).not.toContain("got stuck");
    } finally { setCurrentLang("en"); }
    flushSync(() => root.render(createElement(PastWork, { draft, project: "p" })));
    draft.type("tambah halaman bantuan untuk pelanggan baru");
    await Bun.sleep(900);
    flushSync(() => {});
    expect(markupOf(box)).toContain("Usually 20 to 40 min");
    expect(markupOf(box)).not.toContain("Looks like:");
    flushSync(() => root.unmount());
  });
});

import { describe, expect, test } from "bun:test";
import type { ConnSwitchEvent } from "../src/claude/connections.types.ts";
import { plainMove, plainSwitch } from "../src/host/connection.plain.ts";

const ref = (name: string) => ({ id: `id-${name}`, name, fp: null });
const ev = (kind: ConnSwitchEvent["kind"], cause: ConnSwitchEvent["cause"], o: Partial<ConnSwitchEvent> = {}): ConnSwitchEvent =>
  ({ at: "2026-12-16T08:00:00Z", host: "h", from: ref("Claude"), to: ref("openai"), cause, managers: ["m1"], workers: 0, kind, ...o });
const at14 = new Date(2026, 11, 16, 14, 0).getTime();

describe("plainSwitch", () => {
  test("quota gone, with every fact", () => {
    expect(plainSwitch(ev("switch", "429"), { model: "gpt-6.2-sol", vision: true, until: at14 }))
      .toBe("Kuota Claude habis, sementara pakai gpt-6.2-sol lewat koneksi openai; gambar tetap terbaca. Kembali otomatis sekitar jam 14:00.");
  });

  test("without facts the sentence drops the model, image note and time and still reads", () => {
    expect(plainSwitch(ev("switch", "429"))).toBe("Kuota Claude habis, sementara pakai koneksi openai.");
    expect(plainSwitch(ev("switch", "429"), { until: null })).toBe("Kuota Claude habis, sementara pakai koneksi openai.");
  });

  test("no image support is said plainly", () => {
    expect(plainSwitch(ev("switch", "429"), { model: "m1", vision: false })).toBe("Kuota Claude habis, sementara pakai m1 lewat koneksi openai; gambar belum terbaca.");
  });

  test("an empty balance names whose, and when Claude is back or that it is checked again", () => {
    const empty = ev("dead", "billing", { from: ref("deepseek"), to: ref("openai") });
    expect(plainSwitch(empty, { until: at14 })).toBe("Saldo deepseek habis, sementara pakai koneksi openai. Kembali otomatis sekitar jam 14:00.");
    expect(plainSwitch(empty, { model: "big", vision: false })).toBe("Saldo deepseek habis, sementara pakai big lewat koneksi openai; gambar belum terbaca. deepseek dicek lagi otomatis.");
  });

  test.each(["401", "403", "expiry"] as const)("a rejected token (%s) names the fix", (cause) => {
    expect(plainSwitch(ev("dead", cause, { from: ref("X"), to: ref("Y") }))).toBe("Token X ditolak; sementara pakai koneksi Y. Ganti token di Settings › Claude.");
  });

  test("a refused request is not called a quota or an outage", () => {
    expect(plainSwitch(ev("switch", "refused"))).toBe("Claude menolak permintaan, sementara pakai koneksi openai.");
  });

  test("network trouble", () => {
    expect(plainSwitch(ev("switch", "timeout"))).toBe("Claude sedang tidak terjangkau, sementara pakai koneksi openai.");
  });

  test("the return, and nothing for the owner's own pick, all-out or no destination", () => {
    expect(plainSwitch(ev("back-to-primary", "429", { to: ref("Claude") }))).toBe("Kembali ke Claude.");
    expect(plainSwitch(ev("owner-pick", "owner"))).toBeNull();
    expect(plainSwitch(ev("all-exhausted", "401", { to: null }))).toBeNull();
    expect(plainSwitch(ev("switch", "429", { to: null }))).toBeNull();
  });

  test("never shows ids, a status code or the word failover", () => {
    for (const cause of ["401", "429", "5xx", "timeout"] as const) {
      const s = plainSwitch(ev("switch", cause))!;
      expect(s).not.toMatch(/id-|failover|429|401|5xx/i);
    }
  });

  test("plainMove takes bare names (the chat's turn line)", () => {
    expect(plainMove("429", null, "B")).toBe("Kuota Claude habis, sementara pakai koneksi B.");
  });
});

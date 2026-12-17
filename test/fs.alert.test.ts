import { describe, expect, test } from "bun:test";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { FS_ALERT_DEDUPE_MS, fsAlertListener, fsAlertText, type FsAlertState, type FsAlertStore } from "../src/host/fs.alert.ts";
import { onUnavailable, resetFsSafe, safeStat } from "../src/host/fs.safe.ts";

const HOME = homedir(); // paths are only compared as text, never opened
const docs = join(HOME, "Documents", "repo");

function setup(o: { unattended?: boolean; send?: (t: string, b: string) => unknown } = {}) {
  let now = 1_000;
  const sent: string[] = [];
  const logs: string[] = [];
  let saved: FsAlertState = {};
  const store: FsAlertStore = { load: () => saved, save: (s) => void (saved = s) };
  const listen = () =>
    fsAlertListener({
      send: o.send ?? ((_t, b) => void sent.push(b)),
      store, unattended: () => o.unattended ?? false, hostname: () => "office-mac", now: () => now, log: (l) => logs.push(l),
    });
  return { sent, logs, listen, tick: (ms: number) => (now += ms), saved: () => saved };
}

describe("folder alert", () => {
  test("names the folder and says Click Allow on this Mac", () => {
    const s = setup();
    s.listen()({ path: docs, at: 1 });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toContain(`Folder ${docs} isn't answering; macOS is probably asking for permission.`);
    expect(s.sent[0]).toContain("Click Allow on this Mac.");
  });

  test("an unattended node says klik Allow di layar <hostname>", () => {
    expect(fsAlertText(docs, true, "office-mac")).toContain("klik Allow di layar office-mac");
    const s = setup({ unattended: true });
    s.listen()({ path: docs, at: 1 });
    expect(s.sent[0]).toContain("klik Allow di layar office-mac");
    expect(s.sent[0]).not.toContain("this Mac");
  });

  test("is sent once for 6 h, then again", () => {
    const s = setup();
    const on = s.listen();
    on({ path: docs, at: 1 });
    s.tick(FS_ALERT_DEDUPE_MS - 1);
    on({ path: docs, at: 2 });
    expect(s.sent).toHaveLength(1);
    s.tick(2);
    on({ path: docs, at: 3 });
    expect(s.sent).toHaveLength(2);
  });

  test("the dedupe survives a restart (state file) and covers the whole area", () => {
    const s = setup();
    s.listen()({ path: join(HOME, "Documents", "a"), at: 1 });
    s.listen()({ path: join(HOME, "Documents", "b"), at: 2 }); // a new listener, as after a host restart
    expect(s.sent).toHaveLength(1);
    expect(Object.keys(s.saved())).toEqual(["documents"]);
  });

  test("a refused send is not deduped and is logged; a throwing send does not throw", () => {
    let refuse = true;
    const s = setup({ send: () => (refuse ? "refused" : "sent") });
    const on = s.listen();
    on({ path: docs, at: 1 });
    expect(s.saved()).toEqual({});
    expect(s.logs.join("\n")).toContain("outbox refused");
    refuse = false;
    on({ path: docs, at: 2 });
    expect(Object.keys(s.saved())).toHaveLength(1);
    const boom = setup({ send: () => { throw new Error("down"); } });
    expect(() => boom.listen()({ path: docs, at: 1 })).not.toThrow();
    expect(boom.logs.join("\n")).toContain("down");
  });

  test("a real fs.safe timeout (fake hanging helper) reaches the listener once, and stops after unsubscribe", async () => {
    const hang = `process.on("message", () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000));`;
    resetFsSafe({ source: hang, timeoutMs: 150 });
    const seen: string[] = [];
    const off = onUnavailable((e) => seen.push(e.path));
    try {
      const path = join(tmpdir(), "fs-alert-hang");
      expect(await safeStat(path)).toEqual({ ok: false, reason: "unavailable" });
      expect(seen).toEqual([path]);
      off();
      await safeStat(join(tmpdir(), "fs-alert-hang-2"));
      expect(seen).toHaveLength(1);
    } finally {
      off();
      resetFsSafe();
    }
  });
});

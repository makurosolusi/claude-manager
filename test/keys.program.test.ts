import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { KEYS_BIN, keysVersion } from "../scripts/build.keys.ts";
import type { KeysEvent, KeysSay } from "../src/server/keys.types.ts";
import type { OutsideKey } from "../src/shortcuts/shortcuts.defaults.ts";

const PROGRAM = join(KEYS_BIN, "keys");

describe("the committed key listener", () => {
  const read = (name: string) => readFileSync(join(KEYS_BIN, name));

  test("was built from the committed sources (else run `bun run build:keys` on a Mac)", () => {
    expect(read("version").toString().trim()).toBe(keysVersion());
    expect(read("binary.sha256").toString().trim()).toBe(createHash("sha256").update(read("keys")).digest("hex"));
  });

  test("is universal, small and complete", () => {
    expect(readdirSync(KEYS_BIN).sort()).toEqual(["binary.sha256", "keys", "version"]);
    expect(readdirSync(KEYS_BIN).reduce((sum, name) => sum + statSync(join(KEYS_BIN, name)).size, 0)).toBeLessThan(1024 * 1024);
    const program = read("keys");
    expect(program.readUInt32BE(0)).toBe(0xcafebabe);
    const cpus = Array.from({ length: program.readUInt32BE(4) }, (_, i) => program.readUInt32BE(8 + i * 20));
    expect(cpus.sort()).toEqual([0x01000007, 0x0100000c]); // x86_64, arm64
    expect(statSync(PROGRAM).mode & 0o111).not.toBe(0);
  });
});

// The real program on this Mac. It is never told to show a sign, and takes only a key nobody presses by chance.
const UNUSED = { code: "Backquote", mods: ["ctrl", "alt", "shift", "cmd"] } satisfies Omit<OutsideKey, "id">;
const dictate: OutsideKey = { id: "dictate", ...UNUSED };
/** The same key a second time is refused, which also shows that the lines before it were handled. */
const replies: OutsideKey = { id: "replies", ...UNUSED };
const taken = (id: OutsideKey["id"], why: "app" | "system" = "app"): KeysEvent => ({ ev: "taken", id, why });

/** Whether macOS's "picture of an area" key (Cmd+Shift+4, entry 30) is on; an entry never changed is on. */
function screenshotKeyOn(): boolean {
  if (process.platform !== "darwin") return false;
  const p = Bun.spawnSync(["sh", "-c", "defaults export com.apple.symbolichotkeys - | plutil -extract AppleSymbolicHotKeys.30.enabled raw -o - -"], { stdout: "pipe", stderr: "pipe" });
  return p.exitCode !== 0 || !["false", "0"].includes(p.stdout.toString().trim());
}

describe.skipIf(process.platform !== "darwin")("the key listener on this Mac", () => {
  const running: Bun.Subprocess[] = [];
  afterEach(() => { for (const p of running.splice(0)) p.kill(); });

  function start() {
    const child = Bun.spawn([PROGRAM], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    running.push(child);
    const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    const events: KeysEvent[] = [];
    let rest = "";
    return {
      child,
      events,
      say(line: KeysSay | string) {
        child.stdin.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
        child.stdin.flush();
      },
      /** Reads until `count` events arrived; the test's own time limit ends a wait for one that never comes. */
      async until(count: number) {
        while (events.length < count) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`the listener ended after ${JSON.stringify(events)}`);
          const lines = (rest + value).split("\n");
          rest = lines.pop()!;
          events.push(...lines.map((line) => JSON.parse(line) as KeysEvent));
        }
        return events.slice(1);
      },
    };
  }

  test("says first whether the screen is locked", async () => {
    const keys = start();
    await keys.until(1);
    expect(keys.events[0]).toEqual({ ev: "locked", locked: expect.any(Boolean) });
  });

  test("ends with exit 0 when its input closes, and frees its keys", async () => {
    const first = start();
    first.say({ set: [dictate, replies] });
    expect(await first.until(2)).toEqual([taken("replies")]);
    const began = Date.now();
    first.child.stdin.end();
    expect(await first.child.exited).toBe(0);
    expect(Date.now() - began).toBeLessThan(1000);
    const next = start();
    next.say({ set: [dictate, replies] });
    expect(await next.until(2)).toEqual([taken("replies")]);
  });

  test("ends when the program that started it is killed", async () => {
    const parent = Bun.spawn([process.execPath, "-e", `const c = Bun.spawn([${JSON.stringify(PROGRAM)}], { stdin: "pipe", stdout: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000);`], { stdout: "pipe" });
    running.push(parent);
    const pid = Number(new TextDecoder().decode((await parent.stdout.getReader().read()).value));
    const alive = () => { try { return process.kill(pid, 0); } catch { return false; } };
    expect(alive()).toBe(true);
    parent.kill("SIGKILL");
    await parent.exited;
    const end = Date.now() + 1000;
    while (alive() && Date.now() < end) await Bun.sleep(10);
    expect(alive()).toBe(false);
  });

  test("tells a second copy that another app has the key, until the first lets it go", async () => {
    const first = start(), second = start();
    first.say({ set: [dictate, replies] });
    await first.until(2);
    second.say({ set: [dictate] });
    expect(await second.until(2)).toEqual([taken("dictate")]);
    first.say({ set: [] });
    const other = { ...UNUSED, code: "Minus" };
    first.say({ set: [{ id: "conversation", ...other }, { id: "endConversation", ...other }] });
    await first.until(3); // its refusal shows that the empty set before it was handled
    second.say({ set: [dictate, replies] });
    expect((await second.until(3)).slice(1)).toEqual([taken("replies")]);
  });

  test.skipIf(!screenshotKeyOn())("leaves macOS's own keys alone", async () => {
    const keys = start();
    keys.say({ set: [{ id: "dictate", code: "Digit4", mods: ["cmd", "shift"] }] });
    expect(await keys.until(2)).toEqual([taken("dictate", "system")]);
  });

  test("ignores what it cannot read, item by item", async () => {
    const keys = start();
    for (const line of ["", "not json", "[1]", "null", '{"set":5}', '{"sign":{"kind":"loud"}}', '{"sign":7}', '{"other":true}']) keys.say(line);
    keys.say(JSON.stringify({ set: [null, 3, { id: "dance", ...UNUSED }, { ...dictate, code: "F13" }, { ...dictate, mods: ["hyper"] }, { id: "dictate" }, dictate, replies] }));
    expect(await keys.until(2)).toEqual([taken("replies")]);
    keys.child.stdin.end();
    expect(await keys.child.exited).toBe(0);
  });
});

import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCallbacks } from "../src/telegram/telegram.callbacks.ts";
import type { TelegramCallbacks } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import type { TgCallbackQuery } from "../src/telegram/telegram.types.ts";
import { removeTempDir } from "./test.home.ts";

// Inline buttons (H4): one nonce per button, the action kept server-side, checked for owner, chat, message, expiry and use.

const T0 = 1_800_000_000_000; // test-only clock start
const OWNER = 1001;
const TTL = 60_000;
const MSG = 77;

let dir: string;
let db: Database;
let clock: number;
let cb: TelegramCallbacks;

/** A press of `data` by `from` on message `messageId` in chat `chatId`. */
const press = (data: string, o: { from?: number; chatId?: number; messageId?: number; type?: "private" | "group" } = {}): TgCallbackQuery => ({
  id: "q1", from: { id: o.from ?? OWNER, is_bot: false, first_name: "Owner" }, data,
  message: { message_id: o.messageId ?? MSG, chat: { id: o.chatId ?? OWNER, type: o.type ?? "private" } },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tg-cb-"));
  db = openTelegramDb(join(dir, "telegram.db"));
  clock = T0;
  cb = createCallbacks({ db, now: () => clock });
});
afterEach(() => {
  db.close();
  removeTempDir(dir);
});

/** An Allow/Deny pair bound to the owner's message MSG. */
function pair() {
  const allow = cb.issue("approval.allow", "ap-1", TTL);
  const deny = cb.issue("approval.deny", "ap-1", TTL);
  cb.bind([allow, deny], OWNER, MSG);
  return { allow, deny };
}

describe("issue", () => {
  test("each button gets its own random nonce of at most 64 bytes, carrying no action", () => {
    const { allow, deny } = pair();
    expect(allow).not.toBe(deny);
    for (const n of [allow, deny]) {
      expect(Buffer.byteLength(n)).toBeLessThanOrEqual(64);
      expect(n).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(n).not.toContain("approval");
    }
  });

  test("an unknown action or a non-positive ttl is refused", () => {
    expect(() => cb.issue("grant.all" as never, "x", TTL)).toThrow("unknown action");
    expect(() => cb.issue("approval.allow", "x", 0)).toThrow("ttl");
  });
});

describe("redeem", () => {
  test("the owner's press on the right message returns the server-side action and target", () => {
    const { allow } = pair();
    expect(cb.redeem(press(allow), OWNER)).toEqual({ nonce: allow, action: "approval.allow", target: "ap-1", chatId: OWNER, messageId: MSG });
  });

  test("replay: a nonce works once, and its sibling on the same message is spent too", () => {
    const { allow, deny } = pair();
    expect(cb.redeem(press(allow), OWNER)?.action).toBe("approval.allow");
    expect(cb.redeem(press(allow), OWNER)).toBeNull();
    expect(cb.redeem(press(deny), OWNER)).toBeNull();
  });

  test("forgery: another user, another chat, a group, another message or a made-up nonce get nothing", () => {
    const { allow } = pair();
    expect(cb.redeem(press(allow, { from: 666 }), OWNER)).toBeNull();
    expect(cb.redeem(press(allow, { chatId: 666 }), OWNER)).toBeNull();
    expect(cb.redeem(press(allow, { type: "group" }), OWNER)).toBeNull();
    expect(cb.redeem(press(allow, { messageId: MSG + 1 }), OWNER)).toBeNull();
    expect(cb.redeem(press("approval.allow:ap-1"), OWNER)).toBeNull();
    expect(cb.redeem(press("A".repeat(22)), OWNER)).toBeNull();
    expect(cb.redeem({ ...press(allow), message: undefined }, OWNER)).toBeNull();
    expect(cb.redeem(press(allow), OWNER)?.action).toBe("approval.allow"); // none of the above spent it
  });

  test("an unbound nonce (no message yet) is refused", () => {
    const n = cb.issue("stop.confirm", "s-1", TTL);
    expect(cb.redeem(press(n), OWNER)).toBeNull();
  });

  test("binding happens once: a second bind cannot move a nonce to another message", () => {
    const { allow } = pair();
    cb.bind([allow], OWNER, MSG + 5);
    expect(cb.redeem(press(allow, { messageId: MSG + 5 }), OWNER)).toBeNull();
    expect(cb.redeem(press(allow), OWNER)).not.toBeNull();
  });

  test("an expired nonce is refused, and prune removes it", () => {
    const { allow } = pair();
    clock = T0 + TTL;
    expect(cb.redeem(press(allow), OWNER)).toBeNull();
    createStore({ db, now: () => clock }).prune(clock);
    expect(db.query("SELECT count(*) AS n FROM tg_callbacks").get()).toEqual({ n: 0 });
  });
});

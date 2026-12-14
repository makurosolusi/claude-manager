import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import type { Backend } from "../src/secrets/secrets.backend.ts";
import { readIndex } from "../src/secrets/secrets.index.ts";
import type { TelegramStore, TelegramToken } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { createPairing, type PairingService } from "../src/telegram/telegram.pairing.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import { cleanToken, createTokenService, GETME_TIMEOUT_MS } from "../src/telegram/telegram.token.ts";
import { TELEGRAM_TOKEN_SECRET, TgApiError, type TgApi } from "../src/telegram/telegram.types.ts";
import { fakeError, startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { useTempHome } from "./test.home.ts";

// The token service: clean the paste, check it with getMe (fake Bot API, no network), store it, never hand it back.

const home = useTempHome();
const T0 = 1_800_000_000_000; // test-only clock start
const OTHER_TOKEN = "987654321:BBotherTOKENotherTOKENotherTOKENoth"; // test-only
const OWNER = 1001;

/** A minimal Bot API client for the fake, so these tests do not depend on Group A's transport. */
const apiAt = (url: string, timeouts: number[] = []) => (token: string): TgApi => ({
  async call<T>(method: string, params: Record<string, unknown> | FormData, timeoutMs?: number): Promise<T> {
    timeouts.push(timeoutMs ?? 0);
    const res = await fetch(`${url}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params) });
    const b = (await res.json()) as { ok: boolean; result: T; error_code: number; description: string };
    if (!b.ok) throw new TgApiError(method, b.error_code, b.description);
    return b.result;
  },
});

let fake: FakeTelegram;
let values: Map<string, string>;
let db: Database;
let store: TelegramStore;
let pairing: PairingService;
let os: string[];
let timeouts: number[];
let svc: TelegramToken;

const backend: Backend = {
  label: "memory",
  put: async (n, v) => void values.set(n, v),
  read: async (n) => values.get(n) ?? null,
  remove: async (n) => void values.delete(n),
};
const notify = { chat: async () => undefined, os: (t: string, b: string) => void os.push(`${t}: ${b}`) };
const makeSvc = (url: string, b: Backend = backend) => createTokenService({ store, apiFor: apiAt(url, timeouts), now: () => T0, backend: b, pairing, notify });

/** Pairs OWNER through the real flow. */
function pairOwner() {
  const { code } = pairing.open(fake.bot.username);
  pairing.claim({ message_id: 1, date: 0, from: { id: OWNER, is_bot: false, first_name: "Owner" }, chat: { id: OWNER, type: "private" }, text: `/start ${code}` });
  pairing.confirm();
}

/** The CliError `fn` rejects with. */
async function failure(fn: () => Promise<unknown>): Promise<CliError> {
  const err = await fn().then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  return err as CliError;
}

beforeEach(() => {
  fake = startFakeTelegram();
  values = new Map();
  os = [];
  timeouts = [];
  db = openTelegramDb(join(home.home, "telegram.db"));
  store = createStore({ db, now: () => T0 });
  pairing = createPairing({ db, now: () => T0, notify });
  svc = makeSvc(fake.url);
});
afterEach(async () => {
  db.close();
  await fake.stop();
});

describe("cleanToken", () => {
  test("trims spaces and quotes, and finds the token in BotFather's whole reply", () => {
    const t = fake.token;
    for (const paste of [t, `  ${t}\n`, `"${t}"`, `'${t}'`, `“${t}”`, `\`${t}\``, `Use this token to access the HTTP API:\n${t}\nKeep it secure`]) {
      expect(cleanToken(paste) === t).toBe(true);
    }
  });

  test("a non-token or two different tokens are refused without repeating the paste", () => {
    const bad = cleanTokenError("not-a-token-hunter2");
    expect(bad.code).toBe("telegram-token-format");
    expect(bad.message.includes("hunter2")).toBe(false);
    expect(cleanTokenError(`${fake.token} ${OTHER_TOKEN}`).message).toContain("more than one");
  });
});

function cleanTokenError(paste: string): CliError {
  try {
    cleanToken(paste);
  } catch (err) {
    return err as CliError;
  }
  throw new Error("cleanToken accepted a bad paste");
}

describe("set", () => {
  test("a valid token is checked with getMe (10 s), stored, and only the bot info comes back", async () => {
    const bot = await svc.set(`  "${fake.token}" `);
    expect(bot).toEqual(fake.bot);
    expect(Object.keys(bot).sort()).toEqual(["id", "name", "username"]);
    expect(timeouts[0]).toBe(GETME_TIMEOUT_MS);
    expect(values.get(TELEGRAM_TOKEN_SECRET) === fake.token).toBe(true);
    expect((await readIndex())[TELEGRAM_TOKEN_SECRET]?.note).toBe(`Telegram bot @${fake.bot.username}`);
    expect([store.get("botId"), store.get("botUsername"), svc.state()]).toEqual([String(fake.bot.id), fake.bot.username, "ok"]);
    expect(os.join("\n").includes(fake.token)).toBe(false);
  });

  test("401 (wrong or revoked), 404 (malformed) and an unreachable API each get their own error; nothing is stored", async () => {
    fake.script("getMe", fakeError.unauthorized(), fakeError.notFound());
    expect((await failure(() => svc.set(fake.token))).code).toBe("telegram-token-refused");
    expect((await failure(() => svc.set(fake.token))).code).toBe("telegram-token-malformed");
    const dead = startFakeTelegram();
    const url = dead.url;
    await dead.stop();
    const net = await failure(() => makeSvc(url).set(fake.token));
    expect([net.code, net.reason, net.message.includes(fake.token)]).toEqual(["telegram-network", "server", false]);
    expect(values.size).toBe(0);
    expect(svc.state()).toBe("missing");
  });

  test("the same bot with a new token keeps the pairing and tells the owner through the bot", async () => {
    await svc.set(fake.token);
    pairOwner();
    store.setOffset(41);
    const rotated = `${fake.bot.id}:CCrotatedTOKENrotatedTOKENrotatedTO`; // test-only
    const same = startFakeTelegram({ token: rotated, bot: fake.bot });
    try {
      await makeSvc(same.url).set(rotated);
      expect(pairing.owner()?.userId).toBe(OWNER);
      expect(store.offset()).toBe(41);
      expect(same.callsTo("sendMessage").map((c) => c.params.chat_id)).toEqual([OWNER]);
    } finally {
      await same.stop();
    }
  });

  test("a different bot resets pairing and offset, tells the old chat through the old bot, and raises an OS notice", async () => {
    await svc.set(fake.token);
    pairOwner();
    store.setOffset(41);
    os = [];
    const other = startFakeTelegram({ token: OTHER_TOKEN, bot: { id: 987654321, username: "other_bot", name: "Other" } });
    try {
      const svc2 = createTokenService({ store, apiFor: (t) => apiAt(t === OTHER_TOKEN ? other.url : fake.url)(t), now: () => T0, backend, pairing, notify });
      expect((await svc2.set(OTHER_TOKEN)).username).toBe("other_bot");
      expect(fake.callsTo("sendMessage").map((c) => [c.params.chat_id, String(c.params.text).includes("no longer paired")])).toEqual([[OWNER, true]]);
      expect(pairing.owner()).toBeNull();
      expect(store.offset()).toBe(0);
      expect(os.some((l) => l.includes("@other_bot") && l.includes("pair again"))).toBe(true);
    } finally {
      await other.stop();
    }
  });
});

describe("read, remove, dead", () => {
  test("read returns the stored value in-process; a failing store is unreadable, with an OS notice", async () => {
    await svc.set(fake.token);
    expect((await svc.read()) === fake.token).toBe(true);
    const broken = makeSvc(fake.url, { ...backend, read: async () => { throw new Error("keychain locked"); } });
    expect(await broken.read()).toBeNull();
    expect(broken.state()).toBe("unreadable");
    expect(os.some((l) => l.includes("keychain locked"))).toBe(true);
  });

  test("markDead marks the token dead until a valid one is set", async () => {
    await svc.set(fake.token);
    svc.markDead();
    expect(svc.state()).toBe("dead");
    await svc.read();
    expect(svc.state()).toBe("dead");
    await svc.set(fake.token);
    expect(svc.state()).toBe("ok");
  });

  test("a dead token stays dead across a restart, and a new value set outside the service (CLI secret set) clears it", async () => {
    await svc.set(fake.token);
    await svc.read();
    svc.markDead();
    const restarted = makeSvc(fake.url);
    await restarted.read();
    expect(restarted.state()).toBe("dead"); // the same refused value
    values.set(TELEGRAM_TOKEN_SECRET, OTHER_TOKEN); // what `claude-manager secret set telegram-bot-token` does
    const afterCli = makeSvc(fake.url);
    expect((await afterCli.read()) === OTHER_TOKEN).toBe(true);
    expect(afterCli.state()).toBe("ok");
  });

  test("a token replaced through the dashboard clears dead", async () => {
    await svc.set(fake.token);
    await svc.read();
    svc.markDead();
    const rotated = `${fake.bot.id}:DDrotatedTOKENrotatedTOKENrotatedTO`; // test-only
    const same = startFakeTelegram({ token: rotated, bot: fake.bot });
    try {
      const next = makeSvc(same.url);
      await next.set(rotated);
      expect(next.state()).toBe("ok");
      await next.read();
      expect(next.state()).toBe("ok");
    } finally {
      await same.stop();
    }
  });

  test("remove tells the paired chat, deletes the secret and the pairing, and reports whether it existed", async () => {
    await svc.set(fake.token);
    pairOwner();
    expect(await svc.remove()).toBe(true);
    expect(fake.callsTo("sendMessage").map((c) => c.params.chat_id)).toEqual([OWNER]);
    expect([values.has(TELEGRAM_TOKEN_SECRET), Object.hasOwn(await readIndex(), TELEGRAM_TOKEN_SECRET)]).toEqual([false, false]);
    expect([pairing.owner(), store.get("botId"), svc.state()]).toEqual([null, null, "missing"]);
    expect(await svc.remove()).toBe(false);
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { home } from "../src/app.paths.ts";
import { openDb } from "../src/db/db.schema.ts";
import { saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { sendText } from "../src/peers/peers.chat.actions.ts";
import { managerSender } from "../src/peers/peers.chat.ts";
import { messageTurnText } from "../src/peers/peers.direct.ts";
import { ensureIdentity, setHiddenProjects } from "../src/peers/peers.identity.ts";
import type { Perms } from "../src/peers/peers.perms.ts";
import { readThread } from "../src/peers/peers.thread.ts";
import { cleanSetups, setup } from "./peers.direct.helpers.ts";
import { useTempHome } from "./test.home.ts";

// What a manager writes to a friend in a message turn names no project that friend may not see (#323).

useTempHome();
afterEach(cleanSetups);

const record = (id: string, cwd: string, more: object = {}) => ({ id, cwd, projectKey: cwd.replace(/\W/g, "-"), label: `home · ${id}`, status: "waiting", mode: "chat", createdAt: "2026-12-01T00:00:00Z", restarts: [], ...more }) as unknown as ManagerRecord;

/** This device: kasir and shop are shown, gudang-pusat is hidden, payroll denied, Central's own project and a folder without a manager are in no list. */
async function talk(o: { trust?: "mine" | "contact"; central?: boolean; perms?: Perms } = {}) {
  const s = await setup({ perms: { deny: ["payroll"] }, ...o });
  const at = (name: string) => `${home()}/Projects/${name}`;
  saveState({ version: 1, pins: {}, managers: [record("kasir", at("kasir")), record("shop", at("shop")), record("gudang", at("gudang-pusat")), record("payroll", at("payroll")), record("web", at("web")), record("shopadmin", at("shop-admin")), record("c", at("menara"), { central: true })] });
  mkdirSync(at("arsip-lama"), { recursive: true });
  const db = openDb();
  db.run("INSERT OR IGNORE INTO sessions (id, project_cwd) VALUES ('x', ?)", [at("arsip-lama")]);
  db.close();
  await setHiddenProjects(["gudang-pusat", "web", "shop-admin"], s.ctx.dir);
  const me = await ensureIdentity(s.ctx.dir);
  const m = s.send({ text: "what are you working on?" });
  const from = managerSender(me, s.managers[0]!);
  const say = async (text: string, turn = true): Promise<string> => {
    try { return await sendText(s.ctx, s.db, from, m.thread, text, turn ? "message-turn" : undefined); } catch (err) { return (err as Error).message; }
  };
  const sent = () => readThread(s.db, m.thread, me.deviceId, false).filter((x) => x.mine).map((x) => x.text);
  return { s, say, sent, at };
}

for (const central of [false, true]) {
  describe(central ? "Central in a message turn" : "a manager in a message turn", () => {
    test("a name, folder or path of a project the friend may not see is refused, and nothing is sent", async () => {
      const { say, sent, at } = await talk({ central });
      for (const text of [
        "gudang-pusat is almost done", "Soal GUDANG-PUSAT: besok", "gudang pusat-nya besok", "Gudang_Pusat", "(payroll)", "see payroll/README.md", `it is in ${at("payroll")}/src`,
        "menara runs it", "arsip-lama too", "shop-admin is next", "pay​roll", "ｐａｙｒｏｌｌ", `under ${at("web")}/index.html`, "in Projects/web now",
      ]) expect([text, await say(text)]).toEqual([text, expect.stringContaining("may not see")]);
      expect(sent()).toEqual([]);
      expect(await say("payroll")).toContain("Answer without it");
    });

    test("what he may see, ordinary words and parts of words go out", async () => {
      const { say, sent } = await talk({ central });
      const fine = ["kasir is almost done", "the shop opens at nine", "a web page, or the web", "payrolls and menaraku", "gudang kita di pusat kota"];
      for (const text of fine) expect(await say(text)).toStartWith("Sent to thread");
      expect(sent()).toEqual(fine);
    });
  });
}

test("the owner's own device hears every name, and a normal turn is not checked", async () => {
  const own = await talk({ trust: "mine" });
  expect(await own.say("payroll is done")).toStartWith("Sent to thread");
  const friend = await talk();
  expect(await friend.say("payroll is done", false)).toStartWith("Sent to thread");
});

test("the turn text tells the manager not to name them, for a friend only", () => {
  const text = (friend: boolean) => messageTurnText("ABCDEFGHJKMNPQRS", [{ label: "x", text: "hi", friend }]);
  expect(text(true)).toContain("Do not name a project this person can't see, and do not say that there are others.");
  expect(text(false)).not.toContain("Do not name a project");
});

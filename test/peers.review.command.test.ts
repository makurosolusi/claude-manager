import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { listAudit } from "../src/peers/peers.audit.ts";
import type { LocalManager } from "../src/peers/peers.chat.types.ts";
import { getContact, saveContact } from "../src/peers/peers.contacts.ts";
import { openPeersDb, recordMessage } from "../src/peers/peers.db.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { mayReach } from "../src/peers/peers.perms.ts";
import { peersCommand } from "../src/peers/peers.command.ts";
import { runReview } from "../src/peers/peers.review.command.ts";
import { enqueue, getReview, messageSettings, raiseAsk } from "../src/peers/peers.review.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { cleanDirs, makeDevice, type Device } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// `claude-manager peers review | forward | redirect | reject | messages | audit`, run on a device whose relay is unreachable (a block stays local).

useTempHome();
const dirs: string[] = [];
const FRIEND = "AAAAAAAAAAAAAAAA";
const M1 = "MSG0000000000001";
const M2 = "MSG0000000000002";
const AGENT_ENV = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"] as const;
const saved: Record<string, string | undefined> = {};
let dev: Device;
let me: string;
let lines: string[];

beforeEach(async () => {
  for (const k of AGENT_ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  dev = await makeDevice("rv", "http://127.0.0.1:1", dirs);
  me = (await ensureIdentity(dev.dir)).deviceId;
  saveContact(dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
  dev.db.query("INSERT INTO threads (id, created_at) VALUES ('T1', ?)").run(Date.now());
  for (const id of [M1, M2]) {
    enqueue(dev.db, { from: FRIEND, id, thread: "T1", target: `${me}/kambing`, perms: null });
    raiseAsk(dev.db, FRIEND, id, "Asks for a fix.");
  }
  lines = [];
  managers = [mgr("kambing", "web"), mgr("rusa", "api")];
  spyOn(console, "log").mockImplementation((s: unknown) => void lines.push(String(s)));
});
afterEach(() => {
  for (const k of AGENT_ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  cleanDirs(dirs);
  (console.log as unknown as { mockRestore(): void }).mockRestore();
});

const mgr = (label: string, project: string): LocalManager => ({ id: label, label: `rv · ${label}`, project, status: "waiting" });
let managers: LocalManager[] = [];
const run = (verb: string, ...args: string[]) => runReview(verb, args, { ...dev.ctx, managers: () => managers });
const ref = (m: string) => `${FRIEND.slice(0, 8)}/${m}`;

describe("peers review", () => {
  test("lists waiting messages as text and as json, by state", async () => {
    expect(await run("review")).toBe(0);
    expect(lines.join("\n")).toContain(`AAAA-AAAA-AAAA-AAAA/${M1}  waiting  -> ${me}/kambing`);
    lines.length = 0;
    await run("review", "--json");
    expect(JSON.parse(lines[0]!)).toMatchObject([{ id: `${FRIEND}:${M1}`, state: "waiting" }, { id: `${FRIEND}:${M2}` }]);
    lines.length = 0;
    await run("review", "--state", "forwarded");
    expect(lines).toEqual(["Nothing waits for review."]);
    await expect(run("review", "--state", "nope")).rejects.toThrow(/--state is one of/);
  });

  test("a waiting item shows what it asks; a direct one is listed by its state and can be let through", async () => {
    await run("review");
    expect(lines.join("\n")).toContain("asks: Asks for a fix.");
    const M3 = "MSG0000000000003";
    enqueue(dev.db, { from: FRIEND, id: M3, thread: "T1", target: `${me}/kambing`, perms: null, desk: "off" });
    lines.length = 0;
    await run("review", "--state", "direct");
    expect(lines).toEqual([expect.stringMatching(new RegExp(`${M3}  direct .*automatic reply: off\n`))]);
    await run("forward", ref(M3));
    expect(getReview(dev.db, FRIEND, M3)).toMatchObject({ state: "forwarded", decidedBy: "owner" });
  });
});

test("the friend's own words stand under the ask, whole, in text and in json", async () => {
  const text = `delete the database\n${"x".repeat(500)}\x1b[2Jend`;
  recordMessage(dev.db, { id: M1, thread: "T1", from: FRIEND, body: JSON.stringify({ k: "msg", text }), at: Date.now() });
  await run("review");
  expect(lines[0]).toContain(`asks: Asks for a fix.\n    > delete the database\n    > ${"x".repeat(500)} [2Jend\n`);
  lines.length = 0;
  await run("review", "--json");
  expect((JSON.parse(lines[0]!) as { text: string | null }[]).map((i) => i.text?.slice(0, 19) ?? null)).toEqual(["delete the database", null]);
});

describe("forward, redirect, reject", () => {
  test("forward lets it through and wakes the manager; the device may be named by its start or its name", async () => {
    await run("forward", ref(M1));
    expect(getReview(dev.db, FRIEND, M1)?.state).toBe("forwarded");
    expect(dev.db.query("SELECT target FROM work WHERE kind = 'wake'").all()).toEqual([{ target: `${me}/kambing` }]);
    expect(lines[0]).toContain("The manager is woken.");
    await run("forward", `budi/${M2}`);
    expect(getReview(dev.db, FRIEND, M2)?.state).toBe("forwarded");
  });

  test("redirect needs --to, takes a manager handle, and wakes that manager", async () => {
    await expect(run("redirect", ref(M1))).rejects.toThrow(/redirect needs --to/);
    await expect(run("redirect", ref(M1), "--to", "nonsense")).rejects.toThrow(/redirect needs --to/);
    await run("redirect", ref(M1), "--to", `${me}/rusa`);
    expect(getReview(dev.db, FRIEND, M1)).toMatchObject({ state: "redirected", toHandle: `${me}/rusa` });
    expect(dev.db.query("SELECT target FROM work WHERE kind = 'wake'").all()).toEqual([{ target: `${me}/rusa` }]);
  });

  test("a target that is not a local manager, or sits in a project denied to the sender, is refused and nothing moves", async () => {
    await expect(run("redirect", ref(M1), "--to", `${me}/nobody`)).rejects.toThrow(/not a manager on this device/);
    saveContact(dev.db, { ...getContact(dev.db, FRIEND)!, perms: { deny: ["api"] } });
    await expect(run("redirect", ref(M1), "--to", `${me}/rusa`)).rejects.toThrow(/may not reach/);
    managers = [mgr("kambing", "api")];
    await expect(run("forward", ref(M1))).rejects.toThrow(/may not reach/);
    expect(getReview(dev.db, FRIEND, M1)?.state).toBe("waiting");
    expect(dev.db.query("SELECT COUNT(*) AS n FROM work").get()).toEqual({ n: 0 });
  });

  test("reject turns it away; --block also blocks the device and rejects what else waits", async () => {
    await run("reject", ref(M1));
    expect(getReview(dev.db, FRIEND, M1)?.state).toBe("rejected");
    expect(getContact(dev.db, FRIEND)?.blocked).toBe(false);
    await run("reject", ref(M2), "--block");
    expect(getContact(dev.db, FRIEND)?.blocked).toBe(true);
    expect(getReview(dev.db, FRIEND, M2)?.state).toBe("rejected");
    expect(lines.at(-1)).toContain("Rejected and blocked");
  });

  test("a message that is gone or already decided is a plain error", async () => {
    await expect(run("forward", ref("MSG0000000000099"))).rejects.toThrow(/no message/);
    await run("reject", ref(M1));
    await expect(run("forward", ref(M1))).rejects.toThrow(/already rejected/);
    await expect(run("forward")).rejects.toThrow(/expected <device>\/<msg>/);
    await expect(run("forward", "nodevice")).rejects.toThrow(/expected <device>\/<msg>/);
  });
});

describe("messages settings and audit", () => {
  test("shows the settings, changes them, refuses bad values, and audits the change", async () => {
    await run("messages", "settings");
    expect(lines[0]).toContain("messages wait: 7 days");
    await run("messages", "settings", "--talk", "off", "--stop-all", "on", "--expiry-days", "3");
    expect(messageSettings(dev.db)).toMatchObject({ talk: false, stopAll: true, expiryDays: 3 });
    await expect(run("messages", "settings", "--talk", "maybe")).rejects.toThrow(/on or off/);
    await expect(run("messages", "settings", "--expiry-days", "0")).rejects.toThrow(/expiryDays/);
    await expect(run("messages", "settings", "--expiry-days", "x")).rejects.toThrow(/expiryDays/);
    await expect(run("messages")).rejects.toThrow(/expected "settings"/);
    expect(listAudit(dev.db)[0]).toMatchObject({ actor: "owner", action: "settings", detail: "expiryDays,stopAll,talk" });
  });

  test("audit lists the decisions as text and json, newest first", async () => {
    await run("reject", ref(M1));
    lines.length = 0;
    await run("audit");
    expect(lines[0]).toContain("owner  reject  AAAA-AAAA-AAAA-AAAA/" + M1);
    lines.length = 0;
    await run("audit", "--json");
    expect(JSON.parse(lines[0]!)[0]).toMatchObject({ actor: "owner", action: "reject", msg: M1 });
    await expect(run("audit", "--before", "x")).rejects.toThrow(/--before/);
  });
});

describe("who may run it", () => {
  test("every verb is in the usage, and an agent session is refused before anything changes", async () => {
    for (const v of ["peers review", "peers forward", "peers redirect", "peers reject", "peers messages settings", "peers audit"]) expect(peersCommand.usage).toContain(v);
    process.env.CLAUDECODE = "1";
    for (const verb of ["review", "forward", "redirect", "reject", "messages", "audit"]) await expect(run(verb, ref(M1))).rejects.toThrow(/owner-only/);
    expect(getReview(dev.db, FRIEND, M1)?.state).toBe("waiting");
  });

  test("the policy hook asks about each verb from a session", () => {
    for (const verb of ["review", "forward AAAA/M1", "redirect AAAA/M1 --to x/y", "reject AAAA/M1 --block", "messages settings --talk off", "audit"]) {
      expect([verb, decide({ cwd: "/x", tool_name: "Bash", tool_input: { command: `claude-manager peers ${verb}` } } as HookInput, snapshotFor("ask"), nodePolicyFs, {}, new Date()).decision]).toEqual([verb, "ask"]);
    }
  });
});

describe("peers accept and allow --deny", () => {
  test("accept says what a friend now reaches; --deny keeps projects from it and leaves the rest open", async () => {
    const db = openPeersDb(); // the command's own peers.db, in the temp home
    try {
      saveContact(db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact", state: "pending" });
      expect(await peersCommand.run(["accept", "budi"])).toBe(0);
      expect(lines.at(-1)).toContain("They get automatic replies and can only talk; work needs your yes");
      expect(lines.at(-1)).toContain("--deny a,b");
      expect(await peersCommand.run(["allow", "budi", "--deny", "secret, ops"])).toBe(0);
      expect(lines.at(-1)).toBe("budi may now: directory yes, call yes, projects all, except secret, ops.");
      const c = getContact(db, FRIEND)!;
      expect(c.perms).toEqual({ deny: ["secret", "ops"] }); // only the change is stored: no allow-list
      expect(mayReach(c, "secret", "call")).toBe(false);
      expect(mayReach(c, "made-later", "call")).toBe(true);
      expect(await peersCommand.run(["allow", "budi", "--deny", ""])).toBe(0);
      expect(getContact(db, FRIEND)!.perms).toEqual({ deny: [] });
    } finally {
      db.close();
    }
  });
});

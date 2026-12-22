import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { openText } from "../src/peers/peers.chat.actions.ts";
import type { ChatMsg, LocalManager, Sender } from "../src/peers/peers.chat.types.ts";
import { getContact, saveContact } from "../src/peers/peers.contacts.ts";
import { listAudit } from "../src/peers/peers.audit.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { changeSettings, runReview } from "../src/peers/peers.review.command.ts";
import { getReview, saveMessageSettings } from "../src/peers/peers.review.ts";
import { managerRef, settingsView, talkRefusal, wakeTargets } from "../src/peers/peers.settings.ts";
import { composeMessage, listThreads, newId, openThread, routeMessage } from "../src/peers/peers.thread.ts";
import { cleanDirs, makeDevice, type Device } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// The owner's switches for manager-to-manager messages: stop all, talk with friends, per device and per manager.

useTempHome();
const dirs: string[] = [];
const FRIEND = "FFFFFFFFFFFFFFFF";
const MINE = "MMMMMMMMMMMMMMMM";
let dev: Device;
let me: string;
let kambing: Sender;
let rusa: Sender;
const owner = (): Sender => ({ handle: `${me}/human`, name: "owner", human: true });
const wakes = (): number => (dev.db.query("SELECT COUNT(*) AS n FROM work WHERE kind = 'wake'").get() as { n: number }).n;
const remoteMsg = (from: string, members: string[]): ChatMsg => ({ v: 1, k: "msg", id: newId(), thread: newId(), members: [`${from}/x`, ...members], from: { handle: `${from}/x`, name: "x" }, text: "hi" });

beforeEach(async () => {
  dev = await makeDevice("st", "http://127.0.0.1:1", dirs);
  me = (await ensureIdentity(dev.dir)).deviceId;
  kambing = { handle: `${me}/kambing`, name: "kambing" };
  rusa = { handle: `${me}/rusa`, name: "rusa" };
  saveContact(dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
  saveContact(dev.db, { deviceId: MINE, name: "laptop", signPub: "s", boxPub: "b", trust: "mine" });
});
afterEach(() => { dev.db.close(); cleanDirs(dirs); });

describe("talkRefusal: the send guard", () => {
  test("defaults let a manager write to managers here, on own devices and on friends' devices", () => {
    expect(talkRefusal(dev.db, kambing, [kambing.handle, rusa.handle, `${MINE}/a`, `${FRIEND}/b`])).toBeNull();
  });

  test("stop-all refuses every manager send, even on this device, but never a person", () => {
    saveMessageSettings(dev.db, { stopAll: true });
    expect(talkRefusal(dev.db, kambing, [rusa.handle])).toContain("stopped all manager messages");
    expect(talkRefusal(dev.db, owner(), [rusa.handle, `${FRIEND}/b`])).toBeNull();
  });

  test("talk off refuses friends' managers only: this device and own devices still pass", () => {
    saveMessageSettings(dev.db, { talk: false });
    expect(talkRefusal(dev.db, kambing, [`${FRIEND}/b`])).toContain("friends' devices off");
    expect(talkRefusal(dev.db, kambing, [rusa.handle, `${MINE}/a`, `${FRIEND}/human`])).toBeNull();
  });

  test("a device turned off is refused, even an own one; a manager turned off can neither send nor be written to", () => {
    changeSettings(dev.db, { talk: false, device: "laptop" });
    expect(talkRefusal(dev.db, kambing, [`${MINE}/a`])).toContain("talk off with laptop");
    changeSettings(dev.db, { talk: false, manager: rusa.handle });
    expect(talkRefusal(dev.db, kambing, [rusa.handle])).toContain(`off for ${rusa.handle}`);
    expect(talkRefusal(dev.db, rusa, [kambing.handle])).toContain("off for this manager");
  });
});

describe("enforcement where messages are written and routed", () => {
  test("composeMessage refuses a manager's post while stopped; the owner may still post", () => {
    const t = openThread(dev.db, kambing.handle, [rusa.handle], "t");
    saveMessageSettings(dev.db, { stopAll: true });
    expect(() => composeMessage(dev.db, t.id, kambing, "hi")).toThrow(/stopped all manager messages for now: not sent/);
    expect(composeMessage(dev.db, t.id, owner(), "hi").text).toBe("hi");
  });

  test("openText refuses before a thread exists", async () => {
    saveMessageSettings(dev.db, { stopAll: true });
    const managers: LocalManager[] = [{ id: "m1", label: "kambing", project: "web", status: "waiting" }, { id: "m2", label: "rusa", project: "web", status: "waiting" }];
    await expect(openText(dev.ctx, dev.db, managers, kambing, [rusa.handle], "hi", "t")).rejects.toThrow(/not sent/);
    expect(listThreads(dev.db)).toEqual([]);
  });

  test("a manager turned off is not woken by another manager; a person's post still wakes it", () => {
    const t = openThread(dev.db, kambing.handle, [rusa.handle], "t");
    const m = composeMessage(dev.db, t.id, kambing, "hi"); // written before the owner turned rusa off
    changeSettings(dev.db, { talk: false, manager: rusa.handle });
    expect(routeMessage(dev.db, me, me, m)).toBe(true);
    expect(wakes()).toBe(0);
    expect(routeMessage(dev.db, me, me, composeMessage(dev.db, t.id, owner(), "go on"))).toBe(true);
    expect(wakes()).toBe(2); // the owner's post wakes both members, rusa too
  });

  test("a device whose talk is off wakes nobody and gets no automatic reply; the owner still has the message", () => {
    changeSettings(dev.db, { talk: false, device: "budi" });
    const f = remoteMsg(FRIEND, [kambing.handle]);
    expect(routeMessage(dev.db, me, FRIEND, f)).toBe(true);
    expect(getReview(dev.db, FRIEND, f.id)).toMatchObject({ state: "direct", desk: "off" });
    expect(dev.db.query("SELECT COUNT(*) AS n FROM work").get()).toEqual({ n: 0 });
    changeSettings(dev.db, { talk: false, device: "laptop" });
    expect(routeMessage(dev.db, me, MINE, remoteMsg(MINE, [kambing.handle]))).toBe(true);
    expect(wakes()).toBe(0);
    changeSettings(dev.db, { talk: true, device: "laptop" });
    expect(routeMessage(dev.db, me, MINE, remoteMsg(MINE, [kambing.handle]))).toBe(true);
    expect(wakes()).toBe(1);
  });

  test("wakeTargets keeps every target for a person and none for a device turned off", () => {
    expect(wakeTargets(dev.db, { perms: { talk: false } }, true, [kambing.handle])).toEqual([kambing.handle]);
    expect(wakeTargets(dev.db, { perms: { talk: false } }, false, [kambing.handle])).toEqual([]);
    expect(wakeTargets(dev.db, null, false, [kambing.handle])).toEqual([kambing.handle]);
  });
});

describe("changing the switches", () => {
  test("device talk is stored on the contact and dropped again when turned on; the view lists it; both are audited", () => {
    const off = changeSettings(dev.db, { talk: false, device: "budi" });
    expect(getContact(dev.db, FRIEND)!.perms).toEqual({ talk: false });
    expect(off.devicesOff).toEqual([FRIEND]);
    changeSettings(dev.db, { talk: true, device: "budi" });
    expect(getContact(dev.db, FRIEND)!.perms).toBeNull();
    expect(settingsView(dev.db).devicesOff).toEqual([]);
    expect(listAudit(dev.db).map((a) => [a.action, a.device, a.detail])).toEqual([["settings", FRIEND, "talk-device-on"], ["settings", FRIEND, "talk-device-off"]]);
  });

  test("a manager is added once and removed; a dashed device id is accepted", () => {
    const dashed = `${me.match(/.{4}/g)!.join("-")}/rusa`;
    changeSettings(dev.db, { talk: false, manager: dashed });
    expect(changeSettings(dev.db, { talk: false, manager: rusa.handle }).managersOff).toEqual([rusa.handle]);
    expect(changeSettings(dev.db, { talk: true, manager: rusa.handle }).managersOff).toEqual([]);
  });

  test("the CLI turns a device and a manager off and shows them", async () => {
    const env = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"].map((k) => [k, process.env[k]] as const);
    for (const [k] of env) delete process.env[k];
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((s: unknown) => void lines.push(String(s)));
    try {
      await runReview("messages", ["settings", "--talk", "off", "--device", "budi"], { dir: dev.dir });
      await runReview("messages", ["settings", "--talk", "off", "--manager", rusa.handle], { dir: dev.dir });
      await expect(runReview("messages", ["settings", "--device", "budi"], { dir: dev.dir })).rejects.toThrow(/talk must be/);
      expect(lines.at(-1)).toContain("devices whose managers may not talk: FFFF-FFFF-FFFF-FFFF");
      expect(lines.at(-1)).toContain(`managers turned off: ${rusa.handle}`);
    } finally {
      log.mockRestore();
      for (const [k, v] of env) if (v !== undefined) process.env[k] = v;
    }
  });

  test("bad scope changes are refused and change nothing", () => {
    for (const bad of [{ talk: false, device: "budi", manager: rusa.handle }, { device: "budi" }, { talk: "no", manager: rusa.handle }, { talk: false, device: "budi", stopAll: true }, { talk: false, device: "" }, { talk: false, manager: "nohandle" }, { talk: false, manager: `${me}/human` }]) {
      expect(() => changeSettings(dev.db, bad)).toThrow();
    }
    expect(() => changeSettings(dev.db, { talk: false, device: "nobody" })).toThrow();
    expect(settingsView(dev.db)).toMatchObject({ managersOff: [], devicesOff: [] });
    expect(() => managerRef("a/b\x01")).toThrow(/manager handle/);
  });
});

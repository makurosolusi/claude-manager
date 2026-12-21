import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CENTRAL_HINT } from "../src/host/central.rules.ts";
import { saveState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { assertSameProject, openText } from "../src/peers/peers.chat.actions.ts";
import type { LocalManager, Sender } from "../src/peers/peers.chat.types.ts";
import type { Entry } from "../src/peers/peers.directory.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { listThreads } from "../src/peers/peers.thread.ts";
import { cleanDirs, makeDevice, type Device } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// T-854: while a Central exists, a manager opens peer threads only inside its own project or with Central.

useTempHome();
const dirs: string[] = [];
let dev: Device;
let me: string;

const managers: LocalManager[] = [
  { id: "m1", label: "kambing", project: "web", status: "waiting" },
  { id: "m2", label: "rusa", project: "web", status: "waiting" },
  { id: "m3", label: "sapi", project: "shop", status: "waiting" },
  { id: "c1", label: "central", project: "central", status: "waiting" },
];
const record = (id: string, projectKey: string, central?: true) => ({ id, projectKey, cwd: `/w/${projectKey}`, ...(central ? { central } : {}) }) as unknown as ManagerRecord;
const RECORDS = [record("m1", "web"), record("m2", "web"), record("m3", "shop"), record("c1", "central", true)];
const sender = (label: string): Sender => ({ handle: `${me}/${label}`, name: label });
const entry = (label: string, project: string, device = me): Entry =>
  ({ deviceId: device, deviceName: "d", local: device === me, project, label, handle: `${device}/${label}`, status: "waiting", address: `d:${label}` }) as Entry;
const check = (from: Sender, targets: Entry[], records = RECORDS) => () => assertSameProject(me, managers, from, targets, () => records);

beforeEach(async () => {
  dev = await makeDevice("cp", "http://127.0.0.1:1", dirs);
  me = (await ensureIdentity(dev.dir)).deviceId;
});
afterEach(() => { dev.db.close(); cleanDirs(dirs); });

describe("assertSameProject", () => {
  test("a manager writing to another project is refused with the Central hint", () => {
    expect(check(sender("kambing"), [entry("sapi", "shop")])).toThrow(CENTRAL_HINT);
    expect(check(sender("kambing"), [entry("rusa", "web"), entry("sapi", "shop")])).toThrow(/d:sapi is in another project/);
  });

  test("its own project and Central are allowed; Central itself and people are exempt", () => {
    expect(check(sender("kambing"), [entry("rusa", "web"), entry("central", "central")])).not.toThrow();
    expect(check(sender("central"), [entry("sapi", "shop"), entry("kambing", "web")])).not.toThrow();
    expect(check({ handle: `${me}/human`, name: "owner", human: true }, [entry("sapi", "shop")])).not.toThrow();
  });

  test("a manager on another device is judged by its project name", () => {
    expect(check(sender("kambing"), [entry("x", "web", "OTHERDEVICE00000")])).not.toThrow();
    expect(check(sender("kambing"), [entry("x", "billing", "OTHERDEVICE00000")])).toThrow(CENTRAL_HINT);
  });

  test("no Central: today's behaviour, nothing is refused", () => {
    expect(check(sender("kambing"), [entry("sapi", "shop")], RECORDS.slice(0, 3))).not.toThrow();
    expect(check(sender("ghost"), [entry("sapi", "shop")], RECORDS.slice(0, 3))).not.toThrow();
  });

  test("a sender that matches no manager here (fail-closed) may only write to Central", () => {
    expect(check(sender("ghost"), [entry("rusa", "web")])).toThrow(CENTRAL_HINT);
    expect(check(sender("ghost"), [entry("x", "web", "OTHERDEVICE00000")])).toThrow(CENTRAL_HINT);
    expect(check(sender("ghost"), [entry("central", "central")])).not.toThrow();
  });
});

test("openText refuses a cross-project open before a thread exists (records from the host state file)", async () => {
  saveState({ version: 1, managers: RECORDS, pins: {} });
  await expect(openText(dev.ctx, dev.db, managers, sender("kambing"), [`${me}/sapi`], "hi", "t")).rejects.toThrow(CENTRAL_HINT);
  expect(listThreads(dev.db)).toEqual([]);
});

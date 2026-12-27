import { describe, expect, test } from "bun:test";
import { entryLine } from "../src/peers/peers.chat.actions.ts";
import { buildDirectory, findEntries, parseDirectory, resolveEntry, type Entry } from "../src/peers/peers.directory.ts";
import { formatCallAddress } from "../src/peers/peers.handle.ts";
import type { Identity } from "../src/peers/peers.types.ts";
import type { LocalManager } from "../src/peers/peers.chat.types.ts";

const entry = (deviceId: string, deviceName: string, project: string, call: string | undefined, local: boolean): Entry => ({
  deviceId, deviceName, local, project, label: project, handle: `${deviceId}/${project}-${call ?? "x"}`, status: "idle", address: `${deviceName}:${project}`,
  ...(call ? { call, callAddress: formatCallAddress(call, project, deviceName) } : {}),
});
const ME = "AAAA";
const me: Identity = { deviceId: ME, name: "air-malik", user: "u", hiddenProjects: [] } as unknown as Identity;
const here = entry(ME, "air-malik", "nguirim", "kambing", true);
const sibling = entry(ME, "air-malik", "other", "kambing", true); // not allowed by the host (unique per device) but a stale directory could do it
const remote = entry("BBBB", "office", "nguirim", "kambing", false);
const cat = entry(ME, "air-malik", "nguirim", "kucing", true);

describe("resolveEntry by call address", () => {
  test("a unique call name, with or without project and device, finds its manager", () => {
    const all = [here, cat, entry("BBBB", "office", "shop", "sapi", false)];
    expect(resolveEntry(all, "kambing")).toBe(here);
    expect(resolveEntry(all, "kucing@nguirim")).toBe(cat);
    expect(resolveEntry(all, "sapi@shop.office").project).toBe("shop");
  });

  test("the handle and the old device:project address still work", () => {
    expect(resolveEntry([here, cat], here.handle)).toBe(here);
    const shop = entry(ME, "air-malik", "shop", "sapi", true);
    expect(resolveEntry([here, shop], "air-malik:shop")).toBe(shop);
    expect(resolveEntry([here, shop], "AIR-MALIK:SHOP")).toBe(shop);
  });

  test("the same project wins; the same device alone does not", () => {
    expect(resolveEntry([remote, sibling, here, cat], "kambing", cat.handle)).toBe(here);
    expect(() => resolveEntry([remote, sibling, cat], "kambing", cat.handle)).toThrow(/matches 2 managers/);
    expect(() => resolveEntry([remote, sibling, here], "kambing")).toThrow(/matches 3 managers/);
  });

  test("still ambiguous: the error lists the full addresses", () => {
    expect(() => resolveEntry([remote, here], "kambing")).toThrow(/kambing@nguirim\.office, kambing@nguirim\.air-malik|kambing@nguirim\.air-malik, kambing@nguirim\.office/);
    expect(() => resolveEntry([remote, here], "kambing")).toThrow(/use the full address/);
    expect(resolveEntry([remote, here], "kambing@nguirim.office")).toBe(remote);
  });

  test("an unknown call name is not found", () => {
    expect(() => resolveEntry([here], "gajah")).toThrow(/no manager "gajah"/);
  });
});

describe("parseDirectory call names", () => {
  const dir = (m: Record<string, unknown>) => ({ device: { id: "BBBB", name: "office", user: "u" }, projects: [{ project: "shop", managers: [{ handle: "BBBB/shop", label: "shop", status: "idle", ...m }] }] });

  test("a valid call and animal are kept", () => {
    expect(parseDirectory(dir({ call: "sapi", animal: "sapi" }), "BBBB")?.projects[0]?.managers[0]).toMatchObject({ call: "sapi", animal: "sapi" });
  });

  test("a bad call is dropped, the manager stays", () => {
    for (const bad of ["Kambing", "has space", "a", "x".repeat(40), "kambing@evil.office", 5, "[owner]"]) {
      const m = parseDirectory(dir({ call: bad, animal: bad }), "BBBB")?.projects[0]?.managers[0];
      expect(m?.handle).toBe("BBBB/shop");
      expect(m).not.toHaveProperty("call");
      expect(m).not.toHaveProperty("animal");
    }
  });
});

test("find matches a former call name (alias) as well as the current one", () => {
  const renamed = { ...cat, aliases: ["kucing-lama"] };
  expect(findEntries([here, renamed], "lama")).toEqual([renamed]);
  expect(findEntries([here, renamed], "kucing")).toEqual([renamed]);
  expect(findEntries([here, cat], "lama")).toEqual([]);
});

test("a listed manager shows its call address as short as the viewer's device allows", () => {
  expect(entryLine(here, "air-malik")).toStartWith("kambing@nguirim  ");
  expect(entryLine(remote, "air-malik")).toStartWith("kambing@nguirim.office  ");
  expect(entryLine(entry(ME, "air-malik", "p", undefined, true), "air-malik")).toStartWith("air-malik:p  ");
});

test("Central is never in a remote directory, only in the local one (T-954)", () => {
  const managers: LocalManager[] = [
    { id: "c", label: "shop", project: "shop", call: "singa", status: "waiting", central: true },
    { id: "m", label: "web", project: "web", call: "kambing", status: "waiting" },
  ];
  const local = buildDirectory(me, managers, false);
  expect(local.projects.flatMap((p) => p.managers).map((m) => m.handle)).toEqual([`${ME}/shop`, `${ME}/web`]);
  const remote = buildDirectory(me, managers, true);
  expect(remote.projects.flatMap((p) => p.managers).map((m) => m.handle)).toEqual([`${ME}/web`]);
});

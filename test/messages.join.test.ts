import { describe, expect, test } from "bun:test";
import { countOf, type MessagesApp, type OtherMac, type SharedApp } from "../src/messages/messages.apps.ts";
import { joinApps, otherMacs } from "../src/messages/messages.join.ts";

const WA = "net.whatsapp.WhatsApp";
const TG = "ru.keepcoder.Telegram";
const MAIL = "com.apple.mail";
const NOW = 10_000_000;
const OLD = NOW - 4 * 60_000;
const own = (id: string, badge: string | null, name = id): MessagesApp => ({ id, name, badge, count: countOf(badge) });
const shared = (id: string, badge: string | null, name = id): SharedApp => ({ id, name, badge });
const mac = (apps: SharedApp[], at = NOW, name = "air-malik"): OtherMac => ({ name, at, apps });

describe("joinApps", () => {
  test("cases 1, 2: one row of ours with the higher fresh number", () => {
    expect(joinApps([own(WA, "3")], [mac([shared(WA, "5")])], NOW)).toEqual([own(WA, "5")]);
    expect(joinApps([own(WA, "3")], [mac([shared(WA, "5")], OLD)], NOW)).toEqual([own(WA, "3")]);
  });

  test("150 s is still fresh", () => {
    expect(joinApps([], [mac([shared(WA, "1")], NOW - 150_000)], NOW)[0]!.from!.since).toBeNull();
    expect(joinApps([], [mac([shared(WA, "1")], NOW - 150_001)], NOW)[0]!.from!.since).toBe(NOW - 150_001);
  });

  test("case 3: an app only there says where and since when", () => {
    const row = { id: TG, name: "Telegram", badge: "2", count: 2 };
    expect(joinApps([], [mac([shared(TG, "2", "sent name")])], NOW)).toEqual([{ ...row, from: { name: "air-malik", since: null } }]);
    expect(joinApps([], [mac([shared(TG, "2")], OLD)], NOW)).toEqual([{ ...row, from: { name: "air-malik", since: OLD } }]);
  });

  test("case 4: a dot ranks between none and one; an equal rank keeps ours", () => {
    expect(joinApps([own(WA, "•")], [mac([shared(WA, "1")])], NOW)).toEqual([own(WA, "1")]);
    expect(joinApps([own(WA, "")], [mac([shared(WA, "•")])], NOW)).toEqual([own(WA, "•")]);
    expect(joinApps([own(WA, "new")], [mac([shared(WA, "•")])], NOW)).toEqual([own(WA, "new")]);
    expect(joinApps([own(WA, null)], [mac([shared(WA, "")])], NOW)).toEqual([own(WA, null)]);
  });

  test("two other Macs: fresh, then the higher number, then the newer", () => {
    const pick = (a: OtherMac, b: OtherMac) => [joinApps([], [a, b], NOW), joinApps([], [b, a], NOW)].map((rows) => [rows.length, rows[0]!.from!.name]);
    const of = (name: string, badge: string, at = NOW) => mac([shared(WA, badge)], at, name);
    for (const rows of [pick(of("a", "1"), of("b", "9", OLD)), pick(of("a", "9"), of("b", "1")), pick(of("a", "1"), of("b", "1", NOW - 1))]) {
      expect(rows).toEqual([[1, "a"], [1, "a"]]);
    }
  });

  test("ours first as they are, then the list's order, unknown ones by name", () => {
    const rows = joinApps([own(MAIL, "1")], [mac([shared("z", "1", "Zed"), shared(TG, "1"), shared("y", "1", "Abc"), shared(WA, "1")])], NOW);
    expect(rows.map((a) => a.id)).toEqual([MAIL, WA, TG, "y", "z"]);
  });

  test("an icon of any other Mac marks its row, and never the row of ours; no icon text goes on", () => {
    const icon = "iVBORw0KGgo";
    const macs = [mac([shared(TG, "9"), { ...shared(WA, "1"), icon }]), mac([{ ...shared(TG, "1"), icon }], OLD, "mini")];
    expect(joinApps([own(WA, "3")], macs, NOW)).toStrictEqual([own(WA, "3"), { id: TG, name: "Telegram", badge: "9", count: 9, from: { name: "air-malik", since: null, icon: true } }]);
  });

  test("an icon that is no text is dropped, its app stays", () => {
    const apps = [{ ...shared(WA, "1"), icon: 7 }, { ...shared(TG, "1"), icon: "iVBORw0KGgo" }];
    expect(otherMacs({ devices: [{ name: "a", at: 1, apps }] })).toStrictEqual([mac([shared(WA, "1"), { ...shared(TG, "1"), icon: "iVBORw0KGgo" }], 1, "a")]);
  });

  test("case 7: another shape leaves only the good rows", () => {
    for (const raw of [null, undefined, "x", {}, { devices: "x" }, { devices: [null, { name: "a" }, { name: 1, at: 1, apps: [] }, { name: "a", at: "1", apps: [] }] }]) {
      expect(otherMacs(raw)).toEqual([]);
    }
    const apps = [shared(WA, "1"), { id: TG, name: "Telegram" }, { id: "", name: "x", badge: "1" }, null, shared(MAIL, null)];
    expect(otherMacs({ devices: [{ name: "a", at: 1, apps }] })).toEqual([mac([shared(WA, "1"), shared(MAIL, null)], 1, "a")]);
  });
});

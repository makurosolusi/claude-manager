import { describe, expect, test } from "bun:test";
import { compressorRatio, parseFront, parseLsappinfoList, parseTopMem } from "../src/machine/apps.parse.ts";
import { LSAPPINFO, TOP, VM } from "./machine.apps.fixtures.ts";

describe("apps parsers", () => {
  test("lsappinfo list: reads apps, keeps spaces in paths, skips broken blocks", () => {
    const apps = parseLsappinfoList(LSAPPINFO);
    expect(apps.map((a) => [a.name, a.pid, a.type, a.asn])).toEqual([
      ["loginwindow", 169, "UIElement", "0x0-0x2002"],
      ["universalaccessd", 394, "BackgroundOnly", "0x0-0x8008"],
      ["Google Chrome", 500, "Foreground", "0x0-0x1b01b"],
    ]);
    expect(apps[1]!.bundleId).toBeNull();
    expect(apps[2]!.execPath).toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  });

  test("unreadable text gives nothing", () => {
    expect(parseLsappinfoList("garbage")).toEqual([]);
    expect(parseFront("nothing here")).toBeNull();
    expect(parseTopMem("PID MEM\n1 2M")).toEqual(new Map());
  });

  test("lsappinfo front: the ASN", () => expect(parseFront("ASN:0x0-0x2002:\n")).toBe("0x0-0x2002"));

  test("top: K/M/G units, trailing +/-, skips bad rows", () => {
    const m = parseTopMem(TOP);
    expect(m.get(500)).toEqual({ footprintBytes: 1536 * 1024 ** 2, compressedBytes: 512 * 1024 ** 2 });
    expect(m.get(501)).toEqual({ footprintBytes: 512 * 1024 ** 2, compressedBytes: 0 });
    expect(m.get(502)?.footprintBytes).toBe(4113 * 1024);
    expect([...m.keys()]).toEqual([500, 501, 502]);
  });

  test("compressor ratio: stored over occupied, 1 when unreadable", () => {
    expect(compressorRatio(VM)).toBe(3);
    expect(compressorRatio("no data")).toBe(1);
  });
});

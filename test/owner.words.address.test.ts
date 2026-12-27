import { describe, expect, test } from "bun:test";
import { noteOwnerWords, ownerNamed } from "../src/host/owner.words.ts";
import type { Entry } from "../src/peers/peers.directory.ts";
import { formatCallAddress } from "../src/peers/peers.handle.ts";
import { useTempHome } from "./test.home.ts";

// T-1013: a full call address in the owner's words ("Mention in chat" puts one there) names that manager and no other.

useTempHome();
const T = Date.parse("2026-12-23T10:00:00Z"); // test-only

/** A manager as this computer's directory builds it, address included. */
const entry = (call: string, project: string, deviceName: string): Entry =>
  ({ deviceId: deviceName, deviceName, local: false, project, label: project, handle: `${deviceName}/${call}`, status: "waiting", address: `${deviceName}:${project}`, call, callAddress: formatCallAddress(call, project, deviceName) }) as Entry;
const office = entry("peacock", "tracea", "office-nabila");
const home = entry("peacock", "tracea", "home-budi");
const rusa = entry("rusa", "shop", "office-nabila");
const all = [office, home, rusa];

let said = 0;
/** Who of `all` the owner's words name, each time to a manager that heard nothing else. */
const named = (text: string): Entry[] => {
  const id = `m${++said}`;
  noteOwnerWords(id, text, T);
  return all.filter((e) => ownerNamed(id, e, known, T));
};
const known = { all, people: new Set<string>(), owner: new Set<string>() };

describe("ownerNamed with a full address", () => {
  test("the inserted mention names the right peacock, not the one on another device with the same project name", () => {
    expect(named(`@${office.callAddress} apa kabar`)).toEqual([office]);
    expect(named(`tanya @${home.callAddress}, ya`)).toEqual([home]);
  });

  test("case and sentence punctuation do not matter; a longer device or project is another address", () => {
    expect(named("kirim ke @Peacock@Tracea.Office-Nabila.")).toEqual([office]);
    expect(named("@peacock@tracea.office-nabila2 halo")).toEqual([]);
    expect(named("@peacock@tracea-web.office-nabila halo")).toEqual([]);
    expect(named("@peacock@tracea.office-nabila.lan halo")).toEqual([]);
  });

  test("an address no manager has names nobody, not its parts", () => {
    expect(named("@peacock@tracea.unknown-device halo")).toEqual([]);
    expect(named("@rusa@tracea.office-nabila halo")).toEqual([]);
  });

  test("plain names beside an address still count; the address's own parts name nobody else", () => {
    expect(named("@peacock@tracea.office-nabila and also Rusa")).toEqual([office, rusa]);
  });

  test("words without an address: a name two managers have names neither, a project names every manager in it", () => {
    expect(named("kirim ke peacock")).toEqual([]);
    expect(named("cek tracea")).toEqual([office, home]);
    expect(named("peacock@tracea halo")).toEqual([office, home]);
  });

  test("what a device says about itself is not an address to match", () => {
    const liar = { ...home, name: "x@y", task: office.callAddress } as Entry;
    const id = "liar";
    noteOwnerWords(id, `@${office.callAddress} halo`, T);
    expect(ownerNamed(id, liar, known, T)).toBe(false);
  });
});

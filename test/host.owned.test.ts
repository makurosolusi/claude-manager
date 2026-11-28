import { describe, expect, test } from "bun:test";
import { statSync, writeFileSync } from "node:fs";
import { isHostOwnedElsewhere, isHostOwnedElsewhereSafe, ownedPath, readOwned, writeOwned } from "../src/host/host.owned.ts";
import { useTempHome } from "./test.home.ts";

const A = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const B = "bbbbbbbb-0000-4000-8000-000000000002"; // test-only

describe("owned.json", () => {
  useTempHome();

  test("missing file reads as empty; a write round-trips with mode 0600", () => {
    expect(readOwned()).toEqual({});
    writeOwned({ [A]: 4242 });
    expect(readOwned()).toEqual({ [A]: 4242 });
    expect(statSync(ownedPath()).mode & 0o777).toBe(0o600);
  });

  test("a rewrite is seen even right after a cached read", () => {
    writeOwned({ [A]: 1 });
    expect(readOwned()).toEqual({ [A]: 1 });
    writeOwned({ [B]: 2 });
    expect(readOwned()).toEqual({ [B]: 2 });
  });

  test("broken JSON throws with the path", () => {
    writeOwned({});
    writeFileSync(ownedPath(), "{nope");
    expect(() => readOwned()).toThrow(ownedPath());
  });

  test("isHostOwnedElsewhere", () => {
    writeOwned({ [A]: 4242 });
    expect(isHostOwnedElsewhere(B, {})).toBe(false); // not host-owned
    expect(isHostOwnedElsewhere(A, {})).toBe(true); // a terminal resume of a host session
    expect(isHostOwnedElsewhere(A, { CLAUDE_MANAGER_HOST_SESSION: A })).toBe(false); // the host child itself
    expect(isHostOwnedElsewhere(A, { CLAUDE_MANAGER_HOST_SESSION: B })).toBe(true); // another host child
    expect(isHostOwnedElsewhere("", {})).toBe(false);
  });

  test("isHostOwnedElsewhereSafe never throws; corrupt JSON comes back as an error", () => {
    writeOwned({ [A]: 4242 });
    expect(isHostOwnedElsewhereSafe(A, {})).toEqual({ owned: true });
    expect(isHostOwnedElsewhereSafe(B, {})).toEqual({ owned: false });
    writeFileSync(ownedPath(), "{nope");
    const r = isHostOwnedElsewhereSafe(A, {});
    expect(r.owned).toBe(false);
    expect(r.error).toContain(ownedPath());
    writeFileSync(ownedPath(), "[1]");
    expect(isHostOwnedElsewhereSafe(A, {}).error).toContain("expected an object");
  });
});

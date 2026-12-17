import { describe, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { hostDir } from "../src/host/host.paths.ts";
import { armPending, BIND_CONFIRM_MS, BIND_COOLDOWN_MS, BIND_MAX_WAIT_MS, confirmPending, cooldownLeft, livePending, pendingView, readPending, startWindow, writePending } from "../src/server/dashboard.bind.pending.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const OLD = { host: "127.0.0.1", port: 5757 }; // test-only
const NEW = { host: "0.0.0.0", port: 5858 }; // test-only
const T0 = 1_000_000;

describe("pending bind marker", () => {
  test("arm writes a 0600 file with a nonce and a 30 s deadline", () => {
    const p = armPending(OLD, NEW, T0);
    expect(p.deadline).toBe(T0 + BIND_CONFIRM_MS);
    expect(p.armedAt).toBe(T0);
    expect(p.nonce).toMatch(/^[0-9a-f-]{36}$/);
    expect(statSync(join(hostDir(), "dashboard-bind.json")).mode & 0o777).toBe(0o600);
    expect(readPending()).toEqual(p);
  });

  test("confirm needs the matching nonce, before the deadline", () => {
    const p = armPending(OLD, NEW, T0);
    expect(confirmPending("wrong", T0 + 1)).toBe(false);
    expect(confirmPending(undefined, T0 + 1)).toBe(false);
    expect(livePending(T0 + 1)).not.toBeNull();
    expect(confirmPending(p.nonce, T0 + BIND_CONFIRM_MS + 1)).toBe(false); // too late
    expect(confirmPending(p.nonce, T0 + 1)).toBe(true);
    expect(readPending()).toBeNull();
    expect(confirmPending(p.nonce, T0 + 2)).toBe(false); // used once
  });

  test("a confirm with nothing pending is refused", () => {
    expect(confirmPending("anything")).toBe(false);
  });

  test("the 30 s window starts when the new dashboard serves, not when Apply now was pressed", () => {
    const p = armPending(OLD, NEW, T0);
    const late = T0 + 25_000; // restart delay + first sync
    expect(livePending(late + 10_000)).toBeNull(); // the arm-time deadline would have passed
    const moved = startWindow(late)!;
    expect(moved.deadline).toBe(late + BIND_CONFIRM_MS);
    expect(moved.nonce).toBe(p.nonce);
    expect(confirmPending(p.nonce, late + 29_000)).toBe(true);
  });

  test("the window never reaches past the hard bound measured from Apply now", () => {
    armPending(OLD, NEW, T0);
    expect(startWindow(T0 + BIND_MAX_WAIT_MS - 5000)!.deadline).toBe(T0 + BIND_MAX_WAIT_MS);
    expect(startWindow(T0 + BIND_MAX_WAIT_MS + 5000)!.deadline).toBeLessThan(T0 + BIND_MAX_WAIT_MS + 5000); // already past: reverts at once
  });

  test("the session view hands the nonce only to a dashboard that started after arming", () => {
    const p = armPending(OLD, NEW, T0);
    expect(pendingView(T0 + 1, T0 - 1).pendingBind).toBeNull(); // the old process, still running
    expect(pendingView(T0 + 1, T0 + 5).pendingBind).toEqual({ nonce: p.nonce, next: NEW, deadline: p.deadline });
    expect(pendingView(p.deadline + 1, T0 + 5).pendingBind).toBeNull();
  });

  test("a revert note blocks a new change for 300 s and the page sees it for 10 minutes", () => {
    const p = armPending(OLD, NEW, T0);
    expect(cooldownLeft(T0)).toBe(0); // a change in flight is not a cooldown
    writePending({ ...p, result: "reverted", reason: "not confirmed", at: T0 + 40_000 });
    expect(cooldownLeft(T0 + 41_000)).toBe(BIND_COOLDOWN_MS - 1000);
    expect(cooldownLeft(T0 + 40_000 + BIND_COOLDOWN_MS)).toBe(0);
    expect(pendingView(T0 + 41_000, T0 + 5).bindReverted).toEqual({ previous: OLD, attempted: NEW, reason: "not confirmed" });
    expect(pendingView(T0 + 11 * 60_000, T0 + 5).bindReverted).toBeNull();
    expect(confirmPending(p.nonce, T0 + 41_000)).toBe(false); // a reverted change can't be confirmed
  });

  test("an unreadable marker is dropped, not fatal", async () => {
    armPending(OLD, NEW); // makes the dir; then corrupt the file
    await Bun.write(join(hostDir(), "dashboard-bind.json"), "{nope");
    expect(readPending()).toBeNull();
    expect(readPending()).toBeNull(); // and it is gone
  });
});

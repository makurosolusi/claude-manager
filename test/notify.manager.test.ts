import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { managerNotifier } from "../src/host/notify.ts";
import { useTempHome } from "./test.home.ts";

// The host's per-manager notifier (moved out of host.wiring.ts): quiet while the owner watches, titled by the folder,
// a failed delivery logged.

const home = useTempHome();
const settle = (logs: string[], n: number) => (async () => {
  for (const end = Date.now() + 5000; logs.length < n && Date.now() < end; ) await Bun.sleep(10);
})();

describe("managerNotifier", () => {
  test("runs the command with the project folder as the title; nothing while the owner watches", async () => {
    const out = join(home.home, "title.txt");
    const logs: string[] = [];
    const notify = managerNotifier({ command: ["sh", "-c", `printf %s "$CM_EVENT $CM_TITLE" > "${out}"`], watching: (id) => id === "seen", cwdOf: () => "/work/acme", log: (l) => void logs.push(l) });
    notify("suspended", "seen");
    notify("suspended", "m1");
    for (const end = Date.now() + 5000; Date.now() < end; await Bun.sleep(10)) if (readFileSync(out, { flag: "a+" }).length) break;
    expect(readFileSync(out, "utf8")).toBe("suspended acme");
    expect(logs).toEqual([]);
  });

  test("a failed command is one log line naming the kind and the manager", async () => {
    const logs: string[] = [];
    const notify = managerNotifier({ command: ["false"], watching: () => false, cwdOf: () => undefined, log: (l) => void logs.push(l) });
    notify("crash", "gone");
    await settle(logs, 1);
    expect(logs).toEqual(["notify crash for gone: notify command exited with code 1"]);
  });
});

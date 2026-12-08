import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { liveBinPath } from "../src/install/live.binary.ts";
import type { ServiceDeps } from "../src/service/service.manager.ts";
import type { RunResult, Step } from "../src/service/service.platform.ts";

// test-only: a fake supervisor. Records every argv; `status` is what `launchctl print` / `systemctl show` answers.

export const LAUNCHCTL_RUNNING = "gui/501/dev.claude-manager.dashboard = {\n\tactive count = 1\n\tstate = running\n\tpid = 4242\n\tlast exit code = (never exited)\n}\n";
export const LAUNCHCTL_STOPPED = "gui/501/dev.claude-manager.dashboard = {\n\tstate = not running\n\tlast exit code = 1\n}\n";
export const SYSTEMCTL_RUNNING = "ActiveState=active\nMainPID=777\n";
export const SYSTEMCTL_STOPPED = "ActiveState=inactive\nMainPID=0\n";

export function fakeDeps(over: Partial<ServiceDeps> & { status?: RunResult } = {}) {
  const calls: string[] = [];
  const detached: Step[][] = [];
  const exits: number[] = [];
  const fake = {
    status: over.status ?? { code: 113, stdout: "", stderr: "Could not find service" },
    calls,
    detached,
    exits,
  };
  const deps: ServiceDeps = {
    platform: "darwin",
    uid: 501,
    user: "tester",
    run: async (argv) => {
      calls.push(argv.join(" "));
      if (argv.includes("print") || argv.includes("show")) return fake.status;
      return { code: 0, stdout: "", stderr: "" };
    },
    detach: (steps) => void detached.push(steps),
    exitSoon: (code) => void exits.push(code),
    portBusy: async () => false,
    lingerEnabled: () => false,
    supervised: false,
    ...over,
  };
  return { deps, fake };
}

/** The live binary must exist before `service install`. */
export function seedLiveBinary() {
  mkdirSync(dirname(liveBinPath()), { recursive: true });
  writeFileSync(liveBinPath(), "#!/bin/sh\n");
}

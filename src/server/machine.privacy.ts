import type { MachineResponse } from "./machine.api.ts";

/** GET /api/machine/processes in privacy mode: no scan runs and no process, port, pid or path is in the body. */
export function privateMachine(now = Date.now()): MachineResponse {
  return {
    supported: true, orphans: [], claude: { count: 0, rssMb: 0 }, procs: [],
    totals: { orphans: 0, orphanRssMb: 0, claudeRssMb: 0, managerRssMb: 0, leftoverRssMb: 0 },
    scannedAt: new Date(now).toISOString(), privacy: true,
  };
}

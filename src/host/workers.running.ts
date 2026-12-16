import { runningFilePath } from "../policy/worker.governor.ts";
import { writeWorkersJson } from "./workers.unsafe.ts";

// The launch times of one manager's running workers, as `host/workers/<managerId>.running.json` for the Agent-launch
// governor hook (policy/worker.governor.ts). A file of its own: the workers file is a contract of the unsafe/drain hooks.

/** Writes the file (or removes it when none run) only when the list changed. */
export class RunningFileSync {
  private written = "";

  constructor(private readonly managerId: string, private readonly write: (path: string, data: unknown) => void = writeWorkersJson) {}

  sync(running: number[]): void {
    const key = JSON.stringify(running);
    if (key === this.written || (!running.length && !this.written)) return;
    this.write(runningFilePath(this.managerId), running.length ? { running } : null);
    this.written = running.length ? key : "";
  }

  remove(): void {
    this.write(runningFilePath(this.managerId), null);
    this.written = "";
  }
}

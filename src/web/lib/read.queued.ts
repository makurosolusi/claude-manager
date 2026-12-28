// One read in flight and at most one waiting: a burst of events never piles reads up on the host.
import { useEffect } from "react";
import { onWork } from "./needs.store.ts";

/** Starts `read`, or, while one runs, has it run once more when that one ends, so the last change is never missed. */
export function readQueued(read: () => Promise<void>): () => void {
  let running = false;
  let again = false;
  async function run(): Promise<void> {
    running = true;
    do {
      again = false;
      try {
        await read();
      } catch (err) {
        console.error("queued read failed", err);
      }
    } while (again);
    running = false;
  }
  return () => {
    if (running) again = true;
    else void run();
  };
}

/** The host says "work changed" when he sends a message, from any channel, and when one is filed or merged: read again then. */
export function useReadOnWork(on: boolean, reload: () => Promise<void>): void {
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const again = readQueued(async () => { if (alive) await reload(); });
    const off = onWork(() => again());
    return () => { alive = false; off(); };
  }, [on, reload]);
}

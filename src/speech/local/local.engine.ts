// The life of the engine process: opens the server, says where it is, and ends when nobody has used it for a while.
import { sweepSound } from "./local.decode.ts";
import { startSpeechServer } from "./local.server.ts";
import { readRecord, removeRecord, writeRecord } from "./local.state.ts";
import type { Recognizer, Speaker, VoicePrinter } from "./local.types.ts";

export const IDLE_MS = 3 * 60_000;
const CHECK_MS = 1_000;
const SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

export interface EngineOptions {
  /** The version of the program that starts it. */
  version: string;
  recognizer: Recognizer;
  speaker?: Speaker;
  printer?: VoicePrinter;
  idleMs?: number;
  checkMs?: number;
  now?: () => number;
}

/** Runs until nobody needs it any more, or until it is told to end; open requests are finished first. */
export async function runEngine(o: EngineOptions): Promise<void> {
  const now = o.now ?? Date.now;
  const idleMs = o.idleMs ?? IDLE_MS;
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const server = startSpeechServer({ recognizer: o.recognizer, speaker: o.speaker, printer: o.printer, token, version: o.version, now });
  const over = Promise.withResolvers<void>();
  const end = () => over.resolve();
  let timer: Timer | undefined;
  for (const s of SIGNALS) process.on(s, end);
  try {
    void sweepSound(); // beside the start, which never waits for it; it logs its own failures
    writeRecord({ pid: process.pid, port: server.port, token, version: o.version, at: new Date(now()).toISOString() });
    let quietSince = now();
    timer = setInterval(() => {
      if (server.busy()) quietSince = now();
      const idle = now() - Math.max(quietSince, server.lastUsed()) >= idleMs;
      // Without its file nobody can find it: another engine took over.
      if (idle || (!server.busy() && readRecord()?.token !== token)) end();
    }, o.checkMs ?? CHECK_MS);
    await over.promise;
  } finally {
    clearInterval(timer);
    removeRecord(token); // first, so that no new caller comes
    await server.stop();
    o.recognizer.close();
    o.speaker?.close();
    o.printer?.close();
    for (const s of SIGNALS) process.off(s, end);
  }
}

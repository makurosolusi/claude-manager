import { CliError } from "../cli.error.ts";

/**
 * `claude-manager speech-engine <version>`: listens (and later speaks) on this computer for the app itself, started by
 * src/speech/local/local.run.ts and never by hand. Its recogniser runs in a thread, which is this same command again.
 */
export async function runSpeechEngine(args: string[]): Promise<number> {
  const { serveThread, threadRecognizer } = await import("../speech/local/local.asr.thread.ts");
  if (!Bun.isMainThread) {
    serveThread((await import("../speech/local/local.asr.ts")).createRecognizer());
    return 0; // the thread lives on by its messages
  }
  const version = args[0];
  if (!version) throw new CliError("speech-engine is started by claude-manager itself and needs its version");
  await (await import("../speech/local/local.engine.ts")).runEngine({ version, recognizer: threadRecognizer() });
  process.exit(0); // nothing that is still open may keep it alive
}

import { CliError } from "../cli.error.ts";

/**
 * The internal `speech-engine <version>` command: listens and speaks on this computer for the app itself, started by
 * src/speech/local/local.run.ts and never by hand. Its recogniser runs in a thread, which is this same command again.
 * The voice is loaded at the first sentence, so an engine that only listens never holds it; the same for voice prints.
 */
export async function runSpeechEngine(args: string[]): Promise<number> {
  const { serveThread, threadRecognizer } = await import("../speech/local/local.asr.thread.ts");
  if (!Bun.isMainThread) {
    serveThread((await import("../speech/local/local.asr.ts")).createRecognizer());
    return 0; // the thread lives on by its messages
  }
  const version = args[0];
  if (!version) throw new CliError("speech-engine is started by claude-manager itself and needs its version");
  const { createSpeaker } = await import("../speech/local/local.tts.ts");
  const { createVoicePrinter } = await import("../speech/local/local.voice.ts");
  const { createFilesWaiter } = await import("../speech/local/local.wait.ts");
  const waitFor = createFilesWaiter("speaking"); // one, so callers share a download
  const speaker = createSpeaker({ files: (signal) => waitFor("speak", signal) });
  const waitForPrints = createFilesWaiter("telling voices apart");
  const printer = createVoicePrinter({ files: (signal) => waitForPrints("voice", signal) });
  await (await import("../speech/local/local.engine.ts")).runEngine({ version, recognizer: threadRecognizer(), speaker, printer });
  process.exit(0); // nothing that is still open may keep it alive
}

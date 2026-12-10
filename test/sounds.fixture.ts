import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SoundHookDeps } from "../src/sounds/sounds.hook.ts";

/** A fake system sound folder in the temp home, and a recording player: no test ever plays audio. */
export function soundsFixture(home: { home: string; app: string; claude: string }) {
  const systemDir = join(home.home, "system-sounds");
  mkdirSync(systemDir, { recursive: true });
  for (const n of ["Glass.aiff", "Basso.aiff"]) writeFileSync(join(systemDir, n), "fake-audio");
  const played: { file: string; volume: number }[] = [];
  const play = (file: string, volume: number) => void played.push({ file, volume });
  const config = (over: Record<string, unknown>) => {
    mkdirSync(home.app, { recursive: true });
    writeFileSync(join(home.app, "config.json"), JSON.stringify(over));
  };
  const hookDeps = (input: object, over: Partial<SoundHookDeps> = {}): SoundHookDeps => ({
    systemDir, play, stdin: async () => JSON.stringify(input), warn: () => undefined, ...over,
  });
  return { systemDir, played, play, config, hookDeps };
}

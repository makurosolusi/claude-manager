import { playerArgv } from "../sounds/sounds.play.ts";

/** The local audio player: one file at a time. A non-zero exit (crash, kill, bad file) throws; `stop` ends a running one. */
export function createPlayer(killMs: number): { play: (file: string, volume: number) => Promise<void>; stop: () => void } {
  let child: ReturnType<typeof Bun.spawn> | null = null;
  return {
    async play(file, volume) {
      const argv = playerArgv(file, volume);
      if (!argv) throw new Error("no audio player on this machine");
      const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: killMs, killSignal: "SIGKILL" });
      child = proc;
      const code = await proc.exited;
      if (child === proc) child = null;
      if (code !== 0) throw new Error(`audio player exited with ${code}`);
    },
    stop() {
      child?.kill("SIGKILL");
      child = null;
    },
  };
}

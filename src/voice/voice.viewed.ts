import type { ProbeRun } from "./voice.presence.ts";

// Whether this Mac's screen is watched from another computer (Apple Screen Sharing carries no sound, so a page here is not heard
// there). Read from the established connections to the Screen Sharing port; only reads, and only when asked.

/** An answer this old is asked for again. */
const PROBE_EVERY_MS = 15_000;
const PROBE_TIMEOUT_MS = 2000;
/** netstat writes the port as the last part of an address. */
const SCREEN_SHARING_PORT = ".5900";

const defaultRun: ProbeRun = async (argv) => {
  const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL" });
  const stdout = await new Response(child.stdout).text();
  return { code: await child.exited, stdout };
};

/** True when `netstat -anp tcp` lists a connection to this Mac's Screen Sharing; one from here to another Mac has the port in the foreign address. */
export const parseViewed = (out: string): boolean => out.split("\n").some((line) => {
  const columns = line.trim().split(/\s+/);
  return !!columns[3]?.endsWith(SCREEN_SHARING_PORT) && columns.at(-1) === "ESTABLISHED";
});

/** The other way round: the addresses whose screen this Mac watches now, out of `netstat -anlWp tcp`. */
export const parseScreens = (out: string): string[] => [...new Set(out.split("\n").flatMap((line) => {
  const columns = line.trim().split(/\s+/);
  return columns[4]?.endsWith(SCREEN_SHARING_PORT) && columns.at(-1) === "ESTABLISHED" ? [columns[4].slice(0, -SCREEN_SHARING_PORT.length)] : [];
}))];

/** Reads them once; none when this is no Mac or netstat says nothing. */
export async function readScreens(run: ProbeRun = defaultRun, platform: NodeJS.Platform = process.platform): Promise<string[]> {
  if (platform !== "darwin") return [];
  try {
    const r = await run(["netstat", "-anlWp", "tcp"]); // -l -W: a long address is not cut
    return r.code === 0 ? parseScreens(r.stdout) : [];
  } catch {
    return []; // netstat cannot run: not known, so not watching
  }
}

export interface ViewedOptions {
  platform?: NodeJS.Platform;
  run?: ProbeRun;
  now?: () => number;
}

export function createViewed(o: ViewedOptions = {}) {
  const mac = (o.platform ?? process.platform) === "darwin";
  const run = o.run ?? defaultRun;
  const now = o.now ?? (() => performance.now());
  let value = false;
  let at = -Infinity;
  let running = false;
  let failed = false; // the last probe said nothing

  async function probe(): Promise<boolean> {
    try {
      const r = await run(["netstat", "-anp", "tcp"]);
      if (r.code === 0) {
        failed = false;
        return parseViewed(r.stdout);
      }
    } catch {
      // netstat cannot run: handled below, as a probe that was killed for taking too long
    }
    const kept = !failed && value; // one failure changes nothing, a second one in a row means not known: not watched
    failed = true;
    return kept;
  }

  return {
    /** Asks again when the answer is old; `changed` is called only when it turned. */
    check(changed: () => void): void {
      if (!mac || running || now() - at < PROBE_EVERY_MS) return;
      running = true;
      at = now();
      void probe().then((next) => {
        running = false;
        if (next === value) return;
        value = next;
        changed();
      });
    },
    on: (): boolean => value,
  };
}

export type Viewed = ReturnType<typeof createViewed>;

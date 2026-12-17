import { homedir } from "node:os";
import { CliError } from "../cli.error.ts";
import { AREAS, areaOf, areaPath, type Area } from "../storage/path.areas.ts";
import { onUnavailable, safeReaddir } from "./fs.safe.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { AreaState } from "./host.verbs.types.ts";

// `fs.areas` and `fs.probe`: the state of each macOS privacy area as the HOST sees it. A probe from Terminal would be
// attributed to Terminal's own grants, so doctor asks the host. Nothing here reads the TCC database.

type Areas = Record<Area, AreaState>;

/** The verbs, and `dispose` to stop listening. A timed-out call under an area marks it undecided; a probe sets what it saw. */
export function fsVerbs(d: { home?: string; list?: typeof safeReaddir } = {}): { handlers: Pick<HostHandlers, "fs.areas" | "fs.probe">; dispose: () => void } {
  const home = d.home ?? homedir();
  const list = d.list ?? safeReaddir;
  const known = new Map<Area, AreaState>();
  const snapshot = (): Areas => Object.fromEntries(AREAS.map((a) => [a, known.get(a) ?? "unchecked"])) as Areas;
  const off = onUnavailable((e) => {
    const area = areaOf(e.path, home);
    if (area) known.set(area, "undecided");
  });
  return {
    dispose: off,
    handlers: {
      "fs.areas": () => ({ areas: snapshot() }),
      "fs.probe": async (args) => {
        const want = (args as { area?: unknown } | undefined)?.area;
        if (want !== undefined && !AREAS.includes(want as Area)) throw new CliError(`area must be one of ${AREAS.join(", ")}`);
        for (const area of want ? [want as Area] : AREAS) {
          const r = await list(areaPath(area, home));
          if (r.ok) known.set(area, "granted");
          else if (r.reason === "denied") known.set(area, "denied");
          else if (r.reason === "unavailable") known.set(area, "undecided");
          else known.delete(area); // no such folder: nothing to be granted
        }
        return { areas: snapshot() };
      },
    },
  };
}

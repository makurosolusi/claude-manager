import { useEffect, useState } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { fmtProject } from "./format.ts";
import { getManager } from "./managers.client.ts";
import { useManagersSocket } from "./use.managers.ts";

const nameOf = (m: Pick<ManagerRecord, "name" | "cwd">) => m.name ?? fmtProject(m.cwd);

/** The name of one manager, following renames; null without an id, and until it is known. */
export function useManagerName(id: string | null): string | null {
  const socket = useManagersSocket();
  const [known, setKnown] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    const put = (m: ManagerRecord) => { if (alive) setKnown({ id, name: nameOf(m) }); };
    // A session the host does not own has no record: the page says so itself, the trail keeps the id.
    getManager(id).then((d) => put(d.manager), (e: unknown) => console.debug(`name of manager ${id} unavailable: ${(e as Error).message}`));
    const off = socket.on("status", (f: { managerId: string; manager: ManagerRecord }) => { if (f.managerId === id) put(f.manager); });
    return () => { alive = false; off(); };
  }, [id, socket]);
  return known?.id === id ? known.name : null;
}

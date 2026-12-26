import { useEffect } from "react";
import type { ManagersSocket } from "./managers.socket.ts";
import { clearView } from "./view.store.ts";

/** Forgets the kept view when this device is removed, and when privacy mode is on: it may have been turned on in another browser. */
export function useViewClear(socket: Pick<ManagersSocket, "on">, privacy: boolean): void {
  useEffect(() => socket.on("revoked", () => void clearView()), [socket]);
  useEffect(() => { if (privacy) void clearView(); }, [privacy]);
}

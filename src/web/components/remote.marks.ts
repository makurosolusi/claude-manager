import { Ban, Check, CircleCheck, CircleHelp, CircleSlash, Info, OctagonX, Pause, RefreshCw, ShieldCheck, TriangleAlert, WifiOff, type LucideIcon } from "lucide-react";
import type { ForwardView, TunnelView } from "@/lib/remotes.client.ts";

// The pictures of the remote pages' states and report kinds (docs/plans/marks-everywhere.md).

const LINK_ICON: Record<string, LucideIcon> = { connected: Check, connecting: RefreshCw, reconnecting: RefreshCw, down: WifiOff };

/** A tunnel's or forward's link; "unchecked" is a reading from an earlier visit. */
export const linkIcon = (state: TunnelView["state"] | "unchecked", hostRunning = true): LucideIcon =>
  state === "unchecked" ? CircleHelp : (hostRunning && LINK_ICON[state]) || CircleSlash;

export function forwardIcon(f: Pick<ForwardView, "state" | "listening" | "blocked" | "paused">): LucideIcon {
  if (f.paused) return Pause;
  if (f.blocked === "port-in-use") return Ban;
  return f.state === "connected" && f.listening === false ? TriangleAlert : linkIcon(f.state);
}

export const signInIcon = (signedIn: boolean | null | undefined): LucideIcon => (signedIn == null ? CircleHelp : signedIn ? Check : TriangleAlert);

const KIND_ICON: Record<string, LucideIcon> = { blocker: OctagonX, ask: CircleHelp, approval: ShieldCheck, alert: TriangleAlert, done: CircleCheck };

export const kindIcon = (kind: string): LucideIcon => KIND_ICON[kind] ?? Info;

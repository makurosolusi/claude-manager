import { Lock, TriangleAlert, type LucideIcon } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { flagLabel, flagTip, shortHash } from "@/lib/claude.text.ts";

const TONE: Record<string, "warning" | "danger" | "neutral"> = { secret: "warning", missing: "danger", "too-large": "warning" };

const ICON: Record<string, LucideIcon> = { secret: Lock, missing: TriangleAlert, "too-large": TriangleAlert };

/** A server flag token as a plain-language badge, with its tooltip when it has one. */
export function FlagBadge({ flag }: { flag: string }) {
  const badge = <ToneBadge tone={TONE[flag] ?? "neutral"} icon={ICON[flag] ?? null}>{flagLabel(flag)}</ToneBadge>;
  const tip = flagTip(flag);
  return tip ? <Tooltip content={tip} focusable>{badge}</Tooltip> : badge;
}

/** Every flag of a row as badges; nothing for none. */
export const FlagBadges = ({ flags }: { flags: string[] }) => <>{flags.map((f) => <FlagBadge key={f} flag={f} />)}</>;

/** A hex hash cut to 7 chars (a version stays whole), the full value in a tooltip; "unknown" shows "—". */
export function ShortHash({ value }: { value: string | null | undefined }) {
  const s = shortHash(value);
  if (s === "—" || s === value) return <span className="font-mono text-xs">{s}</span>;
  return <Tooltip content={<span className="font-mono break-all">{value}</span>} focusable><span className="font-mono text-xs">{s}</span></Tooltip>;
}

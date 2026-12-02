import { BookOpen, Bot, Bug, Code, Database, FileText, FlaskConical, GitBranch, Globe, Lock, Search, SearchCheck, Shield, Terminal, Wrench, Zap, type LucideIcon } from "lucide-react";
import { useState } from "react";
import type { AgentIcon, IconColor } from "../../market/contract/contract.types.ts";
import { BotFace } from "@/bots/index.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { MARKET_API } from "@/lib/market.view.ts";

/** The legacy curated lucide ids a market may name; anything else falls back to the robot avatar. */
const CURATED: Record<string, LucideIcon> = {
  "book-open": BookOpen, bot: Bot, bug: Bug, code: Code, database: Database, "file-text": FileText, "flask-conical": FlaskConical,
  "git-branch": GitBranch, globe: Globe, lock: Lock, search: Search, "search-check": SearchCheck, shield: Shield, terminal: Terminal, wrench: Wrench, zap: Zap,
};
/** Literal class names so Tailwind finds them. */
const COLOR: Record<IconColor, string> = {
  slate: "text-slate-600 dark:text-slate-400", red: "text-red-600 dark:text-red-400", orange: "text-orange-600 dark:text-orange-400",
  amber: "text-amber-600 dark:text-amber-400", lime: "text-lime-600 dark:text-lime-400", green: "text-green-600 dark:text-green-400",
  teal: "text-teal-600 dark:text-teal-400", cyan: "text-cyan-600 dark:text-cyan-400", blue: "text-blue-600 dark:text-blue-400",
  indigo: "text-indigo-600 dark:text-indigo-400", violet: "text-violet-600 dark:text-violet-400", pink: "text-pink-600 dark:text-pink-400",
};

/** Which face an icon gets: the market's PNG (through our verifying route), a bot face, a curated lucide glyph, or the robot avatar. */
export function iconKind(icon: AgentIcon | undefined): "png" | "bot" | "curated" | "avatar" {
  if (icon?.kind === "png") return "png";
  if (icon?.kind === "bot") return "bot";
  return icon?.kind === "curated" && Object.hasOwn(CURATED, icon.name) ? "curated" : "avatar";
}

/** The agent's face; `id` ("author/slug") keys the avatar fallback, `market` names the market that serves a PNG. */
export function MarketIcon({ id, icon, market, size }: { id: string; icon?: AgentIcon; market?: string; size: number }) {
  const [broken, setBroken] = useState(false);
  const kind = broken ? "avatar" : iconKind(icon);
  if (icon?.kind === "png" && kind === "png")
    return <img src={`${MARKET_API}/icon/${icon.sha256}?market=${encodeURIComponent(market ?? "")}`} alt="" width={size} height={size} onError={() => setBroken(true)} className="shrink-0 rounded-md" />;
  if (icon?.kind === "bot" && kind === "bot") return <BotFace id={icon.name} color={icon.color} size={size} decorative className="shrink-0" />;
  if (icon?.kind === "curated" && kind === "curated") {
    const Glyph = CURATED[icon.name]!;
    return <Glyph aria-hidden data-icon={icon.name} width={size} height={size} strokeWidth={1.5} className={`shrink-0 ${COLOR[icon.color]}`} />;
  }
  return <AgentAvatar role={id.split("/")[1] ?? id} size={size} decorative />;
}

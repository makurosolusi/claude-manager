import { Laptop } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { useDashboardPlace } from "@/lib/remote.only.ts";

/** The name of this machine as the address bar shows it ("noc" for noc.localhost), "remote" when unknown. */
const placeName = (): string => (typeof location === "undefined" ? "" : location.hostname.replace(/\.localhost$/, "")) || "remote";

/** The remote-only card for a known machine `label` and laptop port `home` (null = no link). */
export function RemoteOnlyView({ label, home, what }: { label: string; home: number | null; what?: string }) {
  return (
    <EmptyState icon={Laptop} size="compact" title={`This is the ${label} dashboard`}
      line={what ? `${what} is only available on your laptop.` : "Remotes are managed from your laptop."}
      action={home ? { label: "Open laptop dashboard", href: `http://127.0.0.1:${home}/#/remotes` } : undefined} />
  );
}

/** The empty state that replaces a feature which only works on the laptop's own dashboard; `what` names the feature ("Open folder"). */
export function RemoteOnly({ what, label }: { what?: string; label?: string }) {
  const { home } = useDashboardPlace();
  return <RemoteOnlyView label={label ?? placeName()} home={home} what={what} />;
}

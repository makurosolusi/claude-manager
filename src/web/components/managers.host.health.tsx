import type { HealthItem } from "../../server/managers.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { sayWarning } from "@/lib/host.say.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ warnings: "Host warnings" }, { warnings: "Peringatan layanan latar aplikasi" });
const TONE = { error: "danger", warn: "warning", info: "info" } as const;

interface Props {
  warnings: readonly HealthItem[];
  /** Omitted or false (read-only dashboard): the message shows without a close button. */
  canWrite: boolean;
  onDismiss?: (code: string) => void;
}

/** The page a notice's button opens: the dashboard's own link, or the address an "open" action carries. */
const hrefOf = (w: HealthItem): string | undefined => {
  if (w.link && "href" in w.link) return w.link.href;
  const { verb, args } = w.primaryAction;
  return verb === "open" && typeof args.href === "string" ? args.href : undefined;
};

/** Host-level warnings (corrupt state file, leftover processes, a new job) above the list; each can be closed. */
export function HostHealthStrip({ warnings, canWrite, onDismiss }: Props) {
  if (warnings.length === 0) return null;
  return (
    <ul aria-label={SAY().warnings} className="flex flex-col gap-1.5">
      {warnings.map((w) => {
        const { text, action } = sayWarning(w);
        const href = hrefOf(w);
        return (
          <li key={w.code}>
            <NoticeBar tone={TONE[w.severity]} onClose={canWrite && onDismiss ? () => onDismiss(w.code) : undefined} action={href ? { label: action, href } : undefined}>
              <span className="break-words">{text}</span>
            </NoticeBar>
          </li>
        );
      })}
    </ul>
  );
}

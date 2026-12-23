import { Eye } from "lucide-react";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { title: "Started with --read-only. Restart without it to make changes.", chip: "Read-only" },
  { title: "Dijalankan dengan --read-only. Jalankan ulang tanpa opsi itu untuk membuat perubahan.", chip: "Hanya baca" },
);

/** Header chip shown only when the dashboard was started with --read-only; icon-only on phones so the header row still fits. */
export function ReadOnlyChip() {
  const { status } = useWriteStatus();
  if (status !== "read-only") return null;
  return (
    <span title={SAY().title}className="inline-flex h-5 items-center gap-1 rounded-sm border border-tone-neutral-border bg-tone-neutral-bg px-1.5 text-xs font-medium whitespace-nowrap text-tone-neutral-fg">
      <Eye aria-hidden className="size-3.5 shrink-0" />
      <span className="max-sm:sr-only">{SAY().chip}</span>
    </span>
  );
}

import { PageHeader } from "@/components/page.header.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { subtitle: "Create a helper Claude Code can delegate to." },
  { subtitle: "Buat pembantu yang bisa diberi tugas oleh Claude Code." },
);

/** Header for the create/edit form: a "‹ back" link above the title; the subtitle about creating shows only with `creating`. */
export function AgentFormHeader({ backHref, backLabel, title, creating }: { backHref: string; backLabel: string; title: string; creating?: boolean }) {
  return (
    <>
      <a href={backHref} className="inline-flex w-fit items-center gap-1 max-sm:min-h-11 rounded-sm text-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
        <span aria-hidden>‹</span>{backLabel}
      </a>
      <PageHeader title={title} description={creating ? SAY().subtitle : undefined} />
    </>
  );
}

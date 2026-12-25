import { EmptyState } from "@/components/empty.state.tsx";
import { isMac } from "@/components/command.palette.tsx";
import { workspaceNavHref } from "@/lib/workspace.restore.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { title: "Page not found", line: (path: string, keys: string) => `Rita looked everywhere, but there is no page at ${path}. Check the address, or search with ${keys}.`, back: "Back to Workspace" },
  { title: "Halaman tidak ditemukan", line: (path: string, keys: string) => `Rita sudah mencari ke mana-mana, tetapi tidak ada halaman di ${path}. Periksa alamatnya, atau cari dengan ${keys}.`, back: "Kembali ke Workspace" },
);

/** Shown for an unknown route: a puzzled bot, the address that has no page, a way back to Workspace and the search shortcut. */
export function NotFoundPage({ path }: { path: string }) {
  const t = SAY();
  return (
    <div className="flex flex-col gap-3 py-8">
      <h1 className="sr-only">{t.title}</h1>
      <EmptyState bot="researcher" title={t.title} line={t.line(path, isMac() ? "⌘K" : "Ctrl K")}
        action={{ label: t.back, href: workspaceNavHref() }} className="[overflow-wrap:anywhere]" />
    </div>
  );
}

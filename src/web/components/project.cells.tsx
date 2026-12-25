import { Folder, FolderOpen, GitBranch, Hourglass, House } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ProjectRow } from "../../server/dashboard.types.ts";
import type { ProjectKind } from "../../server/project.path.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    project: "Project", worktree: "Worktree", temp: "Temp dir", missing: "Removed", home: "Home", other: "Other",
    projectTip: "A working directory under your home folder",
    worktreeOf: (repo: string) => `of ${repo}`,
    worktreeUnknown: "An agent worktree; its repo is unknown",
    tempTip: "Temporary directory; probably not a real project",
    missingTip: "The folder no longer exists on disk",
    homeTip: "Sessions started in the home folder itself",
    otherTip: "A directory outside your home folder",
    homeName: "Home directory",
    copyPath: (name: string) => `Copy path of ${name}`,
  },
  {
    project: "Proyek", worktree: "Worktree", temp: "Sementara", missing: "Dihapus", home: "Home", other: "Lainnya",
    projectTip: "Folder kerja di dalam folder home Anda",
    worktreeOf: (repo) => `dari ${repo}`,
    worktreeUnknown: "Worktree milik agent; repo asalnya tidak diketahui",
    tempTip: "Folder sementara; mungkin bukan proyek sungguhan",
    missingTip: "Folder ini sudah tidak ada di disk",
    homeTip: "Session yang dimulai langsung di folder home",
    otherTip: "Folder di luar folder home Anda",
    homeName: "Folder home",
    copyPath: (name) => `Salin path ${name}`,
  },
);
type KindMeta = { label: string; icon: LucideIcon; tone: ToneKey; tip: (repo: string | null) => string };
const kind = (key: Exclude<ProjectKind, "worktree">, icon: LucideIcon, tone: ToneKey): KindMeta => ({ get label() { return SAY()[key]; }, icon, tone, tip: () => SAY()[`${key}Tip`] });

/** Badge per non-project kind: label, icon, tone and the tooltip sentence (`repo` completes the worktree one). */
export const KIND_META: Record<ProjectKind, KindMeta> = {
  project: kind("project", FolderOpen, "success"),
  worktree: { get label() { return SAY().worktree; }, icon: GitBranch, tone: "info", tip: (repo) => (repo ? SAY().worktreeOf(repo) : SAY().worktreeUnknown) },
  temp: kind("temp", Hourglass, "warning"),
  missing: kind("missing", Folder, "neutral"),
  home: kind("home", House, "neutral"),
  other: kind("other", Folder, "neutral"),
};

/** Kind badge with its tooltip. */
export function KindBadge({ kind, repo }: { kind: ProjectKind; repo: string | null }) {
  const m = KIND_META[kind];
  return (
    <Tooltip content={m.tip(repo)} focusable side="bottom">
      <ToneBadge tone={m.tone} icon={m.icon}>{m.label}</ToneBadge>
    </Tooltip>
  );
}

/** Full path in mono, cut from the left so the end (the folder that matters) stays visible. */
export function PathText({ path }: { path: string }) {
  return (
    <span className="block min-w-0 truncate text-left font-mono text-[11px] leading-4 text-muted-foreground [direction:rtl]" title={path}>
      <bdi>{path}</bdi>
    </span>
  );
}

/** Primary cell: name (plus a badge for non-project kinds, unless `hideKind`) over the full path; `via` = "Hidden via …" note in the Hidden view. */
export function ProjectCell({ r, hideKind = false, via }: { r: ProjectRow; hideKind?: boolean; via?: string | null }) {
  return (
    <span className="flex min-w-0 flex-col py-0.5">
      <span className="flex min-w-0 flex-wrap items-center gap-x-2">
        <span className="max-w-full truncate" title={r.path_display}>{r.kind === "home" ? SAY().homeName : r.name}</span>
        {r.kind !== "project" && !hideKind && <KindBadge kind={r.kind} repo={r.repo} />}
      </span>
      <PathText path={r.path_display} />
      {via && <span className="truncate text-[11px] text-muted-foreground">{via}</span>}
    </span>
  );
}

/** Copy-path button for a row. */
export const CopyPath = ({ r }: { r: ProjectRow }) => <CopyButton text={r.project} label={SAY().copyPath(r.name)} />;

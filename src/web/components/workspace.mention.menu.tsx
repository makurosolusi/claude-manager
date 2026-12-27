import { useEffect, useLayoutEffect, useRef } from "react";
import { Wifi } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Face } from "@/components/inbox.list.tsx";
import { DeviceName, ProjectName } from "@/components/name.mark.tsx";
import { PeopleFace } from "@/components/people.list.tsx";
import { fbOptionId, ListOption } from "@/components/workspace.feedback.menu.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { HOST_STATUS_WORDS } from "@/lib/plain.words.ts";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { shown } from "@/lib/inbox.thread.view.ts";
import type { FileChoice } from "@/lib/workspace.mention.files.ts";
import type { DeviceSection, ManagerChoice } from "@/lib/workspace.mention.manager.ts";

interface Props {
  listId: string; groups: readonly DeviceSection[]; /** Their options come after all managers. */ files?: readonly FileChoice[]; lines: readonly string[]; active: number;
  onPick: (c: ManagerChoice) => void; onPickFile?: (f: FileChoice) => void; onHover: (i: number) => void;
}

const SAY = words(
  { files: "Files in this project", both: "Mention a manager or a file", managers: "Mention a manager", more: (n: number) => `${n} more: type a name` },
  { files: "File di proyek ini", both: "Sebut manager atau file", managers: "Sebut manager", more: (n) => `${fmtInt(n)} lagi: ketik nama` },
);

/** Tallest the menu grows, in px (24 rem), and the room it leaves under the window's top edge. */
const MAX_HEIGHT_PX = 384;
const TOP_GAP_PX = 8;

/** The highest point `el` is still seen at: the window's top, or lower where a scrolling parent cuts it off. */
function visibleTop(el: HTMLElement): number {
  let top = window.visualViewport?.offsetTop ?? 0;
  for (let p = el.parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowY !== "visible") top = Math.max(top, p.getBoundingClientRect().top);
  return top;
}

/** The menu grows upward from the box, so how tall it may be is what is left above it. */
function useFitAbove() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (el) el.style.maxHeight = `${Math.min(MAX_HEIGHT_PX, el.getBoundingClientRect().bottom - visibleTop(el) - TOP_GAP_PX)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  });
  return ref;
}

/** The `@` menu: managers to mention as a tree of device, project, manager, under it the project's files, then lines that only say something. */
export function ManagerMenu({ listId, groups, files = [], lines, active, onPick, onPickFile = () => {}, onHover }: Props) {
  const box = useFitAbove();
  // A row the pointer is on is in view already; scrolling then would move the list under the pointer.
  const hovered = useRef<number | null>(null);
  useEffect(() => {
    if (hovered.current !== active) document.getElementById(fbOptionId(listId, active))?.scrollIntoView({ block: "nearest" });
    hovered.current = null;
  }, [active, listId]);
  const titleId = `${listId}-title`;
  const t = SAY();
  let next = 0;
  const onlyFiles = groups.length === 0 && files.length > 0;
  const managers = groups.reduce((n, g) => n + g.projects.reduce((m, p) => m + p.items.length, 0), 0);
  return (
    <div ref={box} className="absolute right-0 bottom-full left-0 z-20 mb-2 flex max-h-96 flex-col rounded-xl border bg-popover text-popover-foreground shadow-md">
      <p id={titleId} className="shrink-0 border-b px-4 py-2 text-xs font-medium text-muted-foreground">{onlyFiles ? t.files : files.length > 0 ? t.both : t.managers}</p>
      <ul id={listId} role="listbox" aria-labelledby={titleId} className="min-h-0 overflow-y-auto px-1 pb-1">
        {groups.map((g, gi) => (
          <li key={g.key} role="presentation" className={cn(gi > 0 && "mt-1 border-t pt-1")}>
            <ul role="group" aria-labelledby={`${listId}-device-${gi}`}>
              <li role="presentation" className="sticky top-0 z-10 flex h-10 items-center gap-2 bg-popover px-3 text-xs whitespace-nowrap">
                <PeopleFace chat={{ device: g.key, name: g.face, nickname: null }} size={24} />
                <span id={`${listId}-device-${gi}`} className="flex min-w-0 text-sm font-semibold"><DeviceName name={g.device} /></span>
                {g.trust && <span className="shrink-0 text-muted-foreground">{g.trust}</span>}
                {g.presence && (
                  <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                    {g.online ? <Wifi aria-hidden className="size-3 shrink-0 text-tone-success-fg" /> : <ActMark act="offline" size={12} still />}
                    {g.presence}
                  </span>
                )}
              </li>
              {g.waiting && <li role="presentation" className="pr-3 pb-1.5 pl-11 text-xs text-muted-foreground"><p role="status">{g.waiting}</p></li>}
              {g.projects.map((p, pi) => (
                <li key={p.project} role="presentation">
                  <ul role="group" aria-labelledby={`${listId}-project-${gi}-${pi}`}>
                    <li role="presentation" className="flex h-7 items-center gap-1.5 pr-3 pl-7 text-xs text-muted-foreground">
                      <span id={`${listId}-project-${gi}-${pi}`} className="flex min-w-0 font-medium"><ProjectName name={p.project} /></span>
                    </li>
                    {p.items.map((c, n) => {
                      const i = next++;
                      const state = Object.hasOwn(HOST_STATUS_WORDS, c.status) ? HOST_STATUS_WORDS[c.status as keyof typeof HOST_STATUS_WORDS] : null;
                      return (
                        <ListOption key={c.handle} id={fbOptionId(listId, i)} active={i === active} // Scrolled to, a row stays below the sticky header; a project's first row brings its project line along.
                          className={cn("pl-11 max-sm:gap-1.5", n === 0 ? "scroll-mt-17" : "scroll-mt-10")} onPick={() => onPick(c)} onHover={() => { if (i !== active) { hovered.current = i; onHover(i); } }}>
                          <Face animal={c.animal} name={c.name} size={20} />
                          <span title={c.name} className="max-w-[40%] shrink-0 truncate">{c.name}</span>
                          <span title={c.task ?? undefined} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{c.task}</span>
                          {state && <span className="shrink-0 text-xs text-muted-foreground">{state}</span>}
                        </ListOption>
                      );
                    })}
                    {p.more > 0 && <li role="presentation" className="py-1 pr-3 pl-11 text-xs text-muted-foreground">{t.more(p.more)}</li>}
                  </ul>
                </li>
              ))}
            </ul>
          </li>
        ))}
        {files.length > 0 && (
          <li role="presentation" className={cn(groups.length > 0 && "mt-1 border-t pt-1")}>
            <ul role="group" aria-labelledby={onlyFiles ? titleId : `${listId}-files`} className={cn(onlyFiles && "pt-1")}>
              {!onlyFiles && <li role="presentation" id={`${listId}-files`} className="sticky top-0 z-10 flex h-10 items-center bg-popover px-3 text-sm font-semibold">{t.files}</li>}
              {files.map((f, n) => {
                const i = managers + n;
                const cut = f.path.lastIndexOf("/") + 1;
                return (
                  <ListOption key={f.path} id={fbOptionId(listId, i)} active={i === active} className="scroll-mt-10" onPick={() => onPickFile(f)} onHover={() => { if (i !== active) { hovered.current = i; onHover(i); } }}>
                    <FileIcon name={f.path.slice(cut)} kind="file" open={false} muted={false} />
                    <span title={f.path} className="max-w-[70%] shrink-0 truncate">{shown(f.path.slice(cut))}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{shown(f.path.slice(0, cut))}</span>
                  </ListOption>
                );
              })}
            </ul>
          </li>
        )}
        <li role="presentation">
          <div role="status">
            {lines.map((line) => <p key={line} title={line} className="flex min-h-9 items-center px-3 py-1.5 text-sm text-muted-foreground max-sm:min-h-11"><span className="truncate">{line}</span></p>)}
          </div>
        </li>
      </ul>
    </div>
  );
}

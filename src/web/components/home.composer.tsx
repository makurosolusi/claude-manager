import { useEffect, useState, type KeyboardEvent } from "react";
import { SquareTerminal } from "lucide-react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { MESSAGE_MAX } from "@/components/manager.chat.composer.tsx";
import { DivisionSelect } from "@/components/division.select.tsx";
import { useDivision } from "@/lib/division.choice.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { isLocked, NEW, targetNames, type Draft, type DraftAction } from "@/lib/home.draft.ts";
import { managerHash } from "@/lib/continue.session.ts";

const CONTROL = "w-full rounded-md border border-input bg-background px-3 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 dark:bg-input/30";
const SELECT = cn(CONTROL, "h-11 text-sm sm:h-9");
const OTHER = "__other__";
const LABEL = "text-sm font-medium";

export interface Folder { path: string; label: string }
interface Props {
  draft: Draft;
  dispatch: (a: DraftAction) => void;
  targets: readonly ManagerRow[];
  /** Projects a first manager can start in. */
  folders: readonly Folder[];
  /** Why nothing can be sent now (the host is down); the text stays. */
  blocked: string | null;
  onSend: () => void;
}

const isTouch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** Folder of a first manager: a known project, or a typed path. Fixed while there is text. */
function FolderPicker({ draft: d, dispatch, folders }: Pick<Props, "draft" | "dispatch" | "folders">) {
  const [other, setOther] = useState(false);
  const typed = other || folders.length === 0;
  const first = folders[0]?.path;
  useEffect(() => { if (!typed && d.cwd === "" && first) dispatch({ type: "cwd", cwd: first }); }, [typed, d.cwd, first, dispatch]);
  const locked = d.busy || d.folderLocked;
  return (
    <div className="flex flex-col gap-2">
      {folders.length > 0 && (
        <label className="flex flex-col gap-1"><span className={LABEL}>Project</span>
          <select disabled={locked} value={other ? OTHER : d.cwd} className={SELECT} onChange={(e) => { const o = e.target.value === OTHER; setOther(o); dispatch({ type: "cwd", cwd: o ? "" : e.target.value }); }}>
            {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
            <option value={OTHER}>Other folder…</option>
          </select>
        </label>
      )}
      {typed && (
        <label className="flex flex-col gap-1"><span className={LABEL}>Folder path</span>
          <Input disabled={locked} value={d.cwd} placeholder="/absolute/path" autoCapitalize="none" spellCheck={false} className="h-11 font-mono sm:h-9" onChange={(e) => dispatch({ type: "cwd", cwd: e.target.value.trim() })} />
        </label>
      )}
    </div>
  );
}

/** Division of a first manager, with the last one used in this folder (or its project default) preselected. Hidden until a division exists. */
function DivisionPicker({ draft: d, dispatch }: Pick<Props, "draft" | "dispatch">) {
  const { choices, value, set } = useDivision(d.cwd);
  useEffect(() => { if (value !== d.division) dispatch({ type: "division", division: value }); }, [value, d.division, dispatch]);
  return <DivisionSelect choices={choices} value={value} disabled={d.busy || d.folderLocked} onChange={set} />;
}

/** An absolute path, or the name privacy mode gives one (`~/app`, `[path 1a2b3c4d]`). */
const isFolder = (cwd: string): boolean => /^(\/|~|\[path)/.test(cwd);

/** "Tell the manager…": one text, one named target. The target is locked from the first character; a failed send keeps both. */
export function HomeComposer({ draft: d, dispatch, targets, folders, blocked, onSend }: Props) {
  const names = targetNames(targets);
  const target = targets.find((m) => m.id === d.target);
  const isNew = d.target === NEW;
  const tooLong = d.text.length > MESSAGE_MAX;
  const name = target ? names[target.id]! : "";
  const terminal = target?.mode === "terminal";
  const ready = !d.busy && !blocked && !tooLong && (isNew ? isFolder(d.cwd) : !!target && !terminal && d.text.trim() !== "");
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || isTouch()) return;
    e.preventDefault();
    if (ready && d.text.trim()) onSend();
  };
  const label = d.busy ? "Working…" : isNew ? (d.text.trim() ? "Start a manager and send" : "Start a manager") : name ? `Send to ${name}` : "Send";
  return (
    <section aria-label="Tell the manager" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      {d.sent && <NoticeBar tone="success" onClose={() => dispatch({ type: "dismiss" })}>{d.sent.text} · <a href={managerHash(d.sent.id)} className="inline-flex items-center font-medium underline underline-offset-2 max-sm:min-h-11 max-sm:min-w-11 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">Open</a></NoticeBar>}
      {d.error && <NoticeBar tone="danger" onClose={() => dispatch({ type: "dismiss" })}>{d.error}</NoticeBar>}
      {isNew && <p className="text-sm text-muted-foreground">No managers yet. Start one to plan work and hand it to workers.</p>}
      {isNew && <FolderPicker draft={d} dispatch={dispatch} folders={folders} />}
      {isNew && <DivisionPicker draft={d} dispatch={dispatch} />}
      {!isNew && (
        <label className="flex flex-col gap-1"><span className={LABEL}>Manager</span>
          <select disabled={isLocked(d)} value={d.target ?? ""} onChange={(e) => dispatch({ type: "pick", id: e.target.value })} className={SELECT}>
            {!target && <option value="" disabled>Choose a manager</option>}
            {targets.map((m) => <option key={m.id} value={m.id}>{names[m.id]}</option>)}
            {targets.length === 0 && <option value={NEW}>Start a manager</option>}
          </select>
        </label>
      )}
      {d.target === "" && <p role="alert" className="text-sm text-tone-warning-fg">The manager this was for is not in the list now. Choose who gets it.</p>}
      {terminal && !d.text ? <p className="text-sm text-muted-foreground">{name} runs in a terminal. Type to it there.</p> : (
        <label className="flex flex-col gap-1"><span className={LABEL}>Tell the manager…</span>
          <textarea rows={3} value={d.text} readOnly={d.busy} disabled={d.text === "" && (isNew ? !isFolder(d.cwd) : !target)} onChange={(e) => dispatch({ type: "type", text: e.target.value })} onKeyDown={onKey}
            aria-invalid={tooLong || undefined} aria-describedby="home-note" className={cn(CONTROL, "py-2 text-base sm:text-sm")} />
        </label>
      )}
      <p id="home-note" role="status" className="text-xs text-muted-foreground empty:hidden">
        {tooLong ? `The text is too long (max ${MESSAGE_MAX.toLocaleString()} characters). Shorten it.` : blocked ?? (terminal && d.text ? `${name} runs in a terminal now, so nothing was sent. Copy the text and open it.` : d.text && d.target ? "The target is fixed while there is text. Clear the text to change it." : "")}
      </p>
      <div className="flex justify-end">
        {terminal
          ? <a href={managerHash(target.id)} className={buttonVariants({ className: "max-w-full" })}><SquareTerminal aria-hidden />Open terminal</a>
          : <Button disabled={!ready} onClick={onSend} className="max-w-full max-sm:w-full"><span className="truncate">{label}</span></Button>}
      </div>
    </section>
  );
}

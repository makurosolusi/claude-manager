import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { FolderBrowser, FOCUS, type BrowserState } from "@/components/workspace.folder.browser.tsx";
import { openedHref } from "@/components/workspace.open.folder.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { Button } from "@/components/ui/button.tsx";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { useReturnFocus } from "@/lib/focus.return.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { browseFolders, createProject, defaultParentFor, hasLastParent, MAX_PROJECT_NAME, nameProblem, openPath, readLastParent, rememberParent, tildePath } from "@/lib/workspace.folders.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    close: "Close", openFolder: "Open folder", cancel: "Cancel", opening: "Opening…", openNamed: (name: string) => `Open “${name}”`, open: "Open", folders: "Folders",
    newProject: "New project", created: "Project created", continue: "Continue", choose: "Choose a location", back: "Back", useNamed: (name: string) => `Use “${name}”`, use: "Use this folder",
    creating: "Creating…", create: "Create", name: "Name", as: (path: string) => `Created as ${path}`, location: "Location", change: "Change…", git: "Initialize git",
  },
  {
    close: "Tutup", openFolder: "Buka folder", cancel: "Tidak jadi", opening: "Membuka…", openNamed: (name) => `Buka “${name}”`, open: "Buka", folders: "Folder",
    newProject: "Proyek baru", created: "Proyek dibuat", continue: "Lanjutkan", choose: "Pilih lokasi", back: "Kembali", useNamed: (name) => `Pakai “${name}”`, use: "Pakai folder ini",
    creating: "Membuat…", create: "Buat", name: "Nama", as: (path) => `Dibuat sebagai ${path}`, location: "Lokasi", change: "Ganti…", git: "Siapkan git",
  },
);

/** Which folder dialog is open on the Workspace page. */
export type FolderDialogKind = "open" | "new";

const FIELD = "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-sm outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11 dark:bg-input/30";

/** A modal sheet (native `<dialog>`): title, close button, body and a footer. Give each view its own `key`, so a switch remounts it and the initial focus runs again. */
function Sheet({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useReturnFocus();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) { d.showModal(); focusInitial(d); }
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={`m-auto flex max-h-[min(40rem,calc(100dvh-2rem))] flex-col gap-3 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-lg backdrop:bg-black/50 max-sm:h-[calc(100dvh-1rem)] max-sm:max-h-none max-sm:w-[calc(100vw-1rem)] ${wide ? "h-[36rem] w-[min(48rem,calc(100vw-2rem))]" : "w-[min(30rem,calc(100vw-2rem))]"}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={`${id}-t`} className="text-base font-semibold">{title}</h2>
        <button type="button" aria-label={SAY().close} onClick={onClose} className={`inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}>
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {children}
      <div className="flex flex-wrap items-center justify-end gap-2">{footer}</div>
    </dialog>
  );
}

/** Goes to the folder just opened: the page selects it by `openedAt` and shows a new chat there. */
const select = (openedAt: string) => { location.hash = openedHref(openedAt); };

/** Close-only sheet of a folder dialog on a remote dashboard, where folders cannot be opened or created. */
function RemoteSheet({ title, what, onClose }: { title: string; what: string; onClose: () => void }) {
  return <Sheet title={title} onClose={onClose} footer={<Button variant="outline" onClick={onClose}>{SAY().close}</Button>}><RemoteOnly what={what} /></Sheet>;
}

/** "Open folder…" in a browser: browse to a folder and open it (the highlighted sub-folder, else the folder shown). */
export function OpenFolderDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<BrowserState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const { local } = useDashboardPlace();
  const target = state ? (state.selected?.path ?? state.dir) : null;
  const open = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      const r = await openPath(target);
      onClose();
      select(r.openedAt);
    } catch (e) {
      if (isLocalOnly(e)) setRefused(true); else setError(whyFailed(e));
    } finally {
      setBusy(false);
    }
  };
  const t = SAY();
  if (local === false || refused) return <RemoteSheet title={t.openFolder} what={t.openFolder} onClose={onClose} />;
  return (
    <Sheet title={t.openFolder} wide onClose={onClose} footer={<>
      {error && <p role="alert" className="mr-auto min-w-0 text-xs text-tone-danger-fg">{error}</p>}
      <Button variant="outline" onClick={onClose}>{t.cancel}</Button>
      <Button busy={busy && "web"} disabled={!target || busy} onClick={() => void open()} title={target ?? undefined}>{busy ? t.opening : state?.selected ? t.openNamed(state.selected.name) : t.open}</Button>
    </>}>
      <FolderBrowser start="" label={t.folders} onState={setState} />
    </Sheet>
  );
}

/** "New project…": a name, a location (changeable with the folder browser) and Initialize git; creates the folder and opens it. */
export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [parent, setParent] = useState(() => readLastParent());
  const edited = useRef(false);
  // First use: ~/Documents only when the home has one (the listing's places say so); a server falls back to ~.
  useEffect(() => {
    if (hasLastParent()) return;
    browseFolders("", false).then((l) => { if (!edited.current) setParent(defaultParentFor(l.places)); }, () => { /* the default stays; the folder browser and Create report the real problem */ });
  }, []);
  const [git, setGit] = useState(true);
  const [picking, setPicking] = useState(false);
  const [state, setState] = useState<BrowserState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [done, setDone] = useState<{ openedAt: string; note: string } | null>(null);
  const [refused, setRefused] = useState(false);
  const { local } = useDashboardPlace();
  const problem = nameProblem(name);
  const id = useId();
  const create = async () => {
    setTouched(true);
    if (problem || !parent.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await createProject(parent.trim(), name, git);
      rememberParent(parent.trim());
      if (r.note) { setDone({ openedAt: r.openedAt, note: r.note }); return; } // the folder exists; say why it has no git first
      onClose();
      select(r.openedAt);
    } catch (e) {
      if (isLocalOnly(e)) setRefused(true); else setError(whyFailed(e));
    } finally {
      setBusy(false);
    }
  };
  const pick = () => {
    edited.current = true;
    if (state) setParent(tildePath(state.selected?.path ?? state.dir, state.home));
    setPicking(false);
  };
  const t = SAY();
  if (local === false || refused) return <RemoteSheet title={t.newProject} what={t.newProject} onClose={onClose} />;
  if (done) return (
    <Sheet key="done" title={t.created} onClose={() => { onClose(); select(done.openedAt); }} footer={<Button onClick={() => { onClose(); select(done.openedAt); }}>{t.continue}</Button>}>
      <p role="status" className="text-sm text-muted-foreground">{done.note}</p>
    </Sheet>
  );
  if (picking) return (
    <Sheet key="pick" title={t.choose} wide onClose={onClose} footer={<>
      <Button variant="outline" onClick={() => setPicking(false)}>{t.back}</Button>
      <Button disabled={!state} onClick={pick}>{state?.selected ? t.useNamed(state.selected.name) : t.use}</Button>
    </>}>
      <FolderBrowser start={parent} label={t.folders} onState={setState} />
    </Sheet>
  );
  return (
    <Sheet key="form" title={t.newProject} onClose={onClose} footer={<>
      {error && <p role="alert" className="mr-auto min-w-0 text-xs text-tone-danger-fg">{error}</p>}
      <Button variant="outline" onClick={onClose}>{t.cancel}</Button>
      <Button type="submit" form={`${id}-f`} busy={busy && "write"} disabled={busy}>{busy ? t.creating : t.create}</Button>
    </>}>
      <form id={`${id}-f`} className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t.name}</span>
          <input autoFocus value={name} maxLength={MAX_PROJECT_NAME} onChange={(e) => setName(e.target.value)} onBlur={() => name && setTouched(true)} placeholder="my-project"
            aria-invalid={touched && !!problem} aria-describedby={`${id}-n`} spellCheck={false} autoCapitalize="off" autoComplete="off" className={FIELD} />
          <span id={`${id}-n`} className={`text-xs ${touched && problem ? "text-tone-danger-fg" : "text-muted-foreground"}`}>{touched && problem ? problem : t.as(`${parent.replace(/\/+$/, "")}/${name || "…"}`)}</span>
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={`${id}-p`} className="font-medium">{t.location}</label>
          <div className="flex gap-2">
            <input id={`${id}-p`} value={parent} onChange={(e) => { edited.current = true; setParent(e.target.value); }} spellCheck={false} autoCapitalize="off" autoComplete="off" className={`${FIELD} font-mono text-[13px]`} />
            <Button type="button" variant="outline" onClick={() => setPicking(true)}>{t.change}</Button>
          </div>
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
          <input type="checkbox" checked={git} onChange={(e) => setGit(e.target.checked)} className="size-4 accent-primary" />
          {t.git}
        </label>
      </form>
    </Sheet>
  );
}

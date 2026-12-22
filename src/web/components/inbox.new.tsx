import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { Face } from "@/components/inbox.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import type { Conversation } from "@/lib/inbox.conversations.ts";
import { rowName } from "@/lib/inbox.view.ts";
import { fetchPeers, mainManager, managerName, openThread, presenceText, type PeerContact, type PeerProject, type PeersOverview } from "@/lib/peers.client.ts";

const TITLE_MAX = 60;

/** Someone the owner can write to: a person (their device) or one of their managers. */
export interface Target {
  key: string;
  name: string;
  /** Where they are and what they work on. */
  detail: string;
  animal: string | null;
  /** The device's name as the conversation list shows it. */
  device: string;
  /** Set for one manager: its name and project as the list shows them. */
  manager?: { name: string; project: string };
  /** One of a person's managers, listed under that person. */
  under?: true;
  /** The handle a new conversation goes to. */
  handle: string;
  /** A person's managers, to find the conversation with any of them. */
  handles: string[];
  local: boolean;
}
export interface TargetGroup { label: "Friends" | "My devices" | "This computer"; targets: Target[] }
export interface Unavailable { name: string; why: string }

const managersOf = (projects: PeerProject[]) => projects.flatMap((p) => p.managers.map((m) => ({ m, project: p.project })));

/** The conversation with them that moved last, or undefined. */
export function newestWith(list: readonly Conversation[], t: Target): Conversation | undefined {
  const matches = (c: Conversation) => c.kind === "thread" && (c.group === "local") === t.local
    && c.people.some((p) => p.device === t.device && (!t.manager || (p.name === t.manager.name && p.project === t.manager.project)));
  return [...list].filter(matches).sort((a, b) => (b.lastAt ?? -Infinity) - (a.lastAt ?? -Infinity))[0];
}

function managerTargets(device: string, projects: PeerProject[], local: boolean): Target[] {
  return managersOf(projects).map(({ m, project }) => ({
    key: m.handle, name: managerName(m), detail: project, animal: m.animal ?? null, device, manager: { name: managerName(m), project }, handle: m.handle, handles: [m.handle], local,
  }));
}

/** A person as one row, with the face of the manager a new conversation goes to; several managers follow under it. */
function contactTargets(c: PeerContact, now: number): Target[] {
  const managers = managerTargets(c.name, c.projects, false);
  const main = mainManager(c.projects)!;
  const what = managers.length === 1 ? `${managers[0]!.name} · ${managers[0]!.detail}` : `${managers.length} managers`;
  const person: Target = {
    key: c.deviceId, name: c.name, detail: `${what} · ${presenceText(c, now)}`, animal: main.animal ?? null, device: c.name, handle: main.handle, handles: managers.map((m) => m.handle), local: false,
  };
  return managers.length === 1 ? [person] : [person, ...managers.map((m) => ({ ...m, under: true as const }))];
}

/** The people and managers to choose from, grouped, and those who cannot be written to with the reason. */
export function newTargets(o: PeersOverview, now = Date.now()): { groups: TargetGroup[]; unavailable: Unavailable[] } {
  const unavailable: Unavailable[] = [];
  const reachable = [...o.contacts].sort((a, b) => a.name.localeCompare(b.name)).filter((c) => {
    const why = c.blocked ? "Blocked. Unblock them in People to write."
      : c.state === "pending" ? "Waiting for you to accept them in People."
      : managersOf(c.projects).length === 0 ? "They share no manager with you, so there is nobody to write to yet." : null;
    if (why) unavailable.push({ name: c.name, why });
    return !why;
  });
  const groups: TargetGroup[] = [
    { label: "Friends", targets: reachable.filter((c) => c.trust !== "mine").flatMap((c) => contactTargets(c, now)) },
    { label: "My devices", targets: reachable.filter((c) => c.trust === "mine").flatMap((c) => contactTargets(c, now)) },
    { label: "This computer", targets: managerTargets(o.me.name, o.me.projects, true) },
  ];
  return { groups: groups.filter((g) => g.targets.length > 0), unavailable };
}

/** The targets whose name, place or work holds `query`; a person stays above a manager of theirs that matches. */
export const searchTargets = (groups: readonly TargetGroup[], query: string): TargetGroup[] => {
  const q = query.trim().toLowerCase();
  const hit = (t: Target) => `${t.name} ${t.detail} ${t.device}`.toLowerCase().includes(q);
  return groups.map((g) => ({ ...g, targets: g.targets.filter((t) => hit(t) || g.targets.some((u) => u.under && hit(u) && t.handles.includes(u.handle))) })).filter((g) => g.targets.length > 0);
};

const HEADING = "bg-muted/40 px-3 py-1 text-xs font-semibold text-muted-foreground uppercase";

/** The list to choose from: a row opens the newest conversation or starts one; "New topic" always starts one. */
export function Choices({ groups, unavailable, conversations, onOpen, onCompose }: {
  groups: readonly TargetGroup[]; unavailable: readonly Unavailable[]; conversations: readonly Conversation[];
  onOpen: (conversationId: string) => void; onCompose: (t: Target) => void;
}) {
  return (
    <>
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <h3 className={HEADING}>{g.label}</h3>
          <ul>
            {g.targets.map((t) => {
              const open = newestWith(conversations, t);
              return (
                <li key={t.key} className={cn("flex min-w-0 items-center gap-2 pr-2", !t.under && "border-t first:border-t-0", t.under && "pl-9")}>
                  <button type="button" data-companion-row="" onClick={() => (open ? onOpen(open.id) : onCompose(t))} title={open ? `Open ${rowName(open)}` : undefined}
                    className="focus-ring-inset flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-accent/50">
                    <Face animal={t.animal} name={t.name} size={t.under ? 24 : 36} />
                    <span className="flex min-w-0 flex-col">
                      <span className={cn("truncate text-sm", !t.under && "font-medium")}>{t.name}</span>
                      <span className="truncate text-xs text-muted-foreground">{t.detail}</span>
                    </span>
                  </button>
                  {open && <Button type="button" size="sm" variant="ghost" className="min-h-11 shrink-0" aria-label={`New topic with ${t.name}`} onClick={() => onCompose(t)}>New topic</Button>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {unavailable.length > 0 && (
        <section aria-label="Can't be written to">
          <h3 className={HEADING}>Can't be written to</h3>
          <ul className="divide-y">
            {unavailable.map((u) => (
              <li key={u.name} data-companion-row="" className="px-3 py-2 text-xs text-muted-foreground [overflow-wrap:anywhere]"><span className="font-medium text-foreground">{u.name}</span> · {u.why}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The first message of a new conversation; its first line becomes the title. */
function Compose({ target, onSent }: { target: Target; onSent: (threadId: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSent((await openThread(target.handle, body, body.split("\n")[0]!.slice(0, TITLE_MAX))).thread);
    } catch (err) {
      setError(couldnt(`send the message to ${target.name}`, err instanceof Error ? err.message : String(err)));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void send(e)} className="flex flex-col gap-3 p-3">
      <div className="flex min-w-0 items-center gap-3">
        <Face animal={target.animal} name={target.name} />
        <p className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">To <span className="font-medium text-foreground">{target.name}</span><br />{target.manager && !target.local ? `${target.detail} · ${target.device}` : target.detail}</p>
      </div>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <textarea autoFocus aria-label={`Message to ${target.name}`} placeholder={`Write to ${target.name}…`} rows={4} value={text} onChange={(e) => setText(e.target.value)}
        className="focus-ring w-full resize-none rounded-md border bg-transparent px-3 py-2 text-base sm:text-sm" />
      <Button type="submit" className="min-h-11 self-end" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send"}</Button>
    </form>
  );
}

interface Props {
  conversations: readonly Conversation[];
  /** A handle chosen elsewhere (People): go straight to them. */
  handle?: string;
  onOpen: (conversationId: string) => void;
  onClose: () => void;
}

/** The choices keep to a readable column; the room beside it is where the companion sits. */
const COLUMN = "mx-auto w-full max-w-xl";

/** New message: choose who, then their newest conversation opens or a first message is written. */
export function InboxNew({ conversations, handle, onOpen, onClose }: Props) {
  const [overview, setOverview] = useState<PeersOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Target | null>(null);
  const load = useCallback(() => {
    setError(null);
    fetchPeers().then(setOverview, (e: unknown) => setError(couldnt("load who you can write to", e instanceof Error ? e.message : String(e))));
  }, []);
  useEffect(load, [load]);
  const all = overview ? newTargets(overview) : null;
  const targets = all?.groups.flatMap((g) => g.targets) ?? [];
  const preset = handle ? targets.find((t) => t.handle === handle && t.manager) ?? targets.find((t) => t.handles.includes(handle)) : undefined;
  const target = chosen ?? preset;
  const groups = all ? searchTargets(all.groups, query) : [];
  return (
    <>
      <div className="flex items-center gap-2 border-b px-2 py-1">
        <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => (chosen ? setChosen(null) : onClose())}><ArrowLeft aria-hidden />Back</Button>
        <h2 className="text-sm font-semibold">New message</h2>
      </div>
      {target ? <div className={cn(COLUMN, "min-h-0 flex-1 overflow-y-auto")}><Compose key={target.key} target={target} onSent={(id) => onOpen(`t:${id}`)} /></div> : (
        <>
          <div className={cn(COLUMN, "p-3")}><Input type="search" autoFocus aria-label="Search people and managers" placeholder="Search people and managers" value={query} onChange={(e) => setQuery(e.target.value)} className="min-h-11"
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); if (query) setQuery(""); else onClose(); } }} /></div>
          <div className="min-h-0 flex-1 overflow-y-auto max-md:pb-20">
            <div className={COLUMN}>
              {error && <div role="alert" className="flex flex-wrap items-center gap-2 px-3 text-sm text-tone-danger-fg">{error}<Button size="sm" variant="outline" onClick={load}>Try again</Button></div>}
              {!all && !error && <p role="status" className="px-3 text-sm text-muted-foreground">Loading…</p>}
              {all && <Choices groups={groups} unavailable={query ? [] : all.unavailable} conversations={conversations} onOpen={onOpen} onCompose={setChosen} />}
              {all && groups.length === 0 && <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{query ? "Nobody by that name." : "There is nobody to write to yet. Add people in People."}</p>}
            </div>
          </div>
        </>
      )}
    </>
  );
}

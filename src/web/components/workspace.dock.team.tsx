import { Face, TeamView, type TeamProps } from "@/components/workspace.team.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { plural } from "@/lib/format.ts";
import { workingFirst } from "@/lib/workspace.team.ts";

/** Faces shown before "+N". */
const FACES_MAX = 6;
/** Tallest the Team card grows, so Running, This chat and Work stay in view (Tailwind `max-h-56`). */
const TEAM_MAX = "max-h-56";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Bots = TeamProps["bots"];
const count = (bots: Bots) => {
  const working = bots.filter((b) => b.state === "working");
  const paused = bots.filter((b) => b.state === "paused");
  return { working, paused, free: bots.length - working.length - paused.length };
};

/** "Coder is working.", "Coder and Reviewer are working.", "3 are working." (3 or more: names would not fit). */
const sentence = (bots: Bots, verb: string) => {
  const names = bots.map((b) => cap(b.name));
  if (names.length === 1) return `${names[0]} is ${verb}.`;
  return names.length === 2 ? `${names[0]} and ${names[1]} are ${verb}.` : `${names.length} are ${verb}.`;
};

/** The one-line summary of the Team card while it is closed: "2 working · 7 free"; all free: "9 bots"; no bots: nothing. */
export const teamMeta = (bots: Bots) => {
  const { working, paused, free } = count(bots);
  if (!working.length && !paused.length) return bots.length ? plural(bots.length, "bot") : "";
  return [working.length && `${working.length} working`, free && `${free} free`].filter(Boolean).join(" · ");
};

/** The team in the dock: a row of faces (working ones first, ringed) and one or two plain sentences. It opens the full team view. */
export function TeamCard(props: TeamProps) {
  const { working, paused, free } = count(props.bots);
  const faces = workingFirst(props.bots);
  const lines = [
    working.length ? sentence(working, "working") : "",
    free ? (free === props.bots.length ? (free === 1 ? sentence(props.bots, "free") : `All ${free} are free.`) : free === 1 ? "1 is free." : `${free} are free.`) : "",
    paused.length ? sentence(paused, "paused") : "",
  ].filter(Boolean);
  return (
    <div className={`flex ${TEAM_MAX} flex-col gap-2 overflow-y-auto p-3`}>
      {props.bots.length === 0 && <p className="text-xs text-muted-foreground">This team has no bots yet.</p>}
      {props.bots.length > 0 && (
        <details className="group/idle">
          <summary title="Show the whole team" className={`flex min-h-8 cursor-pointer list-none flex-col gap-2 rounded-md px-1 py-1 hover:bg-accent motion-safe:transition-colors max-sm:min-h-11 [&::-webkit-details-marker]:hidden ${FOCUS}`}>
            <span aria-hidden className="flex min-w-0 items-center gap-1.5 overflow-hidden px-0.5 py-0.5">
              {faces.slice(0, FACES_MAX).map((b) => <Face key={b.name} role={b.name} size={22} working={b.state === "working"} />)}
              {faces.length > FACES_MAX && <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-[10px] font-medium">+{faces.length - FACES_MAX}</span>}
            </span>
            <span className="flex min-w-0 flex-col text-sm">{lines.map((l) => <span key={l} className="min-w-0 break-words">{l}</span>)}</span>
          </summary>
          <div className="-mx-3 mt-2 border-t"><TeamView {...props} className="w-full" /></div>
        </details>
      )}
    </div>
  );
}

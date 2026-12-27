import { ALL_ANIMALS, type Animal } from "../../host/manager.animals.ts";
import { personName } from "../../host/manager.people.ts";
import { cn } from "@/lib/cn.ts";
import type { ManagerState } from "@/managers/manager.drawing.ts";
import { ManagerPortrait, STATE_NAME, useManagerState } from "@/managers/manager.face.tsx";
import { LOOKS } from "@/managers/manager.looks.ts";

const BY_ID = new Map<string, Animal>(ALL_ANIMALS.map((a) => [a.id, a]));
const SATURATION = 65;
const FILL_LIGHT = 88;
const RING_LIGHT = 62;
/** The emoji is this share of the circle. */
const EMOJI_SCALE = 0.58;
/** A person is not drawn smaller than this: the features are lost. */
const PERSON_MIN = 20;

/** The animal of a record's `animal` id, or null (a person, or a name no pool has). */
export const animalOf = (id: string | null | undefined): Animal | null => (id ? BY_ID.get(id) ?? null : null);
/** The id is a person's name: its face shows the state itself. */
export const isPerson = (id: string | null | undefined): boolean => !!id && LOOKS.has(id);
/** There is a face to draw, a person's or an animal's. */
export const hasFace = (id: string | null | undefined): boolean => isPerson(id) || !!animalOf(id);

interface Props {
  /** The record's `animal` id: a person's name (host/manager.people.ts) or an animal id; without a known one nothing is drawn. */
  animal: string | null | undefined;
  /** Its call name: shown after the face with `name`, and the face's accessible name. */
  call?: string | null;
  size?: number;
  /** Hover text when it says more than the call name (e.g. who runs it); the accessible name stays the call name. */
  hint?: string;
  /** Writes the call name next to the face. */
  name?: boolean;
  /** What a person's face shows; without it the state of the ActFace around it, else still. */
  state?: ManagerState;
  /** The name and the state are already said beside the face. */
  decorative?: boolean;
  className?: string;
}

/** A manager's face (a person, or an animal on a circle of its own hue), with its call name when `name` is set. The call name may come from another device: React text and attributes only. */
export function ManagerAvatar({ animal, call, size = 20, name = false, state, decorative = false, hint, className }: Props) {
  const shown = useManagerState(state);
  const look = animal ? LOOKS.get(animal) : undefined;
  const a = look ? null : animalOf(animal);
  if (!look && !a) return name && call ? <span className={className}>{personName(call)}</span> : null;
  const label = personName(call ?? animal!);
  const said = look && shown !== "still";
  // Beside a written name a still face says nothing; one with a state says both, so the written name is then hidden from readers.
  const quiet = decorative || (name && !said);
  const a11y = { role: quiet ? undefined : "img", "aria-hidden": quiet ? true : undefined, "aria-label": quiet ? undefined : `${label}${said ? STATE_NAME()[shown] : ""}`, title: hint ?? label, "data-animal": animal! };
  const px = look ? Math.max(size, PERSON_MIN) : size;
  const face = look ? (
    <span {...a11y} style={{ width: px, height: px }} className={cn("inline-flex flex-none rounded-full select-none", !name && className)}><ManagerPortrait look={look} size={px} state={shown} /></span>
  ) : (
    <span {...a11y} style={{ width: size, height: size, fontSize: size * EMOJI_SCALE, backgroundColor: `hsl(${a!.hue} ${SATURATION}% ${FILL_LIGHT}%)`, borderColor: `hsl(${a!.hue} ${SATURATION}% ${RING_LIGHT}%)` }}
      className={cn("inline-flex flex-none items-center justify-center rounded-full border leading-none select-none", !name && className)}>{a!.emoji}</span>
  );
  if (!name) return face;
  return <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>{face}<span aria-hidden={quiet ? undefined : true} className="truncate font-medium">{label}</span></span>;
}

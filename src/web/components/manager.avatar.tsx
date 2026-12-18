import { ALL_ANIMALS, type Animal } from "../../host/manager.animals.ts";
import { cn } from "@/lib/cn.ts";

const BY_ID = new Map<string, Animal>(ALL_ANIMALS.map((a) => [a.id, a]));
const SATURATION = 65;
const FILL_LIGHT = 88;
const RING_LIGHT = 62;
/** The emoji is this share of the circle. */
const EMOJI_SCALE = 0.58;

/** The animal of a record's `animal` id, or null (an older host, or a name the pool does not have). */
export const animalOf = (id: string | null | undefined): Animal | null => (id ? BY_ID.get(id) ?? null : null);

interface Props {
  /** The manager's `animal` id (manager.animals.ts); without a known one nothing is drawn. */
  animal: string | null | undefined;
  /** Its call name: shown after the face with `name`, and the face's accessible name. */
  call?: string | null;
  size?: number;
  /** Hover text when it says more than the call name (e.g. who runs it); the accessible name stays the call name. */
  hint?: string;
  /** Writes the call name next to the face. */
  name?: boolean;
  className?: string;
}

/** A manager's animal on a circle of its own hue, with its call name ("kambing") when `name` is set. Plain text only: the call name may come from another device. */
export function ManagerAvatar({ animal, call, size = 20, name = false, hint, className }: Props) {
  const a = animalOf(animal);
  if (!a) return name && call ? <span className={className}>{call}</span> : null;
  const label = call ?? a.id;
  const face = (
    <span role={name ? undefined : "img"} aria-hidden={name ? true : undefined} aria-label={name ? undefined : label} title={hint ?? label} data-animal={a.id}
      style={{ width: size, height: size, fontSize: size * EMOJI_SCALE, backgroundColor: `hsl(${a.hue} ${SATURATION}% ${FILL_LIGHT}%)`, borderColor: `hsl(${a.hue} ${SATURATION}% ${RING_LIGHT}%)` }}
      className={cn("inline-flex flex-none items-center justify-center rounded-full border leading-none select-none", !name && className)}>{a.emoji}</span>
  );
  if (!name) return face;
  return <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>{face}<span className="truncate font-medium">{label}</span></span>;
}

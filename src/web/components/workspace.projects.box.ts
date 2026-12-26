// The looks shared by the tree and its groups. Nothing is framed (T-1800): a group is a background step against the rail, its
// projects stand apart by space, and what he is in is tinted.

export const GROUP_BOX = "relative rounded-lg bg-muted";
/** A group's header: a lighter band than its rows, as the report card has. Opaque, so rows pass under it. */
export const GROUP_HEAD = "rounded-lg bg-surface-hover";
/** Pointing at a header that already stands on the band. */
export const GROUP_HEAD_HOVER = "hover:bg-foreground/[0.06]";
// `border-transparent`: the tree's "Others" list still asks for a top border, which must not show.
export const LIST = "flex flex-col gap-0.5 border-transparent";

/** The open chat, or the project while none of its chats shows. Stronger than `lib/selected.style.ts`, whose tint does not show on a
 * group's ground; hover stays on the tint, so the selection never looks lost. */
export const CURRENT = "bg-brand/15 hover:bg-brand/20 dark:bg-brand/25 dark:hover:bg-brand/30";
/** The project of the open chat: quieter than the chat. */
export const CURRENT_PARENT = "bg-brand/[0.06] hover:bg-brand/10 dark:bg-brand/10 dark:hover:bg-brand/15";

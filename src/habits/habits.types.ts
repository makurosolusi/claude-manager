// What the owner's habits suggest (P4, P18) and the rules a chat follows (P19): shapes shared by the host, the server and the page. No node imports.

/** How often he asks: every calendar day, Monday to Friday, or one day of the week. */
export type Rhythm = "daily" | "weekdays" | "weekly";

/** `title` is his request in one plain line; `brief` the request as he last wrote it. Both are text to show, never an order. */
export interface ScheduleSuggestion { id: string; kind: "schedule"; title: string; rhythm: Rhythm; /** 0 = Sunday; the day of a weekly one. */ weekday: number; /** HH:MM on this computer's clock. */ at: string; project: string; brief: string }
/** A widget of the Overview he never opened on this computer. */
export interface HideSuggestion { id: string; kind: "hide"; widget: string }
export type Suggestion = ScheduleSuggestion | HideSuggestion;

/** What the page tells about the suggestion on screen: it is drawn, it is over for good (No thanks, or done), or that was undone. */
export const SUGGESTION_ACTS = ["shown", "close", "undo"] as const;
export type SuggestionAct = (typeof SUGGESTION_ACTS)[number];

/** A rule the owner approved, in his words. */
export interface OwnRule { id: string; text: string }

/** `HostVerbs` extends this. */
export interface HabitsVerbs {
  /** `unused`: the widget this computer's page counted as never opened. */
  "habits.get": { args: { unused?: string }; result: Suggestion | null };
  /** False: another suggestion is current by now, or none. */
  "habits.act": { args: { id: string; act: SuggestionAct }; result: { ok: boolean } };
  "habits.rules": { args: { managerId: string }; result: OwnRule[] };
}

export const HABITS_VERBS = ["habits.get", "habits.act", "habits.rules"] as const satisfies readonly (keyof HabitsVerbs)[];

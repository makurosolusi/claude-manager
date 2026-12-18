import type { NoteTemplate } from "./notes.types.ts";

// The starting text of a new note per template. The headings are what the integrations look for (`## Decisions`, checklist lines).

const BODY: Record<NoteTemplate, string> = {
  none: "",
  meeting: "## Attendees\n\n## Agenda\n\n## Notes\n\n## Decisions\n\n## Action items\n\n- [ ] \n",
  idea: "## The idea\n\n## Why it matters\n\n## Open questions\n\n## Next step\n\n- [ ] \n",
  daily: "## Plan for today\n\n- [ ] \n\n## Done\n\n## Notes\n",
};

/** The default title of a template; `day` is a `yyyy-mm-dd` date. */
export function defaultTitle(template: NoteTemplate, day: string): string {
  return template === "daily" ? `Daily ${day}` : template === "meeting" ? `Meeting ${day}` : template === "idea" ? "New idea" : "Untitled note";
}

/** The body a template starts with ("" for none). */
export const templateBody = (template: NoteTemplate): string => BODY[template];

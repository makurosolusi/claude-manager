import { join } from "node:path";
import { addNote } from "../../../src/brain/brain.memory.ts";
import { projectKeyOf } from "../../../src/host/pins.ts";

export const QUESTIONS_FILE = join(import.meta.dir, "questions.jsonl");

/** Writes the fixture's notes into the current CLAUDE_MANAGER_HOME: `g…` global, `b…` of `project`. */
export async function writeFixtureNotes(project: string): Promise<void> {
  const lines = (await Bun.file(join(import.meta.dir, "notes.jsonl")).text()).split("\n").filter(Boolean);
  for (const line of lines) {
    const { id, text } = JSON.parse(line) as { id: string; text: string };
    const scope = id.startsWith("g") ? "global" : "project";
    const added = await addNote({ scope, text, actor: "owner", ...(scope === "project" ? { key: projectKeyOf(project) } : {}) });
    if (added.item.id !== id) throw new Error(`fixture note ${id} was stored as ${added.item.id}; the questions would point elsewhere`);
  }
}

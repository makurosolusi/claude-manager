// A worker's task line in plain words: internal ids and phase labels ("T-592 Phase 2B: fix the chip") stay out of sight.
import { stripTaskId } from "./task.title.ts";

/** A leading phase or group label ("Phase 2B", "Group D") with the separator after it. */
const PHASE_LABEL = /^\s*(?:phase|group)\s+[\w.]+\s*[:\-–—·]*\s*/i;

/** The task title without its task id or phase label; the id-stripped text when nothing readable is left. */
export function plainTaskTitle(text: string): string {
  const noId = stripTaskId(text);
  const rest = noId.replace(PHASE_LABEL, "").trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : noId.trim();
}

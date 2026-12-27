import { useContext, useId, useMemo } from "react";
import { FaceStateContext, type FaceState } from "@/bots/index.ts";
import { words } from "../../lang/lang.ts";
import { managerMarkup, type ManagerState } from "./manager.drawing.ts";
import type { Look } from "./manager.looks.ts";
import "./manager.face.css";

/** What the accessible name adds to the call name; a still face adds nothing. */
export const STATE_NAME = words(
  { still: "", working: ", working", waiting: ", waiting for you", done: ", done", failed: ", stopped by an error", asleep: ", resting" },
  { still: "", working: ", bekerja", waiting: ", menunggu Anda", done: ", selesai", failed: ", berhenti karena error", asleep: ", istirahat" },
);

const POSE: Record<FaceState, ManagerState> = { idle: "still", working: "working", waiting: "waiting", done: "done", trouble: "failed" };

/** The state given by the caller, else the one of the ActFace around the face. */
export function useManagerState(state?: ManagerState): ManagerState {
  const around = useContext(FaceStateContext);
  return state ?? (around.rest ? "asleep" : POSE[around.state]);
}

/** The drawn person, round; its name and state are said by the element around it. */
export function ManagerPortrait({ look, size, state }: { look: Look; size: number; state: ManagerState }) {
  const uid = useId().replace(/\W/g, "");
  // The object is kept, or React would write the markup again on each render and restart its movement.
  const inner = useMemo(() => ({ __html: managerMarkup(look, size, uid, state) }), [look, size, uid, state]);
  return <svg aria-hidden data-m={state} viewBox="0 0 128 128" width={size} height={size} className="rounded-full" dangerouslySetInnerHTML={inner} />;
}

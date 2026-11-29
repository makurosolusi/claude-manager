/** What opening `target` should do while `current` is open: ask first only when leaving a different file with unsaved edits. */
export const switchAction = (dirty: boolean, current: string | null, target: string): "open" | "ask" => (dirty && current !== null && current !== target ? "ask" : "open");

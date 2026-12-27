import { words } from "../../lang/lang.ts";

const SAY = words({ none: "No project" }, { none: "Tanpa proyek" });

/** What the chip, the menus and the job list call a job that has no project. */
export const noProjectLabel = (): string => SAY().none;

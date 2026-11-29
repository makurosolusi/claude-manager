import { FAMILIES } from "../../server/dashboard.types.ts";
import { NAV_ICON, STATUS_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { DAY_GROUP } from "@/lib/sessions.query.ts";
import { NO_GROUP } from "@/lib/table.query.ts";

export const TABLE_ID = "sessions";
// The first option is the default: the toolbar shows Reset whenever the group differs from it.
export const GROUP_OPTIONS = [{ value: DAY_GROUP, label: "Day" }, { value: "project", label: "Project" }, { value: "family", label: "Model family" }, { value: "status", label: "Status" }, { value: NO_GROUP, label: "No grouping" }];
export const GROUP_NOUN: Record<string, string> = { project: "projects", family: "families", status: "statuses" };
export const FACET_LABEL = { project: "Project", family: "Model", role: "Role", status: "Status" } as const;
export const FACET_ICON = { project: UI_ICON.project, family: UI_ICON.model, role: NAV_ICON.roles, status: STATUS_ICON.live };
export const FIXED_FACETS: Record<string, readonly string[]> = { family: FAMILIES, status: ["live", "idle", "ended"] };

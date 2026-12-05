import { FAMILIES } from "../../server/dashboard.types.ts";
import { NAV_ICON, STATUS_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { DAY_GROUP } from "@/lib/sessions.query.ts";
import { NO_GROUP } from "@/lib/table.query.ts";

export const TABLE_ID = "sessions";
// The first option is the default: the toolbar shows Reset whenever the group differs from it.
export const GROUP_OPTIONS = [{ value: DAY_GROUP, label: "Day" }, { value: "project", label: "Project" }, { value: "role", label: "Role" }, { value: "family", label: "Model family" }, { value: "status", label: "Status" }, { value: NO_GROUP, label: "None" }];
export const GROUP_NOUN: Record<string, string> = { project: "projects", role: "roles", family: "families", status: "statuses" };
/** Sort menu: each option is a sort key and direction ("Last active" first, the default). */
export const SORT_OPTIONS = [
  { value: "last:desc", label: "Last active" },
  { value: "cost:desc", label: "Most expensive" },
  { value: "requests:desc", label: "Most requests" },
  { value: "tokens:desc", label: "Most tokens" },
  { value: "agents:desc", label: "Most agents" },
  { value: "last:asc", label: "Oldest activity" },
];
export const FACET_LABEL = { project: "Project", family: "Model", role: "Role", status: "Status" } as const;
export const FACET_ICON = { project: UI_ICON.project, family: UI_ICON.model, role: NAV_ICON.roles, status: STATUS_ICON.live };
export const FIXED_FACETS: Record<string, readonly string[]> = { family: FAMILIES, status: ["live", "idle", "ended"] };

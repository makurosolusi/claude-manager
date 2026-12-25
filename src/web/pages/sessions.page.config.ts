import { FAMILIES } from "../../server/dashboard.types.ts";
import { NAV_ICON, STATUS_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { DAY_GROUP } from "@/lib/sessions.query.ts";
import { NO_GROUP } from "@/lib/table.query.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    day: "Day", project: "Project", role: "Role", family: "Model family", status: "Status", none: "None", model: "Model",
    projects: "projects", roles: "roles", families: "families", statuses: "statuses",
    last: "Last active", cost: "Most expensive", requests: "Most requests", tokens: "Most tokens", agents: "Most agents", oldest: "Oldest activity",
  },
  {
    day: "Hari", project: "Proyek", role: "Peran", family: "Keluarga model", status: "Status", none: "Tanpa kelompok", model: "Model",
    projects: "proyek", roles: "peran", families: "keluarga model", statuses: "status",
    last: "Terakhir aktif", cost: "Paling mahal", requests: "Panggilan AI terbanyak", tokens: "Token terbanyak", agents: "Agent terbanyak", oldest: "Kegiatan terlama",
  },
);
type Key = keyof ReturnType<typeof SAY>;
/** A choice whose label is read while drawing, so it follows the language. */
const option = (value: string, key: Key) => ({ value, get label() { return SAY()[key]; } });

export const TABLE_ID = "sessions";
// The first option is the default: the toolbar shows Reset whenever the group differs from it.
export const GROUP_OPTIONS = [option(DAY_GROUP, "day"), option("project", "project"), option("role", "role"), option("family", "family"), option("status", "status"), option(NO_GROUP, "none")];
export const GROUP_NOUN: Record<string, string> = { get project() { return SAY().projects; }, get role() { return SAY().roles; }, get family() { return SAY().families; }, get status() { return SAY().statuses; } };
/** Sort menu: each option is a sort key and direction ("Last active" first, the default). */
export const SORT_OPTIONS = [option("last:desc", "last"), option("cost:desc", "cost"), option("requests:desc", "requests"), option("tokens:desc", "tokens"), option("agents:desc", "agents"), option("last:asc", "oldest")];
export const FACET_LABEL = { get project() { return SAY().project; }, get family() { return SAY().model; }, get role() { return SAY().role; }, get status() { return SAY().status; } };
export const FACET_ICON = { project: UI_ICON.project, family: UI_ICON.model, role: NAV_ICON.roles, status: STATUS_ICON.live };
export const FIXED_FACETS: Record<string, readonly string[]> = { family: FAMILIES, status: ["live", "idle", "ended"] };

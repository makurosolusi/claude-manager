import type { ProjectPath } from "./project.path.ts";
import type { Tier } from "../config/config.store.ts";
import type { DayModelRow, Totals, UsageRow } from "../db/stats.repository.ts";
import type { Lang } from "../lang/lang.ts";
import type { Versions } from "./topics.ts";
export type { DayModelRow, Totals, UsageRow };
export type Usage = Omit<UsageRow, "key">;
export interface Page<T> { items: T[]; page: number; pageSize: number; total: number }
/** `prev` covers the same-length window right before `since`; null for all-time. */
export interface Overview { since: string; total: Totals; prev: Totals | null; byDay: UsageRow[]; byDayModel: DayModelRow[]; byModel: UsageRow[]; byRole: UsageRow[] }
/** Usage per project cwd, as the SQL returns it. */
export interface ProjectUsageRow extends Usage { project: string; hidden: boolean; sessions: number; last_ts: string | null }
/** `project` is the full cwd; the rest classify it for display (see project.path.ts). */
export interface ProjectRow extends ProjectUsageRow, ProjectPath {}
/** /api/projects body; `hidden_count` = hidden projects in the filter window, whatever the `hidden` mode. */
export type ProjectsResponse = Page<ProjectRow> & { hidden_count: number };
/** Extras for one listed project: cost in equal slices of `spark_since..now` (oldest first), the named agents that worked there (most requests first), and its cost in the window before (null for all time). */
export interface ProjectInsight { project: string; spark: number[]; agents: string[]; prev_cost_usd: number | null }
/** /api/projects/insights body: the same projects as /api/projects with the same query, loaded after the list so the list stays fast. */
export interface ProjectInsightsResponse { spark_since: string; items: ProjectInsight[] }
/** GET and PUT /api/projects/hidden body: the stored list and the config etag to send back as If-Match. */
export interface HiddenProjectsResponse { hidden: string[]; etag: string }
/** `model` = most-used main-agent model (else most-used overall); `models` = distinct models used; `rerouted` = requests served by another model than requested. */
export interface SessionRow extends Usage { id: string; title: string | null; project_cwd: string | null; git_branch: string | null; main_agent: string | null; first_ts: string | null; last_ts: string | null; agents: number; model: string | null; models: number; rerouted: number }
/** Max sessions returned by /api/live. */
export const LIVE_LIMIT = 20;
/** A session is live if its last entry is at most this many minutes old. */
export const LIVE_WINDOW_MIN = 15;
/** Sort keys accepted by /api/sessions?sort=. */
export const SESSION_SORTS = ["last", "cost", "requests", "tokens", "agents"] as const;
export type SessionSort = (typeof SESSION_SORTS)[number];
export interface SessionQuery { sort: SessionSort; dir: "asc" | "desc"; q?: string }
/** Model families as the SQL helper and the web bundle name them. */
export const FAMILIES = ["opus", "sonnet", "haiku", "fable", "other"] as const;
export const SESSION_STATUSES = ["live", "idle", "ended"] as const;
/** Minutes since `last_ts` up to which a session is live / idle; older = ended. */
export const SESSION_STATUS_MIN = { live: 5, idle: 15 } as const;
export const SESSION_GROUPS = ["project", "role", "family", "status"] as const;
export const REQUEST_GROUPS = ["agent", "family", "stop"] as const;
/** Upper bound of rows a groups endpoint returns. */
export const MAX_GROUPS = 100;
export type SessionGroupBy = (typeof SESSION_GROUPS)[number];
export interface FacetCount { value: string; count: number }
export interface SessionFacets { project: FacetCount[]; family: FacetCount[]; role: FacetCount[]; status: FacetCount[] }
/** Which sessions /api/sessions returns by archive state (`?archived=`, default exclude). */
export const ARCHIVED_MODES = ["exclude", "only", "include"] as const;
export type ArchivedMode = (typeof ARCHIVED_MODES)[number];
/** Why a session counts as archived: archived by hand, or empty (0 requests). */
export type ArchivedReason = "manual" | "empty";
/** One model's share of a session's requests. */
export interface ModelShare { model: string; requests: number }
/** Where a list row's title came from: Claude's own title, the first prompt, or role, project and first tool. */
export type TitleSource = "claude" | "prompt" | "derived";
/** A /api/sessions row: SessionRow plus its archive state, title source, top worker roles (most runs first) and model mix. */
export interface SessionListRow extends SessionRow { archived: boolean; archived_reason: ArchivedReason | null; title_source: TitleSource; workers: string[]; mix: ModelShare[] }
/** Totals of the matching sessions: whole-session usage, and how many are live now. */
export interface SessionTotals { sessions: number; requests: number; cost_usd: number; unpriced: number; live: number }
/** Matching sessions per local day of `last_ts` ("YYYY-MM-DD"). */
export interface DayTotal { key: string; count: number; cost_usd: number; unpriced: number }
/** Most day rows /api/sessions/summary returns. */
export const MAX_DAYS = 400;
/** GET /api/sessions/summary: the range's totals, the same-length window before it (null for all time), the most expensive session and per-day totals. */
export interface SessionsSummary { current: SessionTotals; prev: SessionTotals | null; biggest: SessionListRow | null; days: DayTotal[] }
/** `archived_count`: archived sessions in the range and filters, whatever the `archived` mode. */
export type SessionsResponse = Page<SessionListRow> & { facets?: SessionFacets; archived_count: number };
/** PUT /api/sessions/archive body. */
export interface ArchiveResult { archived: number; unarchived: number }
export interface GroupRow extends Usage { key: string; count: number; last_ts: string | null }
export interface SessionGroups { by: SessionGroupBy; groups: GroupRow[]; total_groups: number }
export interface AgentNode extends Usage { id: string; parent_agent_id: string | null; agent_type: string | null; description: string | null; spawn_depth: number | null; first_ts: string | null; models: string[] }
export interface SessionDetail { session: SessionRow; agents: AgentNode[] }
export interface TimelineItem extends Usage { uuid: string; ts: string; source: string | null; text: string | null; agent_id: string | null; models: string[] }
export interface RoleRow extends Usage { role: string; model: string; rerouted: number }
export interface LiveSession { id: string; title: string | null; project_cwd: string | null; model: string; last_ts: string; context_used: number; context_window: number; context_left_pct: number; cost_usd: number }
/** Background sync state of the running dashboard. */
/** Step of the background sync tick: ingest transcripts, end an expired sleep, keep the managers engine up, push the budget, close archived chats. */
export type SyncStep = "ingest" | "sleep" | "engine" | "budget" | "archive";
export interface SyncMeta { synced_at: string | null; changed_at: string | null; error: string | null; /** The step a tick is on and when that step began; absent between ticks. A step that runs long holds up the next ingest. `age_ms`: how long it has run, measured by the server when /api/meta answered. */ busy?: { step: SyncStep; since: string; age_ms?: number }; /** Server-measured ms since `synced_at` when /api/meta answered (no client clock involved). */ synced_age_ms?: number; /** Client only: when the page received this meta (its own clock), to age the server's numbers between polls. */ received_at?: number; /** Non-fatal sync notes (e.g. the policy audit was not ingested); empty when clean. */ warnings: string[]; interval_ms: number; /** Set by /api/meta: privacy mode is on and the server withholds machine details (see privacy.state.ts). */ privacy?: boolean; /** The server's topic counters (topics.ts); absent from an older server. */ topics?: Versions }
/** /api/meta body: sync state, configured model ID per tier, the role roster, and the interface's language (absent from an older server). */
export type DashboardMeta = SyncMeta & { tiers: Record<Tier, string>; roles: MetaRole[]; lang?: Lang };
/** A resolved role: preset vs custom decides how the web renders its badge. */
export interface MetaRole { name: string; tier: Tier; source: "preset" | "custom" }
export interface ApiError { error: string }

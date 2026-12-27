import { words } from "../../lang/lang.ts";
import { centralOf } from "../../host/central.rules.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import { hashHref, withParams } from "./hash.route.ts";
import { apiJson } from "./workspace.files.ts";

// Client side of Central (T-854): find it in the managers list, open it (POST /api/central finds or starts it), and its chat link.

export const CENTRAL_API = "/api/central";

/** The Central record in a managers list, when one exists (the same rule the host uses). */
export { centralOf };

/** Finds or starts Central on this host and answers its record; owner only (an agent caller gets 403). */
export const ensureCentral = (): Promise<ManagerRecord> => apiJson<ManagerRecord>("POST", CENTRAL_API, { json: {} });

/** Central's own page; `id` names its chat when known, else the page finds or starts Central. */
export const centralHref = (id?: string): string => hashHref("/central", { chat: id });

/** Central's agent name (host/central.ts CENTRAL_AGENT), repeated so the web bundle does not import the host module. */
const CENTRAL_AGENT = "central";

/** The fixed name Central goes by on every surface, in place of a random call name. */
export const CENTRAL_NAME = "Central";

/** True for the Central record: flagged by the host, or run by the central agent. */
export const isCentralRow = (m: { central?: true; agent?: string } | null | undefined): boolean => !!m && (m.central === true || m.agent === CENTRAL_AGENT);

/** How many of the "Needs you" items are Central's own. */
export function centralWaiting(managers: Parameters<typeof centralOf>[0], items: readonly { managerId?: string | null }[]): number {
  const id = centralOf(managers)?.id;
  return id ? items.filter((i) => i.managerId === id).length : 0;
}

/** True when `chatId` is Central's chat in `managers`. */
export const isCentralChat = (chatId: string | null | undefined, managers: readonly { id: string; central?: true; agent?: string }[]): boolean =>
  !!chatId && managers.some((m) => m.id === chatId && isCentralRow(m));

/** What only the Workspace shows (the Tasks view, the files panel): an address that asks for one of these stays there. */
const WORKSPACE_ONLY = ["view", "tasks", "file", "entry"];

/** Where a Workspace address that names Central's chat belongs (Central's page, same params without the project), or null to stay. */
export function centralRedirect(params: URLSearchParams, managers: Parameters<typeof isCentralChat>[1]): string | null {
  if (!isCentralChat(params.get("chat"), managers) || WORKSPACE_ONLY.some((k) => params.has(k))) return null;
  return withParams({ path: "/central", params }, { root: undefined });
}

/** The Workspace header of a chat: Central's reads "Central" with no project before it (it belongs to none); others keep theirs. */
export const chatHeader = (central: boolean, title: string, project: string | undefined): { title: string; project: string | undefined } =>
  central ? { title: CENTRAL_NAME, project: undefined } : { title, project };

const PLACEHOLDER = words(
  { talk: `Talk to ${CENTRAL_NAME}…`, reply: (name: string) => `Reply to ${name}…`, fixed: "Central is one fixed agent across all projects, so there is no other agent to switch to" },
  { talk: `Bicara dengan ${CENTRAL_NAME}…`, reply: (name) => `Balas ${name}…`, fixed: "Central adalah satu agent tetap untuk semua proyek, jadi tidak ada agent lain untuk dipilih" },
);

/** The composer's placeholder in Central's chat, in English. */
export const CENTRAL_PLACEHOLDER = PLACEHOLDER("en").talk;

/** The composer's placeholder: Central's fixed one, else "Reply to <name>…". */
export const replyPlaceholder = (central: boolean, name: string): string => (central ? PLACEHOLDER().talk : PLACEHOLDER().reply(name));

/** Why Central's agent chip is fixed: Central is one agent across every project, not a project's manager or team. */
export const centralAgentHint = (): string => PLACEHOLDER().fixed;

/** Empty-state starters of Central's chat: the owner's cross-project questions. A click fills the composer, it never sends. */
export const CENTRAL_STARTERS = words(
  {
    summarise: { label: "Summarise all projects", prompt: "Summarise where every project stands right now: progress, blockers and what needs me." },
    focus: { label: "What should we focus on this week?", prompt: "Looking at every project, what should we focus on this week, and why?" },
    strategy: { label: "Let's think through a strategy", prompt: "Let's think through a strategy together. Ask me what I am aiming for first." },
  },
  {
    summarise: { label: "Rangkum semua proyek", prompt: "Rangkum posisi setiap proyek saat ini: kemajuan, yang terblokir, dan apa yang perlu saya lakukan." },
    focus: { label: "Apa fokus kita minggu ini?", prompt: "Lihat semua proyek: apa yang sebaiknya jadi fokus kita minggu ini, dan mengapa?" },
    strategy: { label: "Susun strategi bersama", prompt: "Mari susun strategi bersama. Tanyakan dulu apa yang ingin saya capai." },
  },
);

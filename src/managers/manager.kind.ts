/** The built-in agent name host managers (and the `manager` preset) run as. */
export const MANAGER_AGENT = "manager";
/** The agent the one Central manager runs as (T-854): a manager above the project managers, never a worker on a team. */
export const CENTRAL_AGENT = "central";

/** True when a session's main agent makes it a manager: the `manager` or `central` preset, or the installed `--main-agent`. */
export const isManagerAgent = (agent: string | null, mainAgent?: string): boolean =>
  agent !== null && (agent === MANAGER_AGENT || agent === CENTRAL_AGENT || (mainAgent !== undefined && agent === mainAgent));

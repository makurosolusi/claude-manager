/** The built-in agent name host managers (and the `manager` preset) run as. */
export const MANAGER_AGENT = "manager";

/** True when a session's main agent makes it a manager: the `manager` preset or the installed `--main-agent`. */
export const isManagerAgent = (agent: string | null, mainAgent?: string): boolean =>
  agent !== null && (agent === MANAGER_AGENT || (mainAgent !== undefined && agent === mainAgent));

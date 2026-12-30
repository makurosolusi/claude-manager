import { isDashboardCommand } from "../commands/dashboard.orphans.tick.ts";
import type { ReadyDeps } from "./setup.ready.deps.ts";

/**
 * The registered dashboards that really are dashboards. A killed one leaves its file behind and the system may give its
 * pid to another program, which must never be signalled or counted: every read of the registry goes through here.
 */
export const ourDashboards = (deps: Pick<ReadyDeps, "dashboards" | "alive" | "command">) =>
  deps.dashboards().filter((d) => deps.alive(d.pid) && isDashboardCommand(deps.command(d.pid)));

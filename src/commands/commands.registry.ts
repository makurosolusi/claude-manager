import { attachCommand } from "./attach.command.ts";
import { budgetCommand } from "./budget.command.ts";
import type { Command } from "./command.types.ts";
import { dashboardCommand } from "./dashboard.command.ts";
import { devicesCommand } from "./devices.command.ts";
import { doctorCommand } from "./doctor.command.ts";
import { hostCommand } from "./host.command.ts";
import { installCommand } from "./install.command.ts";
import { policyCommand } from "./policy.command.ts";
import { projectsCommand } from "./projects.command.ts";
import { rolesCommand } from "./roles.command.ts";
import { runCommand } from "./run.command.ts";
import { sessionsCommand } from "./sessions.command.ts";
import { sleepCommand } from "./sleep.command.ts";
import { statsCommand } from "./stats.command.ts";
import { syncCommand } from "./sync.command.ts";
import { tierCommand } from "./tier.command.ts";
import { triageCommand } from "./triage.command.ts";
import { uninstallCommand } from "./uninstall.command.ts";
import { updateCommand } from "./update.command.ts";
import { workersCommand } from "./workers.command.ts";

export const commands: Command[] = [
  installCommand,
  uninstallCommand,
  rolesCommand,
  tierCommand,
  policyCommand,
  sleepCommand,
  projectsCommand,
  sessionsCommand,
  syncCommand,
  statsCommand,
  dashboardCommand,
  devicesCommand,
  hostCommand,
  runCommand,
  attachCommand,
  workersCommand,
  budgetCommand,
  triageCommand,
  doctorCommand,
  updateCommand,
];

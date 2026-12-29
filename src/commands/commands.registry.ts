import { appCommand, groupCommands } from "./app.command.ts";
import { attachCommand } from "./attach.command.ts";
import { configCommand } from "./config.command.ts";
import { connectionCommand } from "./connections.command.ts";
import { openCommand } from "./open.command.ts";
import { showCommand } from "./show.command.ts";
import { driveCommand } from "./drive.command.ts";
import { speakCommand } from "./speak.command.ts";
import { usageCommand } from "./usage.command.ts";
import { browserCommand } from "./browser.command.ts";
import { brainCommand } from "./brain.command.ts";
import { budgetCommand } from "./budget.command.ts";
import type { Command } from "./command.types.ts";
import { dashboardCommand } from "./dashboard.command.ts";
import { decisionsCommand } from "./decisions.command.ts";
import { desktopCommand } from "./desktop.command.ts";
import { devicesCommand } from "./devices.command.ts";
import { evalCommand } from "./eval.command.ts";
import { doctorCommand } from "./doctor.command.ts";
import { grantCommand } from "./grant.command.ts";
import { guideCommand } from "./guide.command.ts";
import { exportCommand } from "./export.command.ts";
import { fireCommand, hireCommand } from "./hire.command.ts";
import { marketCommand } from "./market.command.ts";
import { housekeepCommand } from "./housekeep.command.ts";
import { hostCommand } from "./host.command.ts";
import { installCommand } from "./install.command.ts";
import { ordersCommand } from "./orders.command.ts";
import { policyCommand } from "./policy.command.ts";
import { projectsCommand } from "./projects.command.ts";
import { protectCommand } from "./protect.command.ts";
import { lessonsCommand } from "./lessons.command.ts";
import { rethinkCommand } from "./rethink.command.ts";
import { notesCommand } from "./notes.command.ts";
import { jobsCommand } from "./job.command.ts";
import { nodesCommand } from "../nodes/nodes.command.ts";
import { peersCommand } from "../peers/peers.command.ts";
import { remotesCommand } from "./remotes.command.ts";
import { feedbackCommand } from "../feedback/feedback.command.ts";
import { remindCommand } from "./remind.command.ts";
import { telegramCommand } from "./telegram.command.ts";
import { divisionsCommand } from "./divisions.command.ts";
import { rolesCommand } from "./roles.command.ts";
import { runCommand } from "./run.command.ts";
import { setupCommand } from "../setup/setup.command.ts";
import { serviceCommand } from "./service.command.ts";
import { secretCommand } from "./secret.command.ts";
import { sessionsCommand } from "./sessions.command.ts";
import { sleepCommand } from "./sleep.command.ts";
import { switchCommand } from "./switch.command.ts";
import { statsCommand } from "./stats.command.ts";
import { soundsCommand } from "./sounds.command.ts";
import { statuslineCommand } from "./statusline.command.ts";
import { storageCommand } from "./storage.command.ts";
import { syncCommand } from "./sync.command.ts";
import { tasksCommand } from "./tasks.command.ts";
import { superviseCommand } from "./supervise.command.ts";
import { testCommand } from "./test.command.ts";
import { tierCommand } from "./tier.command.ts";
import { toolsCommand } from "./tools.command.ts";
import { uninstallCommand } from "./uninstall.command.ts";
import { updateCommand } from "./update.command.ts";
import { verifyCommand } from "./verify.command.ts";
import { workersCommand } from "./workers.command.ts";
import { whatsnewCommand } from "./whatsnew.command.ts";

/** The `--help` sections, in order; every command is in exactly one. */
export const commandGroups: { title: string; commands: Command[] }[] = [
  { title: "Setup", commands: [installCommand, uninstallCommand, rolesCommand, hireCommand, fireCommand, exportCommand, marketCommand, divisionsCommand, tierCommand, connectionCommand, statuslineCommand, soundsCommand] },
  { title: "Permissions", commands: [protectCommand, policyCommand, ordersCommand, sleepCommand, decisionsCommand, grantCommand, secretCommand] },
  { title: "Managers", commands: [runCommand, attachCommand, switchCommand, workersCommand, verifyCommand, testCommand, superviseCommand, hostCommand, budgetCommand, devicesCommand, brainCommand, notesCommand, lessonsCommand, tasksCommand, rethinkCommand, remindCommand, jobsCommand, nodesCommand, peersCommand, remotesCommand, telegramCommand, browserCommand, desktopCommand, toolsCommand]},
  { title: "Feedback", commands: [feedbackCommand] },
  { title: "Analytics", commands: [evalCommand, dashboardCommand, serviceCommand, statsCommand, syncCommand, sessionsCommand, projectsCommand] },
  { title: "Maintenance", commands: [guideCommand, doctorCommand, updateCommand, whatsnewCommand, housekeepCommand, storageCommand, setupCommand] },
];

commandGroups.push({ title: "Control the app", commands: [appCommand, ...groupCommands, configCommand, usageCommand, openCommand, showCommand, driveCommand, speakCommand] });

export const commands: Command[] =commandGroups.flatMap((g) => g.commands);

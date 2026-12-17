/** Plain-text help shown next to the Remotes fields; each line states what the thing does, not how it is built. */
export const REMOTE_HELP = {
  attended: "Attended: a person works at that machine and answers its prompts, so they wait there. Unattended: nobody is there, so every prompt is denied at once and the manager decides itself or reports a blocker. Blockers and asks always reach this computer. If this computer has not checked in for a while (30 minutes by default, can be off), the node also notifies on its own machine.",
  mode: "Attended means a person at that machine answers its prompts. Unattended means nobody does: prompts are denied at once and its managers report blockers here instead of waiting. Blockers always reach this computer.",
  protocol: "The version of the talk between this computer and the remote. A mismatch means the two claude-manager releases differ too much to work together. Fix: upgrade claude-manager on both machines.",
  localPort: "Each remote gets its own stable port on this computer (5858, 5859, ...). Open its dashboard at http://<name>.localhost:<port>/ (or http://127.0.0.1:<port>/ in a browser that cannot open .localhost names, such as some Safari setups). You can change it when editing the remote.",
  signedIn: "Whether Claude is signed in on that machine. It cannot always be read over ssh, so Unknown means not checked, not signed out. Check on the machine itself.",
  markDone: "Marks the report as read and handled on this computer: it stops counting as new and stops its reminder here. Progress and done reports arrive already read, handled reports are deleted after 30 days, and this computer's manager is woken only for asks or threads it is part of. Nothing runs on the remote, and the remote keeps its own copy and its own notification.",
  sshAddress: "The host name or alias that ssh uses to reach the machine, for example a Host entry from ~/.ssh/config.",
} as const;

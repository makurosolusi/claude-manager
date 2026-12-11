import { isOurLink, linkDir } from "../install/live.link.ts";
import { sshFindsCli, sshShell } from "../install/ssh.path.ts";
import { agentCli } from "../policy/policy.cli.command.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

/** Doctor warning (never a failure) when agents get the absolute path because `claude-manager` is not on PATH. */
export function pathHint(cli: string = agentCli(), linked: boolean = isOurLink(), dir: string = linkDir()): DoctorCheck[] {
  if (cli === "claude-manager") return [];
  const fix = linked ? `Fix: add to your shell profile: export PATH="${dir}:$PATH"` : fixRun("claude-manager install");
  return [{ ok: "warn", label: `claude-manager is not on PATH for agents; they will use ${cli}. ${fix}` }];
}

/** "PATH for SSH commands": does `ssh host claude-manager` resolve under the login shell's non-interactive startup? Skipped when not linked or the shell is not zsh/bash. */
export function sshPathCheck(linked: boolean = isOurLink(), shell: string | undefined = process.env.SHELL, platform: string = process.platform): DoctorCheck[] {
  const sh = sshShell(shell, platform);
  if (!linked || !sh) return [];
  if (sh === "bash" && platform === "darwin") {
    return [{ ok: "warn", label: "PATH for SSH commands: macOS bash ignores ~/.bashrc for SSH commands, so `ssh <this mac> claude-manager ...` needs `bash -lc` or a zsh login shell. claude-manager's own node calls already handle this. Fix: switch the login shell to zsh (chsh -s /bin/zsh), which makes the ~/.zshenv block work" }];
  }
  const found = sshFindsCli(sh);
  const label = `PATH for SSH commands: `;
  if (found === "found") return [{ ok: true, label: `${label}${sh} finds claude-manager` }];
  if (found === "failed") return [{ ok: "warn", label: `${label}the ${sh} probe timed out or failed, so this could not be checked. Run: env -i HOME=$HOME SSH_CLIENT=x ${sh} -c 'command -v claude-manager'` }];
  return [{ ok: "warn", label: `${label}a non-interactive ${sh} does not find claude-manager, so ssh host 'claude-manager ...' fails. ${fixRun("claude-manager install")}` }];
}

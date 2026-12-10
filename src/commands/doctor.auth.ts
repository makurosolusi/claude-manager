import { authStatus, type StatusDeps } from "../claude/claude.auth.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

const SSH_NOTE = "This shell is an SSH session on macOS, where the login keychain is locked, so a login made at the Mac's screen is not visible here.";
const FIXES = `Fix: set a custom API on the Claude page (${fixRun("claude-manager dashboard")}), or run "claude setup-token" and export CLAUDE_CODE_OAUTH_TOKEN, or log in at the Mac's screen`;

export interface AuthCheckDeps extends StatusDeps { platform?: string; ssh?: boolean }

/** Whether Claude Code can sign in for this user, asked the way the host asks for a spawn (saved connection applied). Never prints a credential. */
export async function checkAuth(deps: AuthCheckDeps = {}): Promise<DoctorCheck> {
  const a = await authStatus(deps);
  const ssh = (deps.platform ?? process.platform) === "darwin" && (deps.ssh ?? !!process.env.SSH_CONNECTION);
  switch (a.state) {
    case "connection": return { ok: true, label: "sign-in: custom API from the Claude page" };
    case "signed-in": return { ok: true, label: `sign-in: account login${a.method ? ` (${a.method})` : ""}` };
    case "signed-out": return { ok: false, label: `sign-in: Claude Code is not logged in for this user, so managers will fail. ${ssh ? `${SSH_NOTE} ` : ""}${FIXES}` };
    case "missing": return { ok: "warn", label: `sign-in: not checked, claude CLI not found. ${fixRun("claude update")}` };
    default: return { ok: "warn", label: `sign-in: could not be checked (no answer from "claude auth status" within 10 s, or an unexpected exit). ${ssh ? `${SSH_NOTE} ` : ""}Fix: run "claude auth status" yourself to see why` };
  }
}

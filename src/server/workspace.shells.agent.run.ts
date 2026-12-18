import { maskText } from "../claude/secret.mask.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import { fail } from "./workspace.http.ts";
import { audit, HTTP, policyRefusal, type Who } from "./workspace.shells.agent.policy.ts";
import { COMMAND_MAX, NOTICE_TEXT_MAX } from "./workspace.shells.agent.ts";
import { RUN_TIMEOUT_DEFAULT_S, RUN_TIMEOUT_MAX_S, startRun, viewText, type RunHandle, type RunResult } from "./workspace.shells.run.ts";
import type { ShellInfo, ShellRegistry } from "./workspace.shells.ts";

// `terminal_run`: a command is a process of its own (workspace.shells.run.ts) whose output is appended to the agent's terminal, a
// read-only log the owner watches in its tab. Nothing is typed into any shell. One command runs at a time per terminal.

/** How long a call waits for the command; a longer one goes on in the background and its output is read with terminal_read. */
export const RUN_WAIT_MS = 8000; // below the 10 s a loopback API call is given (control.call.ts)
const ANSWER_CHARS = 8000;
/** Commands one manager may have running at once, over all its terminals. */
export const RUNS_PER_MANAGER_MAX = 2;
// eslint-disable-next-line no-control-regex -- matching control bytes is the point: C0 (but line break and tab), DEL and C1
const RUN_CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const enc = new TextEncoder();
const text = (v: unknown) => (typeof v === "string" ? v : undefined);

const label = (i: ShellInfo) => `${i.title} (${i.id})`;
const footer = (r: RunResult) =>
  r.timedOut ? "timed out and was stopped" : r.signal ? `stopped by ${r.signal}` : `exit ${r.exitCode}`;

export function makeRunner(registry: ShellRegistry, waitMs = RUN_WAIT_MS) {
  const running = new Map<string, { handle: RunHandle; by: string }>();
  // A terminal closed (its tab, or the dashboard stopping) takes its command with it, group and background children included, at once.
  registry.onClose((id) => running.get(id)?.handle.abort(true));

  /** Ends the command running in an agent terminal; false when none runs. */
  function stop(id: string): boolean {
    const r = running.get(id);
    r?.handle.abort();
    return !!r;
  }

  /** The answer for a finished run: its exit, and the end of its output with secrets masked. */
  const answer = (info: ShellInfo, r: RunResult) =>
    Response.json({ id: info.id, name: info.title, running: false, exitCode: r.exitCode, signal: r.signal, timedOut: r.timedOut, truncated: r.truncated, output: maskText(r.output.slice(-ANSWER_CHARS), { prose: true }).text });

  /** Judges `body.run` as one Bash command, then runs it in terminal `info` (an agent log; opened by the caller when needed). */
  async function run(who: Who, root: string, target: ShellInfo | null, open: () => ShellInfo | Response, body: Record<string, unknown>, snap: PolicySnapshot | null): Promise<Response> {
    const command = text(body.run);
    const secs = body.timeoutSec === undefined ? RUN_TIMEOUT_DEFAULT_S : Number(body.timeoutSec);
    const deny = (status: number, error: string) => {
      audit(who, root, "terminal_run", "deny", target ? label(target) : "(new)", command?.replace(/[^\x20-\x7e\n]/g, "?"));
      return fail(status, error);
    };
    if (!command?.trim()) return deny(HTTP.badRequest, "command must be a non-empty string");
    if (command.length > COMMAND_MAX || RUN_CONTROL_RE.test(command)) return deny(HTTP.badRequest, `command must be text of at most ${COMMAND_MAX} characters, with no control characters but line breaks and tabs`);
    if (!Number.isFinite(secs) || secs < 1 || secs > RUN_TIMEOUT_MAX_S) return deny(HTTP.badRequest, `timeoutSec must be 1 to ${RUN_TIMEOUT_MAX_S}`);
    const why = policyRefusal(command, root, who.id, snap);
    if (why) return deny(HTTP.forbidden, `refused by your rules: ${why} Nothing was run.`);
    if (target && running.has(target.id)) return deny(HTTP.conflict, `a command is still running in ${target.title}: read it with terminal_read, or stop it with terminal_interrupt`);
    if ([...running.values()].filter((r) => r.by === who.id).length >= RUNS_PER_MANAGER_MAX) {
      return deny(HTTP.conflict, `you already have ${RUNS_PER_MANAGER_MAX} commands running: wait for one, or stop it with terminal_interrupt`);
    }
    const info = target ?? open();
    if (info instanceof Response) return info;
    audit(who, root, "terminal_run", "allow", label(info), command);
    registry.announce(info.id, { kind: "agent-input", by: who.name, text: command.replace(/\s+/g, " ").trim().slice(0, NOTICE_TEXT_MAX), verb: "ran" });
    const put = (s: string) => registry.append(info.id, enc.encode(s));
    put(`\x1b[1m$ ${viewText(command).replace(/\n/g, "\r\n> ")}\x1b[0m\r\n`); // the header is output like any other: nothing the command says can redraw it
    const handle = startRun({ command, cwd: root, timeoutMs: secs * 1000, onText: put });
    running.set(info.id, { handle, by: who.id });
    const finished = handle.done.then((r) => {
      running.delete(info.id);
      put(`\x1b[2m[${footer(r)}]\x1b[0m\r\n`);
      return r;
    });
    const first = await Promise.race([finished, Bun.sleep(waitMs).then(() => null)]);
    return first ? answer(info, first) : Response.json({ id: info.id, name: info.title, running: true, exitCode: null, note: "still running; read the output with terminal_read, stop it with terminal_interrupt" });
  }

  return { run, stop, busy: (id: string) => running.has(id) };
}

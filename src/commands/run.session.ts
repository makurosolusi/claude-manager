import type { Approval } from "../host/approvals.ts";
import type { UiEvent } from "../host/chat.events.ts";
import { hostCall, hostSubscribe } from "../host/host.client.ts";
import { callerOf } from "../control/control.caller.ts";
import type { HostEvent, HostResult } from "../host/host.types.ts";

/** A second Ctrl-C within this window detaches instead of interrupting. */
export const DOUBLE_SIGINT_MS = 2000;
/** Exit reasons that mean the manager died on its own, so `run` exits 1; owner stops, reaps and restarts are normal ends. */
const FAILED_EXITS = new Set<string>(["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"]);
const SUMMARY_MAX = 80;
const SUMMARY_KEYS = ["command", "file_path", "path", "url", "pattern", "description"];

/** Everything `attachSession` touches outside the host socket, so tests can drive it without a terminal. */
export interface RunIO {
  /** stdout is a terminal: tool-call one-liners are shown (dim, on stderr). */
  tty: boolean;
  /** stdin and stdout are terminals: approvals can be asked here. */
  canAsk: boolean;
  out(text: string): void;
  err(text: string): void;
  ask(question: string): Promise<string>;
  /** Follow-up message lines; `onEnd` fires at EOF (Ctrl-D or a closed pipe). */
  onLine(fn: (line: string) => void, onEnd: () => void): void;
  onSigint(fn: () => void): void;
  close?(): void;
}

/** One line describing a tool input: its command, path or url, else the JSON, cut to a short length. */
export function summarize(input: unknown): string {
  const rec = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const key = SUMMARY_KEYS.find((k) => typeof rec[k] === "string");
  const text = key ? String(rec[key]) : JSON.stringify(input ?? {});
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > SUMMARY_MAX ? `${one.slice(0, SUMMARY_MAX)}…` : one;
}

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Streams one manager to the terminal until detach, exit or host loss. Resolves with the exit code:
 * 0 for a detach (the manager keeps running in the host), a normal exit or a suspend after EOF; 1 when the manager crashed,
 * the host is lost or the id is unknown.
 */
export async function attachSession(id: string, io: RunIO, opts: { prompt?: string; busy?: boolean } = {}): Promise<number> {
  let status: HostResult<"status">;
  try {
    status = await hostCall<HostResult<"status">>({ verb: "status", args: { managerId: id } });
  } catch (err) {
    io.err(`cannot attach to manager ${id}: ${errText(err)}\n`);
    return 1;
  }
  return new Promise<number>((resolve) => {
    let busy = opts.busy ?? false;
    let eof = false;
    let ended = false;
    let lineOpen = false;
    let lastSigint = 0;
    let unsubscribe = () => {};
    let queue: Promise<void> = Promise.resolve();
    const streamed = new Set<string>();
    const asked = new Set<string>();

    const report = (what: string) => (err: unknown) => io.err(`${what}: ${errText(err)}\n`);
    const out = (text: string) => {
      io.out(text);
      lineOpen = !text.endsWith("\n");
    };
    const closeLine = () => lineOpen && out("\n");
    const finish = (code: number, line?: string) => {
      if (ended) return;
      ended = true;
      unsubscribe();
      closeLine();
      if (line) io.out(`${line}\n`);
      resolve(code);
    };
    const detach = () => finish(0, `detached; reattach with claude-manager run --attach ${id}`);
    const send = (text: string) => {
      busy = true;
      hostCall({ verb: "send", args: { managerId: id, text, uuid: crypto.randomUUID(), owner: !callerOf().agent } }).catch(report("send failed"));
    };

    async function answer(a: Approval): Promise<void> {
      io.err(`approval: ${a.tool} ${summarize(a.input)}\n`);
      if (!io.canAsk) return io.err("  waiting in the dashboard\n");
      const reply = (await io.ask("allow? [y/N] ")).trim().toLowerCase();
      if (ended) return;
      const decision = reply === "y" || reply === "yes" ? "allow" : "deny";
      await hostCall({ verb: "approval.answer", args: { approvalId: a.id, decision, by: "cli" } }).catch(report("approval answer failed"));
    }
    const enqueue = (a: Approval) => {
      if (a.status !== "pending" || asked.has(a.id)) return;
      asked.add(a.id);
      queue = queue.then(() => (ended ? undefined : answer(a)));
    };

    function show(e: UiEvent): void {
      if (e.type === "delta" && e.kind === "text") {
        streamed.add(e.msgId);
        out(e.text);
      } else if (e.type === "message") {
        if (e.text && !streamed.has(e.msgId)) out(`${e.text}\n`);
        if (io.tty && e.toolUses.length) closeLine();
        if (io.tty) for (const t of e.toolUses) io.err(dim(`· ${t.name} ${summarize(t.input)}`) + "\n");
      } else if (e.type === "turn_end") {
        busy = false;
        closeLine();
        if (eof) detach();
      } else if (e.type === "notice") io.err(`${e.text}\n`);
      else if (e.type === "denied") io.err(`denied by policy: ${e.tool}\n`);
    }

    function onEvent(ev: HostEvent): void {
      if (ended) return;
      if (ev.type === "snapshot") for (const e of ev.events) show(e as UiEvent);
      else if (ev.type === "ev") show(ev.ev as UiEvent);
      else if (ev.type === "approval") enqueue(ev.approval as Approval);
      else if (ev.type === "resolved" && ev.by !== "cli") io.err(`approval ${ev.decision} by ${ev.by}\n`);
      else if (ev.type === "status" && ev.status === "exited") {
        const exit = ev.manager.exit;
        const why = `${exit?.reason ?? "unknown"}${exit?.detail ? `: ${exit.detail}` : ""}`;
        finish(exit && FAILED_EXITS.has(exit.reason) ? 1 : 0, `manager exited (${why})`);
      } else if (ev.type === "status" && ev.status === "suspended" && eof) {
        // After EOF there is no turn_end to wait for once the manager is suspended (owner stop or reap).
        finish(0, `manager suspended; resume with claude-manager run --attach ${id}`);
      }
    }

    unsubscribe = hostSubscribe(id, onEvent, {
      onError: (err) => (io.err(`host: ${err.message}\n`), finish(1)),
      onClose: () => finish(1, "host closed the connection"),
    });
    status.approvals.forEach(enqueue);
    io.onSigint(() => {
      const now = Date.now();
      if (now - lastSigint < DOUBLE_SIGINT_MS) return detach();
      lastSigint = now;
      io.err("interrupting the turn (Ctrl-C again within 2 s detaches)\n");
      hostCall({ verb: "interrupt", args: { managerId: id } }).catch(report("interrupt failed"));
    });
    io.onLine((line) => line.trim() && send(line.trim()), () => {
      eof = true;
      if (!busy) detach();
    });
    if (opts.prompt) send(opts.prompt);
  });
}

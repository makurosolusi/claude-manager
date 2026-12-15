import { useState } from "react";
import { ShownOnce, APPLY_RESTART } from "@/components/feedback.guide.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { enrollMissing, enrollRemote, ENROLL_FALLBACK, failureText, setRemoteRole, type ApplyAnswer, type DeviceRole, type FeedbackView } from "@/lib/feedback.client.ts";
import { plural } from "@/lib/format.ts";

// Settings › Feedback › Devices: this computer's role, and for each remote a role switch (Admin or Reporter) that any
// dashboard can change at any time, after a small inline confirm. An admin computer can also enroll a remote that has no
// token: that sends the remote's waiting reports under the remote's own device name. No token is ever shown here; only an
// env line from an old server's fallback is shown, once.

const BTN = "max-sm:min-h-11";
const ROLES: { role: DeviceRole; label: string }[] = [{ role: "admin", label: "Admin" }, { role: "reporter", label: "Reporter" }];

export type Note = { tone: "success" | "danger" | "warning"; text: string } | null;
export interface RowState { ask: DeviceRole | null; busy: boolean; note: Note; line: string | null }

/** The question before a role changes, in both directions. */
export const confirmText = (role: DeviceRole, node: string): string =>
  role === "admin"
    ? `Send the admin token to ${node}?`
    : `Remove the admin token from ${node}? If it is the only computer holding it, you lose admin until you set it again.`;

/** What a role change or an enroll did on one remote, in words: a failed push must read as failed, not saved. */
export function answerNote(done: ApplyAnswer, node: string, what: "role" | "enroll"): Note {
  const r = done.results.find((x) => x.node === node) ?? done.results[0];
  if (!r) return { tone: "danger", text: `No answer from ${node}. Try again.` };
  if (!r.ok && /enroll-unsupported|too old to enroll/.test(r.reason ?? "")) return { tone: "warning", text: ENROLL_FALLBACK };
  if (!r.ok) return { tone: "danger", text: `Not done on ${node}: ${r.reason ?? "no answer"}. ${what === "role" ? "The role is saved here, but not applied there." : "Nothing was changed there."}` };
  const queue = r.sent ? ` ${plural(r.sent, "waiting report")} sent.` : "";
  const left = r.waiting ? ` ${plural(r.waiting, "report")} still waiting.` : "";
  const old = done.line ? " This server can't enroll computers yet: add the line below to its env." : "";
  return { tone: r.waiting || old ? "warning" : "success", text: `${what === "role" ? "Role applied" : "Enrolled"} on ${node}.${queue}${left}${old}` };
}

/** The Admin / Reporter switch of one device; `role` null means this dashboard never set one. */
export function RoleSwitch({ name, role, disabled, onPick }: { name: string; role: DeviceRole | null; disabled: boolean; onPick: (role: DeviceRole) => void }) {
  return (
    <div role="group" aria-label={`Role of ${name}`} className="inline-flex gap-1">
      {ROLES.map((r) => (
        <Button key={r.role} type="button" size="sm" variant={role === r.role ? "default" : "outline"} className={BTN} aria-pressed={role === r.role} disabled={disabled} onClick={() => onPick(r.role)}>{r.label}</Button>
      ))}
    </div>
  );
}

/** One remote's row, drawn from its state: name, switch, Enroll, the inline confirm, and the last answer. */
export function RemoteRowView({ remote, role, canEnroll, disabled, state, on }: {
  remote: FeedbackView["remotes"][number]; role: DeviceRole | null; canEnroll: boolean; disabled: boolean; state: RowState;
  on: { pick: (r: DeviceRole) => void; yes: () => void; no: () => void; enroll: () => void; closeNote: () => void; hideLine: () => void };
}) {
  const off = disabled || state.busy;
  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="min-w-24 font-medium">{remote.name}</span>
        <RoleSwitch name={remote.name} role={role} disabled={off || state.ask !== null} onPick={on.pick} />
        {canEnroll && !remote.hasToken && <Button type="button" size="sm" className={BTN} disabled={off} onClick={on.enroll}>{state.busy ? "Working…" : "Enroll (sends its waiting reports)"}</Button>}
      </div>
      {state.ask && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg p-3 text-tone-warning-fg sm:flex-row sm:items-center">
          <p className="flex-1">{confirmText(state.ask, remote.name)}</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" className={BTN} disabled={off} onClick={on.yes}>{state.ask === "admin" ? "Send it" : "Remove it"}</Button>
            <Button type="button" size="sm" variant="outline" className={BTN} disabled={off} onClick={on.no}>Cancel</Button>
          </div>
        </div>
      )}
      {state.note && <NoticeBar tone={state.note.tone} onClose={on.closeNote} autoDismissMs={0}>{state.note.text}</NoticeBar>}
      {state.line && <ShownOnce restart={APPLY_RESTART} onHide={on.hideLine} lines={[{ line: state.line, label: "Copy the new device tokens line" }]} />}
    </li>
  );
}

/** One remote with its behavior: confirm, call the API, show what the answer says. */
function RemoteRow({ remote, canEnroll, disabled, onChanged }: { remote: FeedbackView["remotes"][number]; canEnroll: boolean; disabled: boolean; onChanged: () => void }) {
  const [role, setRole] = useState<DeviceRole | null>(remote.role);
  const [state, setState] = useState<RowState>({ ask: null, busy: false, note: null, line: null });
  const patch = (p: Partial<RowState>) => setState((s) => ({ ...s, ...p }));
  async function run(task: () => Promise<{ note: Note; line: string | null }>) {
    patch({ ask: null, busy: true, note: null, line: null });
    try {
      const { note, line } = await task();
      patch({ busy: false, note, line });
      onChanged();
    } catch (err) {
      patch({ busy: false, note: { tone: "danger", text: enrollMissing(err) ? ENROLL_FALLBACK : failureText(err) } });
    }
  }
  const change = (next: DeviceRole) => run(async () => {
    const done = await setRemoteRole(remote.name, next);
    setRole(done.role);
    return { note: answerNote(done, remote.name, "role"), line: done.line };
  });
  const enroll = () => run(async () => {
    const done = await enrollRemote(remote.name);
    return { note: answerNote(done, remote.name, "enroll"), line: done.line };
  });
  return (
    <RemoteRowView remote={remote} role={role} canEnroll={canEnroll} disabled={disabled} state={state}
      on={{ pick: (r) => patch({ ask: r, note: null }), yes: () => state.ask && change(state.ask), no: () => patch({ ask: null }), enroll, closeNote: () => patch({ note: null }), hideLine: () => patch({ line: null }) }} />
  );
}

/** This computer's role and the role switch of every remote. */
export function FeedbackDevices({ view, disabled, onChanged }: { view: FeedbackView; disabled: boolean; onChanged: () => void }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>This computer is {view.admin.set ? "an Admin: it reads the inbox and can enroll remotes." : "a Reporter: it only sends reports."}</p>
      {view.remotes.length > 0 && (
        <ul className="flex flex-col gap-3" aria-label="Remote roles">
          {view.remotes.map((r) => <RemoteRow key={r.name} remote={r} canEnroll={view.admin.set} disabled={disabled} onChanged={onChanged} />)}
        </ul>
      )}
    </div>
  );
}

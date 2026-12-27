import { useEffect, useId, useState, type ReactNode } from "react";
import { Bot, Check, ChevronDown, Cpu, Gauge, ShieldCheck, type LucideIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ManagerModelPicker } from "@/components/manager.model.picker.tsx";
import { ComposerEntry, openParked, ParkedPopover } from "@/components/workspace.composer.menu.tsx";
import { closeMenu } from "@/components/workspace.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { getDivisionChoices } from "@/lib/managers.client.ts";
import { modeShown, useChatDefaults } from "@/lib/workspace.defaults.ts";
import { effortChoices, effortLabel, effortWords } from "@/lib/workspace.effort.ts";
import type { EffortLevel } from "@/lib/smart.client.ts";
import { MODES, modeLabel, modelShort, notASandbox, optionsWords, STILL_GUARDED, type AgentKey } from "@/lib/workspace.model.ts";
import { taskModeConfirm, taskModeHint, taskModeLabel } from "@/lib/workspace.task.mode.ts";
import type { PermissionMode } from "@/lib/workspace.client.ts";
import { words } from "../../lang/lang.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { useShortWindow } from "@/lib/short.window.ts";

const BUTTON = "inline-flex h-8 min-w-0 max-w-full items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 max-sm:min-w-11";
const ITEM = "flex min-h-11 w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";
const PROTECTION_HREF = "#/policy";
const SAY = words(
  {
    guardTitle: "Still guarded in \"Don't ask\"", defaultOf: (what: string) => `${what} (default)`, default: "(default)",
    manager: "Manager", managerHint: "Plans the work and hands it to helpers", teamHint: "A team you hired", plain: "Plain Claude", plainHint: "One Claude, no team", team: "Team",
    options: "Options", all: (list: string) => `Options: ${list}`, role: "Role", model: "Model", mode: "Mode", fixed: (role: string, reason: string) => `Role: ${role}. ${reason}.`,
    chooseRole: "Choose who answers", chooseModel: "Choose a model", chooseMode: "Choose how much Claude asks", now: (name: string) => `Now: ${name}`, outside: "Set outside the dashboard",
    protection: "Open Protection", newWith: (name: string | undefined) => `Start a new chat with ${name ?? "this agent"}?`, newBody: "This chat stays in Recents. The new chat starts empty.", start: "Start new chat",
    askTask: "Switch to \"Don't ask\" for this task?", askChat: "Switch to \"Don't ask\"?", warn: "Claude will run commands and change files without asking, and approval cards stop showing.",
    guarded: "Still guarded:", turnOff: "Your Claude Code settings can turn this mode off.", confirm: "Switch",
  },
  {
    guardTitle: "Yang tetap dijaga saat \"Tanpa bertanya\"", defaultOf: (what) => `${what} (bawaan)`, default: "(bawaan)",
    manager: "Manager", managerHint: "Merencanakan pekerjaan dan menyerahkannya ke helper", teamHint: "Tim yang Anda rekrut", plain: "Claude biasa", plainHint: "Satu Claude, tanpa tim", team: "Tim",
    options: "Opsi", all: (list) => `Opsi: ${list}`, role: "Peran", model: "Model", mode: "Mode", fixed: (role, reason) => `Peran: ${role}. ${reason}.`,
    chooseRole: "Pilih siapa yang menjawab", chooseModel: "Pilih model", chooseMode: "Pilih seberapa sering Claude bertanya", now: (name) => `Sekarang: ${name}`, outside: "Diatur di luar dashboard",
    protection: "Buka Protection", newWith: (name) => `Mulai chat baru dengan ${name ?? "agent ini"}?`, newBody: "Chat ini tetap ada di Terbaru. Chat baru dimulai kosong.", start: "Mulai chat baru",
    askTask: "Ganti ke \"Tanpa bertanya\" untuk tugas ini?", askChat: "Ganti ke \"Tanpa bertanya\"?", warn: "Claude akan menjalankan perintah dan mengubah file tanpa bertanya, dan kartu persetujuan tidak muncul lagi.",
    guarded: "Tetap dijaga:", turnOff: "Pengaturan Claude Code Anda bisa mematikan mode ini.", confirm: "Ganti",
  },
);

/** Option row of a radio menu: label, hint and a check on the chosen one. */
function Option({ on, label, tag, hint, onPick, disabled }: { on: boolean; label: string; /** Small, after the label. */ tag?: string; hint: string; onPick: (e: { currentTarget: Element }) => void; disabled?: boolean }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={on} disabled={disabled} className={ITEM} onClick={onPick}>
      <span className="flex w-full items-center gap-2"><span className="flex-1">{label}{tag ? <span className="text-xs text-muted-foreground"> {tag}</span> : null}</span>{on && <Check aria-hidden className="size-4" />}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </button>
  );
}

/** Who answers. `confirm`: the chat already has messages, so switching starts a new chat and asks first. `fixed`: an agent that cannot change (Central), with why. */
type Role = { value: AgentKey; cwd: string | undefined; confirm: boolean; onPick: (key: AgentKey) => void } | { fixed: string; reason: string };
/** `picked`: the owner's pick; `name`: the model it really runs on, as far as known. */
interface Model { picked: string | undefined; name: string | undefined; busy: boolean; onPick: (model: string | null) => void }
/** `picked`: the owner's level; `now`: the one Claude Code really uses, as far as known. */
interface Effort { picked: string | undefined; now: string | undefined; busy: boolean; onPick: (level: EffortLevel | null) => void }
/** `shown`: the mode that applies; `running`: what this chat itself said or was told, null for a mere default; `usual`: the default. */
interface Mode { shown: string | null; isDefault: boolean; running: string | null; usual: string | null; onPick: (mode: PermissionMode) => void; /** "Don't ask" for one task: whether it is on, and the mode after it. Left out where the chat never asks anyway. */ task?: { on: boolean; back: string | null; onPick: () => void } }

/** "Don't ask" needs a yes, unless the chat already runs in it. Showing it as the default is not a yes. */
export const needsYes = (next: PermissionMode, running: string | null): boolean => next === "bypassPermissions" && running !== next;

/** The roles to pick from: the manager, the hired divisions, and plain Claude (last: only by choice). */
function useRoles(cwd: string | undefined, on: boolean): { key: AgentKey; label: string; hint: string }[] {
  const [divisions, setDivisions] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    getDivisionChoices(cwd).then((d) => alive && setDivisions(d.divisions), (e: unknown) => console.warn(`divisions unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, [cwd, on]);
  const t = SAY();
  return [
    { key: "manager", label: t.manager, hint: t.managerHint },
    ...divisions.map((d) => ({ key: `division:${d.id}` as AgentKey, label: d.name, hint: t.teamHint })),
    { key: "claude", label: t.plain, hint: t.plainHint },
  ];
}

const Guarded = () => <ul className="list-disc space-y-1 pl-4">{STILL_GUARDED.map((g) => <li key={g}>{g}</li>)}</ul>;

/** One of the three buttons: its value in words, everything in its name; a click opens its panel. `under`: a panel that opens from inside that one. */
function OptionButton({ id, option, icon: Icon, name, short, state, panel, children, under }: { id?: string; /** Its name for `openOption`. */ option?: string; icon: LucideIcon; name: string; short: ReactNode; state: string; panel: string; children: ReactNode; under?: ReactNode }) {
  return (
    <span className="relative inline-flex min-w-0 [&>span]:min-w-0">
      <Popover label={panel} trigger={(p) => (
        <Tooltip side="top" content={`${name}: ${state}`} suppressed={p["aria-expanded"]}>
          <button type="button" id={id} data-chat-option={option} aria-haspopup="menu" aria-label={`${name}: ${state}`} {...p} className={BUTTON}>
            <Icon aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{short}</span><ChevronDown aria-hidden className="size-3 shrink-0 opacity-60" />
          </button>
        </Tooltip>
      )}>{children}</Popover>
      {under}
    </span>
  );
}

/** Who answers, the model, the effort and the mode: a button each. On a phone (`one`) a single Options button that writes the ones that matter and has all of them in its menu. */
export function ChatOptionsView({ role, model, effort, mode, one = false }: { role: Role | null; model: Model; effort?: Effort; mode: Mode; one?: boolean }) {
  const id = useId();
  const [to, setTo] = useState<AgentKey | null>(null);
  const [asking, setAsking] = useState<"chat" | "task" | null>(null);
  const pickable = role && "value" in role ? role : null;
  const roles = useRoles(pickable?.cwd, !!pickable);
  // A team not listed yet (still loading) is never shown as plain Claude.
  const t = SAY();
  const usualTag = (what: string, isDefault: boolean) => (isDefault ? t.defaultOf(what) : what);
  const roleName = !role ? "" : "fixed" in role ? role.fixed : roles.find((r) => r.key === role.value)?.label ?? t.team;
  const modelName = usualTag(modelShort(model.name), !model.picked && !!model.name);
  const lent = mode.task?.on === true;
  const modeName = lent ? taskModeLabel() : usualTag(modeLabel(mode.shown), mode.isDefault);
  const shown = { role: roleName, usualRole: !pickable || pickable.value === "manager", model: model.name, mode: lent ? taskModeLabel() : mode.shown };
  // There the mode's whole name matters more than the model's, so the model's goes.
  const words = optionsWords(shown.mode ? { ...shown, model: undefined } : shown);
  const effortText = effortWords();
  // What really runs, which `/effort` in the chat can set apart from his pick; a pick on its way comes first.
  const level = effort && (effort.busy ? effort.picked ?? effort.now : effort.now ?? effort.picked);
  const effortName = usualTag(effortLabel(level), !effort?.picked && !!level);
  // On the phone's button a level stands only when he picked one; Auto is the usual case.
  const effortPicked = effort?.picked && effortLabel(level);
  const all = t.all([roleName, modelName, effort && `${effortText.name}: ${effortPicked || effortLabel(undefined)}`, modeName].filter(Boolean).join(", "));
  // On a short window the Ask/Do switch shares the line of the phone's button: under 22rem of box it has room for one thing whole.
  const tight = useShortWindow();
  const plain = pickable?.value === "claude";
  // "Plain Claude" is cut off in a narrow box; the button's name still says it whole.
  const roleShown = plain
    ? <><span className="@max-[26rem]/box:hidden">{roleName}</span><span className="hidden @max-[26rem]/box:inline">Claude</span></>
    : roleName;
  const pickRole = (key: AgentKey) => (key === pickable?.value ? undefined : pickable?.confirm ? setTo(key) : pickable?.onPick(key));
  const pickMode = (m: PermissionMode) => (needsYes(m, lent ? null : mode.running) ? setAsking("chat") : mode.onPick(m));
  const rolePanel = pickable && (
    <div role="menu" aria-label={t.role}>
      {roles.map((r) => <Option key={r.key} on={r.key === pickable.value} label={r.label} hint={r.hint} onPick={(e) => closeMenu(e, () => pickRole(r.key))} />)}
    </div>
  );
  const modelPanel = (
    <div role="menu" aria-label={t.model}>
      {model.name && <p className="px-3 pt-2 pb-1 font-mono text-xs break-all text-muted-foreground">{t.now(model.name)}</p>}
      <ManagerModelPicker manager={{ model: model.picked, mode: "chat" }} busy={model.busy} itemClass={ITEM} onPick={(m, e) => closeMenu(e, () => model.onPick(m))} />
    </div>
  );
  const effortPanel = effort && (
    <div role="menu" aria-label={effortText.name} className="w-72 max-w-full">
      <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground">{effortText.name}</p>
      {effortChoices(effort.picked ? undefined : effort.now).map((c) => <Option key={c.value ?? "auto"} on={(effort.picked ?? null) === c.value} label={c.label} hint={c.hint} disabled={effort.busy} onPick={(e) => closeMenu(e, () => effort.onPick(c.value))} />)}
    </div>
  );
  const modePanel = (
    <div role="menu" aria-label={t.mode} className="w-80 max-w-full">
      {mode.shown && !MODES.some((m) => m.value === mode.shown) && <Option on label={modeLabel(mode.shown)} hint={t.outside} onPick={() => {}} disabled />}
      {MODES.map((m) => <Option key={m.value} on={!lent && mode.shown === m.value} label={m.label} tag={mode.usual === m.value ? t.default : undefined} hint={m.hint} onPick={(e) => closeMenu(e, () => pickMode(m.value))} />)}
      {mode.task && <Option on={lent} label={taskModeLabel()} hint={taskModeHint(mode.task.back)} onPick={(e) => closeMenu(e, () => { if (!lent) setAsking("task"); })} />}
      <div className="border-t py-1"><ComposerEntry icon={ShieldCheck} name={t.guardTitle} popup="dialog" onSelect={() => openParked(`${id}-guard`)} /></div>
    </div>
  );
  const guard = (
    <ParkedPopover id={`${id}-guard`} anchor={id} label={t.guardTitle}>
      <div className="w-80 max-w-full space-y-2 p-3 text-xs text-muted-foreground">
        <p className="text-sm font-medium text-foreground">{t.guardTitle}</p>
        <Guarded />
        <p>{notASandbox()}</p>
        <a href={PROTECTION_HREF} className="inline-flex items-center underline max-sm:min-h-11">{t.protection}</a>
      </div>
    </ParkedPopover>
  );
  return (
    <span className="relative inline-flex max-w-full min-w-0 [&>span]:min-w-0">
      {one ? (
        <>
          <Popover label={t.options} trigger={(p) => (
            <Tooltip side="top" content={all} suppressed={p["aria-expanded"]}>
              <button type="button" id={id} aria-haspopup="menu" aria-label={all} {...p} className={tight ? `${BUTTON} @max-[22rem]/box:px-1` : BUTTON}>
                {words.role && <span className={`min-w-6 truncate${tight ? (plain ? " @max-[22rem]/box:hidden" : " @max-[22rem]/box:max-w-full @max-[22rem]/box:flex-none") : ""}`}>{plain ? roleShown : words.role} ·</span>}
                {/* Gives up its room before anything else does: the mode is read whole. */}
                {effortPicked && <span className="min-w-0 shrink-[999] truncate">{effortPicked} ·</span>}
                <span className={`${words.role ? "max-w-full flex-none truncate" : "truncate"}${tight && words.role && !plain ? " @max-[22rem]/box:min-w-0 @max-[22rem]/box:flex-initial" : ""}`}>{words.state}</span>
                <ChevronDown aria-hidden className={`size-3 shrink-0 opacity-60${tight ? " @max-[22rem]/box:hidden" : ""}`} />
              </button>
            </Tooltip>
          )}>
            <div role="menu" aria-label={t.options} className="w-72 max-w-full py-1">
              {pickable && <ComposerEntry icon={Bot} name={t.role} state={roleName} popup="dialog" onSelect={() => openParked(`${id}-role`)} />}
              <ComposerEntry icon={Cpu} name={t.model} state={modelName} popup="dialog" onSelect={() => openParked(`${id}-model`)} />
              {effort && <ComposerEntry icon={Gauge} name={effortText.name} state={effortName} popup="dialog" onSelect={() => openParked(`${id}-effort`)} />}
              <ComposerEntry icon={ShieldCheck} name={t.mode} state={modeName} popup="dialog" onSelect={() => openParked(`${id}-mode`)} />
              {role && "fixed" in role && <p role="note" className="border-t px-3 pt-2 pb-1 text-xs text-muted-foreground">{t.fixed(role.fixed, role.reason)}</p>}
            </div>
          </Popover>
          {rolePanel && <ParkedPopover id={`${id}-role`} anchor={id} label={t.chooseRole}>{rolePanel}</ParkedPopover>}
          <ParkedPopover id={`${id}-model`} option="model" anchor={id} label={t.chooseModel}>{modelPanel}</ParkedPopover>
          {effortPanel && <ParkedPopover id={`${id}-effort`} option="effort" anchor={id} label={effortText.choose}>{effortPanel}</ParkedPopover>}
          <ParkedPopover id={`${id}-mode`} option="mode" anchor={id} label={t.chooseMode}>{modePanel}</ParkedPopover>
          {guard}
        </>
      ) : (
        <>
          {rolePanel && <OptionButton icon={Bot} name={t.role} short={roleShown} state={roleName} panel={t.chooseRole}>{rolePanel}</OptionButton>}
          {role && "fixed" in role && (
            <span role="note" aria-label={t.fixed(role.fixed, role.reason)} title={role.reason} className="inline-flex h-8 min-w-0 items-center gap-1 px-2 text-[13px] text-muted-foreground"><Bot aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{role.fixed}</span></span>
          )}
          <OptionButton option="model" icon={Cpu} name={t.model} short={modelShort(model.name)} state={modelName} panel={t.chooseModel}>{modelPanel}</OptionButton>
          {effort && <OptionButton option="effort" icon={Gauge} name={effortText.name} short={<><span className="@max-[34rem]/box:hidden">{effortText.name}: </span>{effortLabel(level)}</>} state={effortName} panel={effortText.choose}>{effortPanel}</OptionButton>}
          <OptionButton id={id} option="mode" icon={ShieldCheck} name={t.mode} short={lent ? taskModeLabel() : modeLabel(mode.shown)} state={modeName} panel={t.chooseMode} under={guard}>{modePanel}</OptionButton>
        </>
      )}
      <ConfirmDialog
        open={to !== null}
        title={t.newWith(roles.find((r) => r.key === to)?.label)}
        body={t.newBody}
        confirmLabel={t.start}
        onConfirm={() => { const k = to; setTo(null); if (k) pickable?.onPick(k); }}
        onCancel={() => setTo(null)}
      />
      <ConfirmDialog
        open={asking !== null}
        destructive
        title={asking === "task" ? t.askTask : t.askChat}
        body={<div className="space-y-2"><p>{t.warn}</p>{asking === "task" && <p>{taskModeConfirm()}</p>}<p>{t.guarded}</p><Guarded /><p>{notASandbox()} {t.turnOff}</p></div>}
        confirmLabel={t.confirm}
        onConfirm={() => { setAsking(null); if (asking === "task") mode.task?.onPick(); else mode.onPick("bypassPermissions"); }}
        onCancel={() => setAsking(null)}
      />
    </span>
  );
}

interface ChatOptionsProps {
  role: Role | null;
  /** The Claude Code agent this chat runs as and its folder: where the defaults come from. Null while it is being worked out. */
  agent: string | null;
  cwd: string | undefined;
  /** `running`: the model the chat last said it runs on. */
  model: Pick<Model, "picked" | "busy" | "onPick"> & { running?: string };
  effort: Effort;
  /** `changed`, `running`, `picked`, `live`: see `modeShown`. */
  mode: Pick<Mode, "onPick"> & { changed: string | null; running: string | null; picked: string | undefined; live: boolean; /** "Don't ask" for one task; `back`: the mode after it, when it is on. */ task: { on: boolean; back?: string; onPick: () => void } };
}

/** The options with the defaults of this chat filled in. */
export function ChatOptions({ role, agent, cwd, model, effort, mode }: ChatOptionsProps) {
  const phone = usePhone();
  const usual = useChatDefaults(cwd, agent);
  // The last answer still names the model he just un-picked; it says nothing about the default until the next one.
  const [left, setLeft] = useState<string>();
  const running = model.running === left ? undefined : model.running;
  const name = model.picked ?? (mode.live ? running ?? usual.model : usual.model ?? running);
  const now = modeShown({ ...mode, usual: usual.mode });
  const { on, onPick } = mode.task;
  // While it is on, a mode he stored or one the CLI reports changes nothing about what is shown.
  const task = on ? { on, back: mode.task.back ?? null, onPick } : now.shown === "bypassPermissions" ? undefined : { on, back: now.shown, onPick };
  return (
    <ChatOptionsView
      one={phone}
      role={role}
      model={{ picked: model.picked, name, busy: model.busy, onPick: (m) => { if (m === null) setLeft(model.running); model.onPick(m); } }}
      effort={effort}
      mode={{ ...now, running: mode.changed ?? mode.running, usual: usual.mode, onPick: mode.onPick, task }}
    />
  );
}

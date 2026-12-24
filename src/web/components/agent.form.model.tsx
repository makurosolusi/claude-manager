import { useId, type ReactNode } from "react";
import type { Tier } from "../../config/config.store.ts";
import { Input } from "@/components/ui/input.tsx";
import { ModelChain } from "@/components/model.chain.tsx";
import { FOCUS, Group } from "@/components/agent.form.fields.tsx";
import { EFFORTS, previewChain, type FormState, type ModelMode } from "@/lib/agent.form.ts";
import { cn } from "@/lib/cn.ts";
import { TIER_ICON } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    model: "Model", tier: "Tier", pin: "Pin a model", byDefault: "Default", hint: "Which model this agent runs on.", mode: "Model mode", alias: "Model alias or ID",
    runsOn: "Runs on", presetDefault: "preset default", effort: "Effort", effortHint: "How much thinking the agent does per step. Higher is slower and costs more.", session: "Session default",
  },
  {
    model: "Model", tier: "Tier", pin: "Kunci satu model", byDefault: "Bawaan", hint: "Model yang dipakai agent ini.", mode: "Mode model", alias: "Alias atau ID model",
    runsOn: "Berjalan di", presetDefault: "bawaan preset", effort: "Tingkat usaha", effortHint: "Seberapa banyak agent berpikir di tiap langkah. Makin tinggi makin lambat dan makin mahal.", session: "Ikut sesi",
  },
);

const TIERS: Tier[] = ["think", "work", "basic"];
const ALIASES = ["opus", "sonnet", "haiku", "fable"];
const CARD = "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-checked:border-ring has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-solid has-focus-visible:outline-ring";

interface Props {
  state: FormState;
  set: (patch: Partial<FormState>) => void;
  tiers: Record<Tier, string>;
  isPreset: boolean;
  error?: string;
  onTouch: () => void;
  /** Reset mark beside the legend (presets routed off their default tier). */
  mark?: ReactNode;
}

/** Model fieldset: tier cards, pin input or (presets) default, plus a live chain preview. */
export function ModelFields({ state, set, tiers, isPreset, error, onTouch, mark }: Props) {
  const id = useId();
  const say = SAY();
  const modes: [ModelMode, string][] = [["tier", say.tier], ["pin", say.pin], ...(isPreset ? [["default", say.byDefault] as [ModelMode, string]] : [])];
  const setMode = (m: ModelMode) => { onTouch(); set({ modelMode: m, modelValue: m === "tier" ? "work" : "" }); };
  return (
    <Group id={id} legend={say.model} error={error} hint={say.hint} action={mark}>
      <div role="radiogroup" aria-label={say.mode} className="flex flex-wrap gap-x-4 gap-y-2">
        {modes.map(([m, label]) => (
          <label key={m} className="inline-flex min-h-6 max-sm:min-h-11 cursor-pointer items-center gap-1.5 text-sm">
            <input type="radio" name={`${id}-mode`} checked={state.modelMode === m} onChange={() => setMode(m)} className={cn("accent-primary", FOCUS)} />{label}
          </label>
        ))}
      </div>
      {state.modelMode === "tier" && (
        <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
          {TIERS.map((t) => { const Icon = TIER_ICON[t]; return (
            <label key={t} className={CARD}>
              <input type="radio" name={`${id}-tier`} value={t} checked={state.modelValue === t} onChange={() => { onTouch(); set({ modelValue: t }); }} className="sr-only" />
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0"><span className="block font-medium">{t}</span><span className="block truncate font-mono text-[11px] text-muted-foreground">{tiers[t]}</span></span>
            </label>
          ); })}
        </div>
      )}
      {state.modelMode === "pin" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-pin`} className="text-xs font-medium">{say.alias}</label>
          <Input id={`${id}-pin`} list={`${id}-models`} value={state.modelValue} placeholder="fable" spellCheck={false} autoComplete="off"
            aria-invalid={!!error} aria-describedby={error ? `${id}-err` : undefined} onBlur={onTouch} onChange={(e) => set({ modelValue: e.target.value.trim() })} className="font-mono" />
          <datalist id={`${id}-models`}>{[...new Set([...ALIASES, ...Object.values(tiers)])].map((m) => <option key={m} value={m} />)}</datalist>
        </div>
      )}
      <div className="flex min-w-0 items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
        <span>{say.runsOn}</span>
        {state.modelMode === "default" ? <span className="font-mono">{say.presetDefault}</span> : <ModelChain row={previewChain(state, tiers)} tiers={tiers} />}
      </div>
    </Group>
  );
}

interface EffortProps { state: FormState; set: (patch: Partial<FormState>) => void; mark?: ReactNode; /** True when the agent's default has an effort, so "" is not a choice. */ hasDefault: boolean }

/** Effort fieldset: how hard the agent thinks (low to max), or the session level when the agent has no default. */
export function EffortFields({ state, set, mark, hasDefault }: EffortProps) {
  const id = useId();
  const say = SAY();
  return (
    <Group id={id} legend={say.effort} hint={say.effortHint} action={mark}>
      <select id={`${id}-select`} aria-label={say.effort} value={state.effort} onChange={(e) => set({ effort: e.target.value })}
        className={cn("h-9 max-sm:min-h-11 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30", FOCUS)}>
        {!hasDefault && <option value="">{say.session}</option>}
        {EFFORTS.map((e) => <option key={e} value={e}>{e}</option>)}
      </select>
    </Group>
  );
}

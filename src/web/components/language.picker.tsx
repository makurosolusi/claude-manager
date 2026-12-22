import { useId, useMemo } from "react";
import { Picker, type PickerOption } from "@/components/job.picker.tsx";
import { languageLabel, languageName, languageOf, languages } from "@/lib/languages.ts";

// The one way to choose a language: a list to search by name, own name or code. It saves the code.

const NONE = "";

/** The options: `none` first, then a saved value the list doesn't know, then `first` under its own heading, then the rest by name. */
export function languageOptions(none: string, saved: string | null, first?: { title: string; codes: readonly string[] }): PickerOption[] {
  const option = (group?: string) => (l: ReturnType<typeof languages>[number]): PickerOption => ({ value: l.code, label: languageLabel(l), search: l.search, group });
  const mine = first ? languages().filter((l) => first.codes.includes(l.code)) : [];
  const rest = languages().filter((l) => !mine.includes(l));
  return [
    { value: NONE, label: none, search: none },
    ...(saved && !languageOf(saved) ? [{ value: saved, label: languageName(saved), search: `${languageName(saved)} ${saved}` }] : []),
    ...mine.map(option(first?.title)), ...rest.map(option(mine.length ? "Other languages" : undefined)),
  ];
}

export function LanguagePicker({ id, label, none, saved, first, disabled, describedBy, onPick }: {
  id?: string; /** What the language is for, for a screen reader. */ label: string; /** The entry for no language of its own. */ none: string;
  /** The saved value: a code, a name typed earlier, or null. It is only replaced by picking another one. */ saved: string | null;
  /** Languages to list first, and why. */ first?: { title: string; codes: readonly string[] };
  disabled?: boolean; describedBy?: string; onPick: (code: string | null) => void;
}) {
  const own = useId();
  const value = saved ? languageOf(saved)?.code ?? saved : NONE;
  const key = first?.codes.join();
  const options = useMemo(() => languageOptions(none, saved, first), [none, saved, first?.title, key]);
  return (
    <fieldset disabled={disabled} aria-label={label} className="m-0 w-full min-w-0 border-0 p-0 disabled:opacity-50 sm:max-w-96">
      <Picker id={id ?? own} label="Language" placeholder={none} options={options} value={value} describedBy={describedBy} empty="No languages." onChange={(v) => { if (v !== value) onPick(v || null); }} />
    </fieldset>
  );
}

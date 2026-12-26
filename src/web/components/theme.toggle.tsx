import { useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { words } from "../../lang/lang.ts";

/** localStorage key; the pre-paint script in index.html reads the same key. */
export const THEME_STORAGE_KEY = "cm-theme";

/** Theme preference: follow the OS or force light/dark. */
export type ThemeChoice = "system" | "light" | "dark";

const SAY = words(
  { system: "System theme", light: "Light theme", dark: "Dark theme", theme: "Theme", tip: (now: string, next: string) => `${now} · click for ${next.toLowerCase()}`, aria: (now: string, next: string) => `Theme: ${now}. Activate for ${next}` },
  { system: "Tema sistem", light: "Tema terang", dark: "Tema gelap", theme: "Tema", tip: (now, next) => `${now} · klik untuk ${next.toLowerCase()}`, aria: (now, next) => `Tema: ${now}. Aktifkan untuk ${next}` },
);

const OPTIONS = [
  { value: "system", Icon: Monitor },
  { value: "light", Icon: Sun },
  { value: "dark", Icon: Moon },
] as const;

/** Stored theme choice; "system" when unset, invalid, or storage is unavailable. */
export function readTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    // Storage blocked (private mode, sandboxed iframe): follow the OS theme.
    return "system";
  }
}

/** The page's background per theme (index.css --background). */
const BAR_COLOR = { light: "#f7f7f7", dark: "#0a0a0a" } as const;

/** Applies a choice to <html data-theme> (absent = follow OS) and persists it when storage allows. */
export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "system") delete root.dataset.theme;
  else root.dataset.theme = choice;
  // The title bar of the app window; index.html has one line per system theme and sets both the same way at load.
  for (const bar of document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")) {
    bar.content = BAR_COLOR[choice === "system" ? (bar.media.includes("dark") ? "dark" : "light") : choice];
  }
  try {
    if (choice === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Storage blocked: the choice still applies for this page view, it just won't survive a reload.
  }
}

/** Next choice in the theme button cycle: system, light, dark, back to system. */
export function nextTheme(c: ThemeChoice): ThemeChoice {
  return OPTIONS[(OPTIONS.findIndex((o) => o.value === c) + 1) % OPTIONS.length]!.value;
}

/** System / light / dark: a segmented group (Settings), or with `compact` one icon button that cycles them, its tooltip naming the current and next theme (sidebar footer). */
export function ThemeToggle({ compact, tooltipSide = "top" }: { compact?: boolean; tooltipSide?: "top" | "right" }) {
  const [choice, setChoice] = useState<ThemeChoice>(readTheme);
  const set = (v: ThemeChoice) => { applyTheme(v); setChoice(v); };
  const t = SAY();
  if (compact) {
    const current = OPTIONS.find((o) => o.value === choice)!;
    const next = OPTIONS.find((o) => o.value === nextTheme(choice))!;
    return (
      <Tooltip side={tooltipSide} content={t.tip(t[current.value], t[next.value])}>
        <button
          type="button"
          aria-label={t.aria(t[current.value], t[next.value])}
          onClick={() => set(next.value)}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground max-lg:size-11 outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          <current.Icon aria-hidden className="size-4" />
        </button>
      </Tooltip>
    );
  }
  return (
    <div role="group" aria-label={t.theme} className="inline-flex shrink-0 rounded-md bg-foreground/[0.04] p-0.5">
      {OPTIONS.map(({ value, Icon }) => (
        <button
          key={value}
          type="button"
          aria-label={t[value]}
          title={t[value]}
          aria-pressed={choice === value}
          onClick={() => set(value)}
          className={cn(
            "inline-flex size-6 items-center justify-center rounded-sm max-lg:size-11 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
            choice === value ? SELECTED_FILL : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon aria-hidden className="size-3.5 max-lg:size-4" />
        </button>
      ))}
    </div>
  );
}

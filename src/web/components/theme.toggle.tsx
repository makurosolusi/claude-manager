import { useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";

/** localStorage key; the pre-paint script in index.html reads the same key. */
export const THEME_STORAGE_KEY = "cm-theme";

/** Theme preference: follow the OS or force light/dark. */
export type ThemeChoice = "system" | "light" | "dark";

const OPTIONS = [
  { value: "system", label: "System theme", Icon: Monitor },
  { value: "light", label: "Light theme", Icon: Sun },
  { value: "dark", label: "Dark theme", Icon: Moon },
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
const BAR_COLOR = { light: "#fcfcfc", dark: "#0a0a0a" } as const;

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
  if (compact) {
    const current = OPTIONS.find((o) => o.value === choice)!;
    const next = OPTIONS.find((o) => o.value === nextTheme(choice))!;
    return (
      <Tooltip side={tooltipSide} content={`${current.label} · click for ${next.label.toLowerCase()}`}>
        <button
          type="button"
          aria-label={`Theme: ${current.label}. Activate for ${next.label}`}
          onClick={() => set(next.value)}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground max-lg:size-11 outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          <current.Icon aria-hidden className="size-4" />
        </button>
      </Tooltip>
    );
  }
  return (
    <div role="group" aria-label="Theme" className="inline-flex shrink-0 rounded-md border p-0.5">
      {OPTIONS.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          title={label}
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

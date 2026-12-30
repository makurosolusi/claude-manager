/** The sections of the settings hub in page order. Apart from the registry, whose entries and words are not needed to know an address. */
export const SECTION_IDS = [
  "general", "notifications", "messages", "voice", "shortcuts", "managers", "protection", "budget", "models", "claude-code", "market", "feedback", "system",
] as const;

export type SectionId = (typeof SECTION_IDS)[number];

export const isSettingsSection = (x: string | null | undefined): x is SectionId => SECTION_IDS.some((id) => id === x);

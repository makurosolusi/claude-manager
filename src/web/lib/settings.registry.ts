// PLACEHOLDER (Task B): coder C's settings.registry.ts replaces this file at merge. Only what app.routes.tsx needs is here.
const SECTION_IDS = ["general", "claude-code", "protection", "budget", "managers", "market", "access", "service"];

/** True for a Settings section id (`#/settings/<id>`). */
export const isSettingsSection = (id: string): boolean => SECTION_IDS.includes(id);

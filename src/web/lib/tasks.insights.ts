// Whether the Insights line above the Tasks board is open: closed until the owner opens it, then as he left it in this browser.

export const INSIGHTS_KEY = "cm-tasks-insights";

export function loadInsightsOpen(): boolean {
  try {
    return localStorage.getItem(INSIGHTS_KEY) === "open";
  } catch {
    return false; // storage blocked: closed, as at first
  }
}

export function saveInsightsOpen(open: boolean): void {
  try {
    localStorage.setItem(INSIGHTS_KEY, open ? "open" : "closed");
  } catch (e) {
    console.warn(`tasks insights: could not remember ${open ? "open" : "closed"}`, e);
  }
}

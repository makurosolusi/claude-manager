/** Colours of the tab and address strips: the theme's own tokens, or white on the black full-screen stage. */
export interface ChromeTone {
  /** Text and hover of a button in the strip. */
  ghost: string;
  /** Border of a tab and of the address field. */
  edge: string;
  /** Fill of the active tab. */
  active: string;
  /** Text of the address field. */
  field: string;
}

const THEME: ChromeTone = { ghost: "text-foreground hover:bg-accent hover:text-accent-foreground", edge: "border-border", active: "bg-accent", field: "text-foreground" };
const DARK: ChromeTone = { ghost: "text-white hover:bg-white/10 hover:text-white", edge: "border-white/20", active: "bg-white/15", field: "text-white" };

/** The strip colours: `onDark` is for a strip on the black stage, otherwise they follow the light or dark theme. */
export const chromeTone = (onDark?: boolean): ChromeTone => (onDark ? DARK : THEME);

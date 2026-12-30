// What the page and the dashboard say to each other about a quick answer (docs/plans/voice-commands-build-t2373.md, Shape 4).

export interface QuickCall {
  do: "start" | "hint" | "go" | "drop" | "stop";
  managerId: string;
  /** The number of the hint a go or drop belongs to. */
  turn: number;
  text?: string;
}

export interface QuickOut {
  kind: "say" | "steps" | "pass";
  note?: string;
  line?: string;
  mac: string;
}

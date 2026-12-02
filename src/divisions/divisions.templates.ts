/** A starter division. `roster` names exist as presets or built-ins; `slots` are agents the owner still has to hire ("hire to fill"). */
export interface DivisionTemplate {
  id: string;
  name: string;
  purpose: string;
  roster: string[];
  slots?: string[];
  rules?: string;
  /** Name -> label chip; also covers slot names, which only show once those agents are on the roster. */
  labels?: Record<string, string>;
}

/**
 * Prompt rule for the red-team agent the owner hires into a Security division (D5): it refuses without a written scope.
 * Append it to the hired agent's prompt; the division manager quotes the scope in every red brief.
 */
export const RED_SCOPE_GUARD = "Refuse every task whose brief does not quote an owner-approved written scope (targets, time window, allowed techniques). Stay inside that scope, stop and report if a task would leave it, and never test anything the scope does not name.";

const SECURITY_RULES = [
  "Teams: red attacks, blue detects and responds, purple coordinates red and blue, white approves scope and closes findings.",
  "Red work happens only inside the owner-approved written scope of this division; without one, give red agents no work and ask the owner for a scope.",
  "Red and blue never review their own output. Purple coordinates; it neither attacks nor defends. White (a referee) approves the scope and closes findings.",
  "Yellow, green and orange are optional labels the owner may add; they are not part of the stable teams.",
].join("\n");

const WORKERS = ["architect", "coder", "tester", "reviewer", "writer"];

export const DIVISION_TEMPLATES: DivisionTemplate[] = [
  { id: "software-delivery", name: "Software delivery", purpose: "Plan, build, verify and ship software end to end.", roster: ["architect", "researcher", "coder", "reviewer", "writer", "tester", "debugger", "steward", "releaser"] },
  { id: "frontend", name: "Frontend", purpose: "User interface work: components, styling, accessibility and their tests.", roster: [...WORKERS, "Explore"] },
  { id: "backend", name: "Backend", purpose: "Services, data and APIs.", roster: ["architect", "coder", "debugger", "tester", "reviewer", "Explore"] },
  { id: "docs", name: "Docs", purpose: "Documentation, guides and release notes.", roster: ["writer", "researcher", "reviewer"] },
  { id: "ops-release", name: "Ops / Release", purpose: "Builds, releases, repository upkeep and incident debugging.", roster: ["releaser", "steward", "debugger", "reviewer"] },
  {
    id: "security",
    name: "Security",
    purpose: "Security testing and defence under an owner-approved written scope.",
    roster: ["reviewer"],
    slots: ["pentester", "detection-engineer", "incident-responder", "purple-coordinator", "compliance-auditor"],
    rules: SECURITY_RULES,
    labels: { pentester: "red", "detection-engineer": "blue", "incident-responder": "blue", "purple-coordinator": "purple", reviewer: "white", "compliance-auditor": "white" },
  },
  {
    id: "rnd",
    name: "R&D",
    purpose: "Explore options and prototype ideas.",
    roster: ["researcher", "architect", "writer"],
    slots: ["prototyper", "literature-scout"],
    rules: "Spikes are throwaway and labelled as such. Findings go into a written note.",
  },
];

export const findTemplate = (id: string): DivisionTemplate | undefined => DIVISION_TEMPLATES.find((t) => t.id === id);

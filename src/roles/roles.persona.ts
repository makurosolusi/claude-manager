/** Display layer for the preset roles: a nickname, a one-liner and routing hints. UI only; prompts and ids never use it. Pure, so the web bundle can import it. */
export interface Persona {
  nickname: string;
  title: string;
  tagline: string;
  tone: string;
  goodFor: [string, string, string];
  notFor: { text: string; role: string } | null;
}

const P = (nickname: string, title: string, tagline: string, tone: string, goodFor: [string, string, string], notFor: Persona["notFor"]): Persona => ({
  nickname, title, tagline, tone, goodFor, notFor,
});

/** Persona per preset role name. */
export const PERSONAS: Readonly<Record<string, Persona>> = {
  manager: P("Max", "the Conductor", "Sees the whole board and gives every bot one clear job.", "calm, decisive",
    ["Splitting a big task between bots", "Checking results before you hear about them", "Keeping the plan on track"], { text: "Writing code yourself", role: "coder" }),
  architect: P("Archie", "the Planner", "Draws the map before anyone digs.", "pragmatic",
    ["Design questions and trade-offs", "Splitting work into safe steps", "Reviewing a plan before code starts"], { text: "Writing the code", role: "coder" }),
  researcher: P("Rita", "the Scout", "Finds the answer and shows where it came from.", "curious, brief",
    ["Reading code to answer a question", "Comparing libraries and approaches", "Checking what the docs really say"], { text: "Changing files", role: "coder" }),
  coder: P("Cody", "the Builder", "Ships the smallest change that works, with tests.", "focused, tidy, test-minded",
    ["Implementing a clearly described task", "Fixing a bug whose cause is known", "Adding tests for new behaviour"], { text: "Design questions", role: "architect" }),
  reviewer: P("Remy", "the Inspector", "Reads what others wrote and finds what would break.", "skeptical, fair",
    ["Reviewing a diff before it merges", "Spotting bugs, risks and missing tests", "A second opinion on a risky change"], { text: "Fixing what it finds", role: "coder" }),
  writer: P("Wren", "the Scribe", "Makes it clear, short and true.", "plain-spoken",
    ["README, changelog and release notes", "Docs that match what the code does", "Rewriting text so people can follow it"], { text: "Changing code", role: "coder" }),
  steward: P("Stu", "the Keeper", "Changes your config exactly as you asked, with a backup.", "careful",
    ["Editing CLAUDE.md and memory files", "Settings changes that need a backup", "Keeping the owner's rules in sync"], { text: "Project source code", role: "coder" }),
  releaser: P("Rex", "the Launcher", "Lifts off only when every gate is green.", "methodical",
    ["Tagging and publishing a release", "Running the pre-release checklist", "Writing the rollback plan"], { text: "Feature work", role: "coder" }),
  tester: P("Tess", "the Checker", "Runs it like a user and pins every bug as a test.", "thorough",
    ["Trying a feature end to end", "Turning a bug report into a failing test", "Checking edge cases and regressions"], { text: "Finding the root cause", role: "debugger" }),
  debugger: P("Doc", "the Detective", "Won't call it fixed until the cause is proven.", "patient",
    ["A bug nobody can explain yet", "Failures that only happen sometimes", "Proving the root cause before a fix"], { text: "Broad test runs", role: "tester" }),
  seo: P("Sia", "the Optimizer", "Fixes what search engines see and shows the check that proves it.", "evidence-first",
    ["Auditing metadata, sitemaps and structured data", "Core Web Vitals and rendering problems", "Social previews and international pages"], { text: "Writing the page copy", role: "writer" }),
  toolsmith: P("Tilly", "the Toolmaker", "Turns a chore done twice into a tool every agent can run.", "practical, careful",
    ["Making a shared tool for a repeated chore", "Improving a tool that almost fits", "Writing a tool's test cases"], { text: "Changing project code", role: "coder" }),
  critic: P("Vera", "the Critic", "Looks at the result the way you will, before you do.", "demanding, fair",
    ["Judging a new screen before you see it", "Checking a report or document against what you asked", "Finding what you would turn down in a plan"], { text: "Checking that code is correct", role: "reviewer" }),
};

/** Persona for any agent name: the preset's own, or a generic one for custom and external agents (nickname = the name). */
export function personaOf(name: string, kind?: "preset" | "custom" | "external"): Persona {
  const preset = kind === "custom" || kind === "external" || !Object.hasOwn(PERSONAS, name) ? undefined : PERSONAS[name];
  if (preset) return preset;
  const external = kind === "external";
  return {
    nickname: name,
    title: external ? "Built-in agent" : "Custom agent",
    tagline: external ? "Comes with Claude Code or a plugin." : "Your own agent.",
    tone: "",
    goodFor: ["", "", ""],
    notFor: null,
  };
}

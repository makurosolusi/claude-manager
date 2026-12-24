import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { AgentRow } from "../src/server/agents.types.ts";
import { AgentCard, type AgentCardProps } from "../src/web/components/agent.card.tsx";
import { AgentNameCell } from "../src/web/components/agent.name.cell.tsx";
import { AgentPeek } from "../src/web/components/agent.peek.tsx";
import { hiredLabel, statusText } from "../src/web/lib/agents.owner.ts";
import { personaText } from "../src/web/lib/persona.text.ts";
import { personaFor } from "../src/web/lib/bot.persona.ts";

beforeAll(() => setCurrentLang("id"));
afterAll(() => setCurrentLang("en"));

const row: AgentRow = {
  name: "coder", kind: "preset", source: null, status: "disabled", description: null, color: null, tier: "work", alias: "sonnet", model_id: "claude-sonnet-5-5", pin: null,
  tools: null, disallowed_tools: [], scopes: [{ scope: "user", path: "/h/coder.md", state: "installed" }], main_agent: true,
  usage: { requests: 3, cost_usd: 1, unpriced: 0, last_ts: null, rerouted_pct: null }, customized: ["prompt"],
} as unknown as AgentRow;

const props = { row, write: true, ops: {}, market: new Map(), divisions: [{ id: "web", name: "Web" }] } as unknown as AgentCardProps;

/** English originals a card, a row and the peek would show for this agent. */
const ENGLISH = ["the Builder", "Ships the smallest change", "turned off", ">Off<", "· Off", "Main agent", ">Main<", "Edited by you", "Teams of", "Add to a team", "request", "est.", "in 30 days",
  "Peek", "More actions", "Good for", "Implementing a clearly", "On teams", "Open profile", "Model,", ">Delete<", "because", "Last used", "the model of the"];

describe("agent cards in Indonesian", () => {
  test("a card, a row and the peek show none of the English originals", () => {
    const html = renderToStaticMarkup(
      <>
        <AgentCard {...props} />
        <AgentNameCell row={row} showMain />
        <AgentPeek open onClose={() => {}} row={row} write divisions={props.divisions} href="#/agents/coder" />
      </>,
    );
    expect(ENGLISH.filter((s) => html.includes(s))).toEqual([]);
    for (const said of ["sang Pembangun", "Mati", "dimatikan di claude-manager", "3 permintaan", "Buka profil", "Cocok untuk", "karena ini preset","Agent utama"]) expect(html).toContain(said);
  });

  test("the compared status word stays English; the hired label is translated", () => {
    expect(statusText(row).word).toBe("Off");
    expect(hiredLabel({ hired_from: { source: "plugin", ref: "acme:scout" } as AgentRow["hired_from"] })).toBe("Direkrut dari acme");
  });

  test("an agent that is not a preset role keeps its own persona texts", () => {
    const custom = personaFor("coder", "custom");
    expect(personaText("coder", custom)).toBe(custom);
  });
});

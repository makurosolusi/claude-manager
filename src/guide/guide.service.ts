import { cliName } from "./guide.cli.ts";
import { type GuidePage, pageOf, renderOverview, renderPage } from "./guide.render.ts";
import { type GuideState, guideState } from "./guide.state.ts";
import { TOPICS } from "./guide.topics.ts";

/** The guide's text and data for `words` (a topic or command; none = the overview). The CLI and the MCP tool share it. */
export async function guide(words: readonly string[], o: { host?: string; cwd?: string } = {}): Promise<{ text: string; data: GuidePage | (GuideState & { topics: string[]; commands: { name: string; summary: string }[] }) }> {
  const { commands } = await import("../commands/commands.registry.ts"); // the registry imports the guide command
  if (words.length) {
    const page = pageOf(words, cliName(), commands);
    return { text: renderPage(page), data: page };
  }
  const state = await guideState(o);
  return { text: renderOverview(state, commands), data: { ...state, topics: Object.keys(TOPICS), commands: commands.map(({ name, summary }) => ({ name, summary })) } };
}

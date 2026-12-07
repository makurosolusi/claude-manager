import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { ROLE_NAME } from "../roles/roles.registry.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { checkRead } from "./write.guard.ts";

// GET /api/agent-skills: the names of the skills in ~/.claude/skills, for the Skills field of the agent form. Names only,
// owner only (an agent gets 403, the page token is needed): the folders hold the owner's files.

export const AGENT_SKILLS_PATH = "/api/agent-skills";
const SKILL_FILE = "SKILL.md";
const FORBIDDEN = 403;

/** Skill folders with a SKILL.md whose name a role may list (`skills:` takes the same rule); sorted. */
export async function installedSkillNames(dir = join(claudeDir(), "skills")): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list skills in ${dir}: ${(err as Error).message}`, { cause: err });
  }
  const names: string[] = [];
  for (const e of entries) {
    if (!ROLE_NAME.test(e.name)) continue;
    // A symlinked skill folder (a linked skill) counts; the file check follows it.
    if (await Bun.file(join(dir, e.name, SKILL_FILE)).exists()) names.push(e.name);
  }
  return names.sort();
}

export const skillsModule: ApiModule = {
  matches: (p) => trim(p) === AGENT_SKILLS_PATH,
  isWrite: () => false,
  async read(_db, _url, req, session) {
    if (req && callerOfRequest(req)?.agent) return Response.json({ error: "An agent may not list the owner's skills." }, { status: FORBIDDEN });
    const denied = checkRead(req, session);
    if (denied) return denied;
    try {
      return Response.json({ items: await installedSkillNames() });
    } catch (err) {
      return errorResponse(err, `GET ${AGENT_SKILLS_PATH}`);
    }
  },
  write: async () => fail(STATUS.notFound, "The skills list is read-only."),
};

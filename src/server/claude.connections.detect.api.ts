import { hostOf, parseBaseUrl, parseToken, tokenReuseProblem } from "../claude/connection.parse.ts";
import { loadList } from "../claude/connection.store.ts";
import type { DetectResult } from "../claude/connections.types.ts";
import { detectApi } from "../gateway/gateway.detect.ts";
import { fail, STATUS } from "./policy.api.ts";

/** POST /api/claude/connections/detect {baseUrl, token?, id?}: probes the URL (no tokens spent) and answers the API type, model ids and a suggested tier map. The answer never carries a token. */
export async function detectConnection(body: Record<string, unknown>, probe: typeof detectApi = detectApi): Promise<Response> {
  const baseUrl = parseBaseUrl(body.baseUrl);
  let token: string;
  if (body.token !== undefined && body.token !== "") token = parseToken(body.token);
  else {
    const saved = typeof body.id === "string" ? loadList().list.entries.find((e) => e.id === body.id) : undefined;
    if (saved?.kind !== "token" || !saved.token) return fail(STATUS.badRequest, "token: enter the token to detect the API type");
    const problem = tokenReuseProblem(baseUrl, saved.baseUrl);
    if (problem) return fail(STATUS.badRequest, `${problem} (${hostOf(baseUrl)} is not the saved host)`);
    token = saved.token;
  }
  const result: DetectResult = await probe(baseUrl, token);
  return Response.json(result);
}

import { CliError } from "../cli.error.ts";
import { applyConfig, assertEtag, configEtag, type ConfigBuild } from "../config/config.apply.ts";
import { managersSettings } from "../config/config.managers.ts";
import { configPath, loadConfig, type Config } from "../config/config.store.ts";
import { readText } from "../install/install.target.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// GET /api/autopilot -> { autopilot, etag } (works read-only); PATCH { autopilot: boolean } with If-Match saves it, like /api/sessions/settings.

export const AUTOPILOT_API_PATH = "/api/autopilot";
export interface AutopilotResponse { autopilot: boolean; etag: string }

const isOn = (c: Config) => managersSettings(c).settings.autopilot;
const build = (value: boolean): ConfigBuild => (config) => (isOn(config) === value ? config : ({ ...config, autopilot: value } as Config));
const isWrite = (method: string, p: string) => method === "PATCH" && trim(p) === AUTOPILOT_API_PATH;

export const autopilotModule: ApiModule = {
  matches: (p) => trim(p) === AUTOPILOT_API_PATH,
  isWrite,
  async read(_db, url) {
    try {
      const [config, text] = await Promise.all([loadConfig(), readText(configPath())]);
      return Response.json({ autopilot: isOn(config), etag: configEtag(text) } satisfies AutopilotResponse);
    } catch (err) {
      return errorResponse(err, `GET ${trim(url.pathname)}`);
    }
  },
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
    if (!checked.ok) return checked.res;
    try {
      const ifMatch = req.headers.get("if-match");
      if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
      await assertEtag(ifMatch); // 412 before body validation, as the sessions settings do
      const body = checked.body as Record<string, unknown> | null;
      if (typeof body?.autopilot !== "boolean") throw new CliError("autopilot: expected true or false");
      const { config, etag } = await applyConfig(build(body.autopilot), { expectedEtag: ifMatch, skipUnchanged: true });
      return Response.json({ autopilot: isOn(config), etag } satisfies AutopilotResponse);
    } catch (err) {
      return errorResponse(err, `${req.method} ${trim(pathname)}`);
    }
  },
};

import { afterEach, describe, expect, test } from "bun:test";
import { listManagers, ManagersApiError } from "../src/web/lib/managers.client.ts";
import { listWorkers } from "../src/web/lib/workers.client.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const reply = (body: unknown, status = 200) => { globalThis.fetch = (async () => Response.json(body, { status })) as unknown as typeof fetch; };

describe("call(): host down on a GET", () => {
  test("200 + hostDown throws the startHost ManagersApiError, with the stopped-by-owner flag", async () => {
    reply({ hostDown: true, error: "claude-manager host is not running", action: "start-host", hostStoppedByOwner: true });
    const err = await listManagers().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ManagersApiError);
    expect(err).toMatchObject({ startHost: true, stoppedByOwner: true, serverMessage: "The app's background service is stopped, so this cannot load." });
  });

  test("the same holds for the workers client", async () => {
    reply({ hostDown: true, error: "down", action: "start-host" });
    const err = await listWorkers("m1").then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ startHost: true, stoppedByOwner: false });
  });

  test("a plain 200 is data and a 503 start-host still throws startHost", async () => {
    reply({ workers: [] });
    expect(await listWorkers("m1")).toEqual({ workers: [] });
    reply({ error: "down", action: "start-host" }, 503);
    expect(await listManagers().then(() => null, (e: unknown) => e)).toMatchObject({ startHost: true, status: 503 });
  });
});

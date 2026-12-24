import { describe, expect, test } from "bun:test";
import { runSpeak } from "../src/commands/speak.command.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import type { HostCall } from "../src/host/host.types.ts";

// `claude-manager speak`: one mode per call, the manager id from the host session, the host's answer as one line.

function setup(answer: (req: HostCall) => unknown, env: Record<string, string | undefined> = { [HOST_SESSION_ENV]: "m1" }) {
  const sent: HostCall[] = [];
  let printed = "";
  const run = (args: string[]) => runSpeak(args, { call: async (req) => (sent.push(req), answer(req)), env, out: (t) => void (printed += t) });
  return { sent, run, printed: () => printed };
}

describe("speak command", () => {
  test("text is spoken for the host session's manager; not spoken exits 1 with the reason", async () => {
    const s = setup(() => ({ spoken: true, where: "computer" }));
    expect(await s.run(["Tes", "selesai"])).toBe(0);
    expect(s.sent).toEqual([{ verb: "voice.speak", args: { managerId: "m1", text: "Tes selesai" } }]);
    expect(s.printed()).toBe("Spoken on this computer.\n");
    const no = setup(() => ({ spoken: false, where: null, why: "the hourly limit for spoken replies is reached" }));
    expect(await no.run(["hi"])).toBe(1);
    expect(no.printed()).toBe("Not spoken: the hourly limit for spoken replies is reached.\n");
  });

  test("--replies, --samples --match and --use call their verbs", async () => {
    const s = setup((req) =>
      req.verb === "voice.replies" ? { web: {}, telegram: null, ready: false, why: "add the speech key" }
        : req.verb === "voice.samples" ? { samples: [{ n: 1, id: "M1", gender: "male" }], where: "browser" } : { voice: "M1" });
    expect(await s.run(["--replies", "off"])).toBe(0);
    expect(await s.run(["--samples", "--match", "laki-laki"])).toBe(0);
    expect(await s.run(["--use", "M1"])).toBe(0);
    expect(s.sent).toEqual([
      { verb: "voice.replies", args: { managerId: "m1", on: false, by: "manager" } },
      { verb: "voice.samples", args: { managerId: "m1", match: "laki-laki" } },
      { verb: "voice.use", args: { managerId: "m1", voice: "M1" } },
    ]);
    expect(s.printed()).toContain("Voice replies: dashboard off (in Telegram a voice note gets a spoken answer). Not ready: add the speech key.");
    expect(s.printed()).toContain("The manager voice is now M1.");
  });

  test("bad input is a usage error before the host; outside a host session it is refused", async () => {
    const s = setup(() => ({}));
    for (const args of [[], ["hi", "--use", "F1"], ["--replies", "maybe"], ["--match", "male"]]) await expect(s.run(args)).rejects.toMatchObject({ exitCode: 2 });
    expect(s.sent).toEqual([]);
    const outside = setup(() => ({}), {});
    await expect(outside.run(["hi"])).rejects.toMatchObject({ reason: "conflict" });
  });
});

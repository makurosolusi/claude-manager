import { expect, test } from "bun:test";
import { editPatch, editProblem, portProblem } from "../src/web/lib/remotes.edit.ts";
import { REMOTES_SAY } from "../src/web/lib/remotes.words.ts";

const before = { name: "a", alias: "host-a", localPort: 5858 as number | null };
const form = (over: Partial<{ name: string; alias: string; localPort: string }> = {}) => ({ name: "a", alias: "host-a", localPort: "5858", ...over });

test("portProblem accepts 1024..65535 and rejects the rest", () => {
  expect(portProblem("5858")).toBeNull();
  expect(portProblem(" 65535 ")).toBeNull();
  expect(portProblem("1024")).toBeNull();
  for (const bad of ["", "0", "1023", "65536", "58.5", "-1", "abc", "5e3"]) expect(portProblem(bad)).not.toBeNull();
});

test("editProblem checks name, address and (with a tunnel) port", () => {
  expect(editProblem(form(), true)).toBeNull();
  expect(editProblem(form({ name: "bad name" }), true)).toContain("Name");
  expect(editProblem(form({ alias: "  " }), true)).toContain("SSH address");
  expect(editProblem(form({ localPort: "x" }), true)).toContain("Local port");
  expect(editProblem(form({ localPort: "x" }), false)).toBeNull();
});

test("editPatch sends only the changed fields", () => {
  expect(editPatch(before, form())).toEqual({});
  expect(editPatch(before, form({ name: " b " }))).toEqual({ name: "b" });
  expect(editPatch(before, form({ alias: "h2", localPort: "5900" }))).toEqual({ alias: "h2", localPort: 5900 });
  expect(editPatch({ ...before, localPort: null }, form({ localPort: "" }))).toEqual({});
});

test("help texts are plain text and name what the owner asked", () => {
  const REMOTE_HELP = REMOTES_SAY("en").help;
  for (const t of Object.values(REMOTE_HELP)) expect(t).not.toMatch(/[`*#]/);
  expect(REMOTE_HELP.protocol).toContain("upgrade claude-manager on both machines");
  expect(REMOTE_HELP.localPort).toContain("5858, 5859");
  expect(REMOTE_HELP.signedIn).toContain("Unknown");
  expect(REMOTE_HELP.markDone).toContain("Nothing runs on the remote");
});

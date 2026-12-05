import { expect, test } from "bun:test";
import { MAX_ENV_VALUE, mergeUserPath, parseUserPathRead, powershellExe, userPathCommand } from "../src/install/win.user.path.ts";

const BIN = "C:\\Users\\Ann Lee\\.claude-manager\\bin"; // test-only
const decode = (b64: string) => Buffer.from(b64, "base64").toString("utf16le");

test("the command: PowerShell 5.1 by absolute path, script encoded, the value only in the env", () => {
  const read = userPathCommand("read", undefined, "C:\\Windows");
  expect(read.cmd.slice(0, -1)).toEqual([powershellExe("C:\\Windows"), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand"]);
  expect(read.cmd[0]).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  expect(decode(read.cmd.at(-1)!)).toContain("'DoNotExpandEnvironmentNames'");
  expect(decode(read.cmd.at(-1)!)).toContain("GetValueKind('Path')");
  expect(read.env).toEqual({});

  const value = `%USERPROFILE%\\bin;${BIN}'; Remove-Item C:\\ -Recurse; '`; // test-only: must stay data
  const write = userPathCommand("write", value);
  const script = decode(write.cmd.at(-1)!);
  expect(script).not.toContain(BIN);
  expect(script).not.toContain("Remove-Item");
  expect(script).toContain("$k.SetValue('Path', $env:CLAUDE_MANAGER_USER_PATH, $env:CLAUDE_MANAGER_USER_PATH_KIND)");
  expect(script).toContain("$k.DeleteValue('Path', $false)"); // an empty result removes Path instead of writing ""
  expect(script).toContain("[Environment]::SetEnvironmentVariable("); // broadcasts the change to new terminals
  expect(write.env).toEqual({ CLAUDE_MANAGER_USER_PATH: value, CLAUDE_MANAGER_USER_PATH_KIND: "ExpandString" });
  expect(userPathCommand("write", "C:\\a", undefined, "String").env.CLAUDE_MANAGER_USER_PATH_KIND).toBe("String");
  expect(() => userPathCommand("write")).toThrow("write needs a value");
});

test("add: appended once, every other entry kept as written", () => {
  expect(mergeUserPath("", BIN, "add")).toBe(BIN);
  expect(mergeUserPath("%USERPROFILE%\\go\\bin;C:\\tools", BIN, "add")).toBe(`%USERPROFILE%\\go\\bin;C:\\tools;${BIN}`);
  expect(mergeUserPath("C:\\tools;", BIN, "add")).toBe(`C:\\tools;${BIN}`);
  // Idempotent: case, slashes and a trailing backslash don't make it a new entry.
  for (const there of [BIN, `${BIN}\\`, BIN.toUpperCase(), BIN.replaceAll("\\", "/"), `C:\\x; ${BIN} ;C:\\y`]) expect(mergeUserPath(there, BIN, "add")).toBeUndefined();
});

test("remove: only our entry goes", () => {
  expect(mergeUserPath(`C:\\a;${BIN};%LOCALAPPDATA%\\b`, BIN, "remove")).toBe("C:\\a;%LOCALAPPDATA%\\b");
  expect(mergeUserPath(`${BIN}\\`, BIN, "remove")).toBe("");
  expect(mergeUserPath("C:\\a", BIN, "remove")).toBeUndefined();
});

test("a folder that would split or quote the PATH is refused", () => {
  for (const bad of ["C:\\a;C:\\b", 'C:\\a"b']) expect(() => mergeUserPath("", bad, "add")).toThrow("refusing to put");
});

test("the read output: kind kept (REG_SZ stays REG_SZ), a missing Path becomes a new REG_EXPAND_SZ, other kinds refused", () => {
  expect(parseUserPathRead("String\nC:\\a;C:\\b")).toEqual({ kind: "String", raw: "C:\\a;C:\\b" });
  expect(parseUserPathRead("ExpandString\n%USERPROFILE%\\bin")).toEqual({ kind: "ExpandString", raw: "%USERPROFILE%\\bin" });
  expect(parseUserPathRead("None\n")).toEqual({ kind: "ExpandString", raw: "" });
  expect(parseUserPathRead("")).toEqual({ kind: "ExpandString", raw: "" });
  expect(() => parseUserPathRead("Binary\nxx")).toThrow("left alone");
});

test("an empty or missing PATH is handled; a result over Windows' limit is never written", () => {
  for (const empty of [null, undefined, "", ";"]) expect(mergeUserPath(empty, BIN, "add")).toBe(BIN);
  expect(mergeUserPath(null, BIN, "remove")).toBeUndefined();
  expect(() => mergeUserPath("C:\\a", "  ", "add")).toThrow("refusing to put");
  const long = "C:\\x".padEnd(MAX_ENV_VALUE - 5, "y");
  const next = mergeUserPath(long, BIN, "add")!;
  expect(next.length).toBeGreaterThan(MAX_ENV_VALUE);
  expect(() => userPathCommand("write", next)).toThrow(`Windows allows ${MAX_ENV_VALUE}`);
});

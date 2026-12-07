// Started from Explorer, Windows opens a console just for the binary and closes it the moment the process exits, so a
// bare `claude-manager.exe` looked like a flash. In that case say what the tool is and wait for Enter.

export const DOUBLE_CLICK_MESSAGE = [
  "claude-manager is a command-line tool, not an app.",
  "Open PowerShell and run: claude-manager doctor",
  "",
  "Press Enter to close this window.",
].join("\n");

/** True for a bare run on Windows whose console only this process is attached to (nothing else to read the output); never when stdin or stdout is not a terminal, so a pipe or a service cannot block on Enter. */
export function isDoubleClickLaunch(args: string[], platform: string, consoleProcessCount: number, tty = true): boolean {
  return platform === "win32" && args.length === 0 && consoleProcessCount === 1 && tty;
}

/** Number of processes attached to this console (GetConsoleProcessList); 0 when it cannot be asked (no console, no FFI). */
export function consoleProcessCount(): number {
  try {
    const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
    const k32 = dlopen("kernel32.dll", { GetConsoleProcessList: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.u32 } });
    return k32.symbols.GetConsoleProcessList(new Uint32Array(2), 2);
  } catch {
    return 0; // unknown: behave like a normal terminal run rather than block on a prompt nobody sees
  }
}

/** Prints the message and waits for Enter when launched by double-click; returns whether it did. */
export async function pauseIfDoubleClicked(args: string[]): Promise<boolean> {
  if (process.platform !== "win32" || !isDoubleClickLaunch(args, process.platform, consoleProcessCount(), !!(process.stdin.isTTY && process.stdout.isTTY))) return false;
  console.log(DOUBLE_CLICK_MESSAGE);
  for await (const _ of console) break; // one line from stdin
  return true;
}

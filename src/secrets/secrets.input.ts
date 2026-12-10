import { CliError } from "../cli.error.ts";
import { readStdin } from "../commands/hook.stdin.ts";

const VALUE_MAX_BYTES = 16 * 1024;

/** Hidden prompt on a terminal. */
function promptHidden(label: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    const stdin = process.stdin;
    const done = (fn: () => void) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      fn();
    };
    const onData = (buf: Buffer) => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return done(() => resolve(text));
        if (ch === "\u0003") return done(() => reject(new CliError("Cancelled, nothing changed.")));
        if (ch === "\u007f" || ch === "\b") text = text.slice(0, -1);
        else if (ch >= " ") text += ch;
      }
    };
    process.stderr.write(label);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

/** The value to store: typed without echo on a terminal, else all of stdin minus one trailing newline. Never a flag. */
export async function readSecretValue(): Promise<string> {
  const raw = process.stdin.isTTY ? await promptHidden("Secret value (input hidden): ") : (await readStdin(VALUE_MAX_BYTES)).replace(/\r?\n$/, "");
  if (!raw) throw new CliError("secret set: the value is empty, nothing stored.", 2);
  return raw;
}

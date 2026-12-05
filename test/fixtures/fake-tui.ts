// Fake interactive claude TUI for the PTY tests (test-only). Raw mode; prints `SIZE c r` at start and on SIGWINCH,
// echoes input as `IN <hex>`, exits 0 on the second Ctrl-C byte and 129 on SIGHUP.
// Cues (env): FAKE_TUI_MISSING=1 prints the missing-transcript error and exits 1. FAKE_TUI_STUBBORN=1 ignores
// Ctrl-C, SIGINT, SIGTERM and SIGHUP (only SIGKILL ends it). FAKE_TUI_SINK=<n> counts input bytes instead of echoing
// and prints `GOT <n> <sum>` (byte sum mod 2^32) once n bytes arrived.

const out = (s: string) => process.stdout.write(s + "\n"); // the tty's output processing adds the CR

if (process.env.FAKE_TUI_MISSING === "1") {
  out("No conversation found with session ID: x");
  process.exit(1);
}

const stubborn = process.env.FAKE_TUI_STUBBORN === "1";
const sink = Number(process.env.FAKE_TUI_SINK ?? 0);
// `stty size` asks the kernel; Bun's cached `columns`/`getWindowSize()` can lag one SIGWINCH behind.
const size = () => {
  const [rows, cols] = Bun.spawnSync(["stty", "size"], { stdin: "inherit" }).stdout.toString().trim().split(" ");
  out(`SIZE ${cols} ${rows}`);
};

process.stdin.setRawMode(true);
process.on("SIGWINCH", size);
process.on("SIGHUP", () => stubborn || process.exit(129));
process.on("SIGINT", () => stubborn || process.exit(130));
process.on("SIGTERM", () => stubborn || process.exit(143));

let ctrlC = 0;
let got = 0;
let sum = 0;
process.stdin.on("data", (d: Buffer) => {
  if (sink) {
    for (const b of d) sum = (sum + b) >>> 0;
    got += d.length;
    if (got >= sink) out(`GOT ${got} ${sum}`);
    return;
  }
  // Short lines: ConPTY re-renders the screen and wraps a line past the terminal width, which would split one hex run.
  for (let i = 0; i < d.length; i += 48) out(`IN ${d.subarray(i, i + 48).toString("hex")}`);
  for (const b of d) if (b === 0x03 && !stubborn && ++ctrlC >= 2) process.exit(0);
});
size();

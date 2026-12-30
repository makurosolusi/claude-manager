import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { assetName } from "../src/update/update.service.ts";

// Static checks of install.ps1; it only runs for real on Windows (the release workflow's windows-smoke job).
const script = await Bun.file(join(import.meta.dir, "..", "install.ps1")).text();
const code = script.replace(/<#[\s\S]*?#>/g, "").replace(/#.*$/gm, ""); // comments and the help block out
const pwsh = Bun.which("pwsh");

describe("install.ps1", () => {
  test("downloads over https only", () => {
    expect(code).toContain("$ReleaseHost = 'https://github.com'");
    expect(code).not.toMatch(/http:\/\//i);
    expect(code).toContain("Tls12");
  });

  test("checks the SHA-256 against SHA256SUMS before running anything", () => {
    expect(code).toContain("Get-FileHash -Algorithm SHA256");
    expect(code).toContain("$SumsName = 'SHA256SUMS'");
    const check = code.indexOf("if ($got -ne $expected) { throw");
    expect(check).toBeGreaterThan(0);
    expect(code.indexOf("& $exe install")).toBeGreaterThan(check);
    expect(code.indexOf("& $exe setup ready")).toBeGreaterThan(check);
  });

  test("never evaluates downloaded text as code", () => {
    expect(code).not.toMatch(/Invoke-Expression|\biex\b|ScriptBlock\]::Create|Start-Process/i);
  });

  test("asks for the asset names update.service and scripts/build.ts use", () => {
    expect(code).toContain('$asset = "claude-manager-windows-$arch.exe"');
    for (const arch of ["x64", "arm64"]) expect(assetName("win32", arch)).toBe(`claude-manager-windows-${arch}.exe`);
    expect(code).toContain("'AMD64' { return 'x64' }");
    expect(code).toContain("'ARM64' { return 'arm64' }");
  });

  test("one script block: nothing leaks into an iex caller, and a truncated download is a parse error", () => {
    const lines = script.trimEnd().split("\n");
    expect(lines.at(-1)).toBe("} @args");
    expect(lines.at(-2)).toBe("Install-ClaudeManager $Version");
    const first = code.split("\n").find((l) => l.trim() !== "");
    expect(first).toBe("& {"); // no statement (preference, variable, function) outside the block
  });

  test("ends with `setup ready` when the program lists it, else `install`; no homework and no exit", () => {
    expect(code).toContain("if (@(& $exe setup --help) -match '^  ready')");
    expect(code).not.toContain("Next steps");
    expect(code).not.toMatch(/^\s*exit\b/m); // `exit` would close the window under irm | iex
    expect(code).toContain("is installed, but not everything is ready. Run this command again, or: $installed setup ready");
  });

  test("an installed version that is not older is set up without a download", () => {
    const skip = code.indexOf("if (-not $Ver -and $have -and [version]$have -ge [version]$want)");
    expect(skip).toBeGreaterThan(0);
    expect(code.indexOf('Save-Url "$url/$asset"')).toBeGreaterThan(code.indexOf("} else {", skip));
    expect(code).toContain("$exe = $installed");
  });

  test("both downloads come from the one tag behind releases/latest, and a 404 is not retried", () => {
    expect(code).toContain("$request.AllowAutoRedirect = $false");
    expect(code).toContain('$url = "$ReleaseHost/$repo/releases/download/v$want"');
    expect(code).not.toContain("latest/download");
    expect(code).toContain("$status -eq 404 -or $try -ge $DownloadTries");
  });

  test.skipIf(!pwsh)("parses without errors in PowerShell (skipped: pwsh is not installed here)", () => {
    const path = join(import.meta.dir, "..", "install.ps1");
    const cmd = "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:PS1_PATH, [ref]$null, [ref]$e); $e.Count";
    const r = Bun.spawnSync([pwsh!, "-NoProfile", "-NonInteractive", "-Command", cmd], { env: { ...process.env, PS1_PATH: path }, timeout: 30_000 });
    expect(r.stdout.toString().trim()).toBe("0");
  }, 60_000); // cold pwsh start on CI runners exceeds bun's 5 s default; keep above the spawn's 30 s timeout

  test("puts the install dir on this session's PATH after the install, once", () => {
    expect(code.indexOf("Add-SessionPath $binDir")).toBeGreaterThan(code.indexOf("& $exe setup ready"));
    expect(code.lastIndexOf("Add-SessionPath $binDir")).toBeGreaterThan(code.indexOf("& $exe install"));
    expect(code).toContain("$env:Path = \"$Dir;$env:Path\"");
  });

  test.skipIf(!pwsh)("Add-SessionPath adds the dir once, in any case, and keeps the rest (skipped: no pwsh)", () => {
    const fn = script.match(/function Add-SessionPath[\s\S]*?\n}\n/)![0];
    const cmd = `${fn}; $env:Path = 'C:\\a;C:\\b'; Add-SessionPath 'C:\\x\\bin' 6>$null; Add-SessionPath 'c:\\X\\BIN\\' 6>$null; $env:Path`;
    const r = Bun.spawnSync([pwsh!, "-NoProfile", "-NonInteractive", "-Command", cmd], { timeout: 30_000 });
    expect(r.stdout.toString().trim()).toBe("C:\\x\\bin;C:\\a;C:\\b");
  }, 60_000);
});

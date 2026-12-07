<#
.SYNOPSIS
  Installs claude-manager from GitHub Releases on Windows 10 1809+ and Windows 11 (x64, arm64). No admin rights needed.

.DESCRIPTION
  Downloads claude-manager-windows-<arch>.exe and SHA256SUMS over HTTPS, checks the SHA-256, then runs
  "claude-manager.exe install", which copies the binary to %USERPROFILE%\.claude-manager\bin, puts that folder on the
  user PATH and installs the Claude Code hooks. The download is deleted afterwards.

    irm https://github.com/makurosolusi/claude-manager/releases/latest/download/install.ps1 | iex
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Version 2.3.1

  Env: CLAUDE_MANAGER_VERSION (default latest), CLAUDE_MANAGER_REPO (owner/name).
#>
# All of it runs inside one script block, so "irm | iex" leaves no variable, function or preference behind in the
# caller's session, and a truncated download (no closing brace) is a parse error that runs nothing.
& {
[CmdletBinding()]
param(
  [string]$Version = $env:CLAUDE_MANAGER_VERSION
)

$ErrorActionPreference = 'Stop'

$DefaultRepo = 'makurosolusi/claude-manager'
$ReleaseHost = 'https://github.com'
$SumsName = 'SHA256SUMS'
$MinBuild = 17763 # Windows 10 1809

function Get-NativeArch {
  # The machine's own architecture, not this shell's: an x64 PowerShell on an Arm PC still gets the arm64 build.
  $key = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
  $native = (Get-ItemProperty -LiteralPath $key -Name PROCESSOR_ARCHITECTURE).PROCESSOR_ARCHITECTURE
  switch ($native) {
    'AMD64' { return 'x64' }
    'ARM64' { return 'arm64' }
    default { throw "unsupported architecture ${native}: claude-manager supports x64 and arm64" }
  }
}

function Get-ReleaseUrl([string]$Repo, [string]$Ver) {
  if (-not $Ver) { return "$ReleaseHost/$Repo/releases/latest/download" }
  if ($Ver -notmatch '^v?\d+\.\d+\.\d+$') { throw "invalid version '$Ver': expected X.Y.Z" }
  return "$ReleaseHost/$Repo/releases/download/v$($Ver.TrimStart('v'))"
}

function Get-ExpectedSha([string]$SumsFile, [string]$Asset) {
  foreach ($line in Get-Content -LiteralPath $SumsFile) {
    if ($line.Trim() -match '^([0-9a-fA-F]{64})\s+\*?(\S+)$' -and $Matches[2] -eq $Asset) { return $Matches[1].ToLowerInvariant() }
  }
  throw "$Asset is not listed in $SumsName; the release may not have a Windows build"
}

function Save-Url([string]$Url, [string]$OutFile) {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile
  } catch {
    throw "download of $Url failed: $($_.Exception.Message)"
  }
}

function Get-BinDir {
  $base = if ($env:CLAUDE_MANAGER_HOME) { $env:CLAUDE_MANAGER_HOME } else { Join-Path $env:USERPROFILE '.claude-manager' }
  return Join-Path $base 'bin'
}

# "install" only edits the saved user PATH; this window's own PATH is stale until it is told too (once, case-insensitive).
function Add-SessionPath([string]$Dir) {
  $have = @($env:Path -split ';' | ForEach-Object { $_.TrimEnd('\') })
  if ($have -contains $Dir.TrimEnd('\')) { return }
  $env:Path = "$Dir;$env:Path"
  Write-Host "==> Added $Dir to PATH for this window, so claude-manager works here right away"
}

function Install-ClaudeManager([string]$Ver) {
  $build = [Environment]::OSVersion.Version.Build
  if ($build -lt $MinBuild) { throw "Windows build $build is too old: claude-manager needs Windows 10 1809 (build $MinBuild) or later" }
  $repo = if ($env:CLAUDE_MANAGER_REPO) { $env:CLAUDE_MANAGER_REPO } else { $DefaultRepo }
  if ($repo -notmatch '^[\w.-]+/[\w.-]+$') { throw "invalid CLAUDE_MANAGER_REPO '$repo': expected owner/name" }
  # Windows PowerShell 5.1 may still default to TLS 1.0, which GitHub refuses.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue' # the progress bar makes Invoke-WebRequest many times slower

  $arch = Get-NativeArch
  $asset = "claude-manager-windows-$arch.exe"
  $url = Get-ReleaseUrl $repo $Ver
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("claude-manager-install-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $exe = Join-Path $tmp 'claude-manager.exe'
    $sums = Join-Path $tmp $SumsName
    Write-Host "==> Downloading $asset ($(if ($Ver) { "v$($Ver.TrimStart('v'))" } else { 'latest' }))"
    Save-Url "$url/$SumsName" $sums
    Save-Url "$url/$asset" $exe

    Write-Host '==> Verifying checksum (SHA-256)'
    $want = Get-ExpectedSha $sums $asset
    $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash.ToLowerInvariant()
    if ($got -ne $want) { throw "checksum mismatch for ${asset}: expected $want, got $got. Nothing was installed" }

    Write-Host '==> Installing'
    & $exe install
    if ($LASTEXITCODE -ne 0) { throw "claude-manager install exited with code $LASTEXITCODE" }
    Add-SessionPath (Get-BinDir)
  } finally {
    try {
      Remove-Item -LiteralPath $tmp -Recurse -Force
    } catch {
      Write-Warning "could not delete the download folder ${tmp}: $($_.Exception.Message)"
    }
  }

  Write-Host ''
  Write-Host 'Installed. Next steps:'
  Write-Host '  1. claude-manager doctor     (checks the setup)'
  Write-Host '  2. claude-manager dashboard  (opens the dashboard)'
  Write-Host 'Other terminals that are already open need to be restarted to see the new PATH.'
}

Install-ClaudeManager $Version
} @args

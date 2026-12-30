<#
.SYNOPSIS
  Installs, updates or repairs claude-manager from GitHub Releases on Windows 10 1809+ and Windows 11 (x64, arm64).
  Safe to run again. No admin rights needed.

.DESCRIPTION
  Downloads claude-manager-windows-<arch>.exe and SHA256SUMS over HTTPS only when a newer release (or -Version) is not
  installed yet, and checks the SHA-256. Then, every time, runs "claude-manager.exe setup ready": the program in
  %USERPROFILE%\.claude-manager\bin, the user PATH, the Claude Code hooks, Claude Code itself when missing, the service
  and the dashboard. A -Version without "setup ready" gets "install". The download is deleted afterwards.

    irm https://github.com/makurosolusi/claude-manager/releases/latest/download/install.ps1 | iex
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Version 2.3.1

  Env: CLAUDE_MANAGER_VERSION (default latest), CLAUDE_MANAGER_REPO (owner/name), CLAUDE_MANAGER_NO_SERVICE=1.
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
# For tests only (they serve their own release), so it is not in the help above.
if ($env:CLAUDE_MANAGER_RELEASE_DOWNLOAD) { $ReleaseHost = $env:CLAUDE_MANAGER_RELEASE_DOWNLOAD }
$DownloadTries = 3
$RetryWaitSeconds = 2 # doubled after the second try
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

# The version behind /releases/latest, read from its redirect (works in Windows PowerShell 5.1 and PowerShell 7). Both
# downloads then come from that one tag, even when another release lands in between.
function Get-LatestVersion([string]$Repo) {
  $url = "$ReleaseHost/$Repo/releases/latest"
  try {
    $request = [Net.HttpWebRequest]::Create($url)
    $request.Method = 'HEAD'
    $request.AllowAutoRedirect = $false
    $response = $request.GetResponse()
    try { $location = $response.Headers['Location'] } finally { $response.Close() }
  } catch {
    throw "could not resolve the latest release from ${url}: $($_.Exception.Message)"
  }
  if ("$location" -notmatch '/releases/tag/v(\d+\.\d+\.\d+)$') { throw "could not resolve the latest release from ${url} (got '$location')" }
  return $Matches[1]
}

function Get-ExpectedSha([string]$SumsFile, [string]$Asset) {
  foreach ($line in Get-Content -LiteralPath $SumsFile) {
    if ($line.Trim() -match '^([0-9a-fA-F]{64})\s+\*?(\S+)$' -and $Matches[2] -eq $Asset) { return $Matches[1].ToLowerInvariant() }
  }
  throw "$Asset is not listed in $SumsName; the release may not have a Windows build"
}

# A missing file (404) fails at once; anything else is tried again.
function Save-Url([string]$Url, [string]$OutFile) {
  for ($try = 1; ; $try++) {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile
      return
    } catch {
      $status = 0
      if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
      if ($status -eq 404 -or $try -ge $DownloadTries) { throw "download of $Url failed: $($_.Exception.Message)" }
      Write-Warning "download of $Url failed (attempt $try of $DownloadTries), trying again: $($_.Exception.Message)"
      Start-Sleep -Seconds ($try * $RetryWaitSeconds)
    }
  }
}

function Get-BinDir {
  $base = if ($env:CLAUDE_MANAGER_HOME) { $env:CLAUDE_MANAGER_HOME } else { Join-Path $env:USERPROFILE '.claude-manager' }
  return Join-Path $base 'bin'
}

# The version the installed program answers; nothing when there is none or it cannot say (then it is replaced).
function Get-InstalledVersion([string]$Exe) {
  if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { return }
  $line = ''
  try {
    $line = & $Exe -v | Select-Object -First 1
  } catch {
    Write-Host "==> $Exe does not run ($($_.Exception.Message)); replacing it"
  }
  if ("$line" -match '^v?(\d+\.\d+\.\d+)[0-9A-Za-z.+-]*$') { return $Matches[1] }
}

# "install" only edits the saved user PATH; this window's own PATH is stale until it is told too (once, case-insensitive).
function Add-SessionPath([string]$Dir) {
  $have = @($env:Path -split ';' | ForEach-Object { $_.TrimEnd('\') })
  if ($have -contains $Dir.TrimEnd('\')) { return }
  $env:Path = "$Dir;$env:Path"
  Write-Host "==> Added $Dir to PATH for this window, so claude-manager works here right away"
  Write-Host 'Other terminals that are already open need to be restarted to see the new PATH.'
}

function Install-ClaudeManager([string]$Ver) {
  $build = [Environment]::OSVersion.Version.Build
  if ($build -lt $MinBuild) { throw "Windows build $build is too old: claude-manager needs Windows 10 1809 (build $MinBuild) or later" }
  $repo = if ($env:CLAUDE_MANAGER_REPO) { $env:CLAUDE_MANAGER_REPO } else { $DefaultRepo }
  if ($repo -notmatch '^[\w.-]+/[\w.-]+$') { throw "invalid CLAUDE_MANAGER_REPO '$repo': expected owner/name" }
  # Windows PowerShell 5.1 may still default to TLS 1.0, which GitHub refuses.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue' # the progress bar makes Invoke-WebRequest many times slower

  if ($Ver -and $Ver -notmatch '^v?\d+\.\d+\.\d+$') { throw "invalid version '$Ver': expected X.Y.Z" }
  $binDir = Get-BinDir
  $installed = Join-Path $binDir 'claude-manager.exe'
  $have = Get-InstalledVersion $installed
  if ($Ver) { $want = $Ver.TrimStart('v') } else { $want = Get-LatestVersion $repo }

  $tmp = $null
  try {
    if (-not $Ver -and $have -and [version]$have -ge [version]$want) {
      if ([version]$have -gt [version]$want) {
        Write-Host "==> claude-manager $have is newer than the latest release $want"
      } else {
        Write-Host "==> claude-manager $have is already up to date"
      }
      $exe = $installed
      $ready = $have
    } else {
      if (-not $have) {
        Write-Host "==> Installing claude-manager $want"
      } elseif ($have -eq $want) {
        Write-Host "==> Reinstalling claude-manager $want"
      } else {
        Write-Host "==> Updating $have -> $want"
      }
      $arch = Get-NativeArch
      $asset = "claude-manager-windows-$arch.exe"
      $url = "$ReleaseHost/$repo/releases/download/v$want"
      $tmp = Join-Path ([IO.Path]::GetTempPath()) ("claude-manager-install-" + [Guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $tmp | Out-Null
      $exe = Join-Path $tmp 'claude-manager.exe'
      $sums = Join-Path $tmp $SumsName
      Write-Host "==> Downloading $asset (v$want)"
      Save-Url "$url/$SumsName" $sums
      Save-Url "$url/$asset" $exe

      Write-Host '==> Verifying checksum (SHA-256)'
      $expected = Get-ExpectedSha $sums $asset
      $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash.ToLowerInvariant()
      if ($got -ne $expected) { throw "checksum mismatch for ${asset}: expected $expected, got $got. Nothing was installed" }
      $ready = $want
    }

    # "setup ready" prints its own ending; a pinned older release does not have it.
    if (@(& $exe setup --help) -match '^  ready') {
      & $exe setup ready
      $code = $LASTEXITCODE
      $there = Test-Path -LiteralPath $installed
      if ($there) { Add-SessionPath $binDir }
      if ($code -ne 0) {
        if ($there) { throw "claude-manager $ready is installed, but not everything is ready. Run this command again, or: $installed setup ready" }
        throw "claude-manager $ready could not be installed (setup ready exited with code $code). Run this command again"
      }
    } else {
      & $exe install
      if ($LASTEXITCODE -ne 0) { throw "claude-manager install exited with code $LASTEXITCODE" }
      Add-SessionPath $binDir
    }
  } finally {
    if ($tmp) {
      try {
        Remove-Item -LiteralPath $tmp -Recurse -Force
      } catch {
        Write-Warning "could not delete the download folder ${tmp}: $($_.Exception.Message)"
      }
    }
  }
}

Install-ClaudeManager $Version
} @args

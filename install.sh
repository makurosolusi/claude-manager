#!/bin/sh
# Installs the claude-manager binary from GitHub Releases (macOS and Linux).
#   curl -fsSL https://github.com/makurosolusi/claude-manager/releases/latest/download/install.sh | sh
#   curl -fsSL .../install.sh | sh -s -- --version 2.3.1 --quiet
# Env: CLAUDE_MANAGER_VERSION (default latest), CLAUDE_MANAGER_INSTALL_DIR (default ~/.local/bin),
#      CLAUDE_MANAGER_QUIET=1, CLAUDE_MANAGER_FORCE=1, NO_COLOR, HTTPS_PROXY.
# Everything lives in functions and `main` is called on the last line, so a truncated download runs nothing.
set -eu

DEFAULT_REPO="makurosolusi/claude-manager"
BIN="claude-manager"
SUMS="SHA256SUMS"
DEFAULT_NEED_KB=153600 # ~2x the release binary, used when the size cannot be read from the server
SLACK_KB=10240         # headroom on top of the binary size
TMP=""
CHILD="" # pid of the running transfer, killed by the exit trap

usage() {
  cat <<EOF
Install the claude-manager binary from GitHub Releases.

Usage: install.sh [options]
  -V, --version X   install release X (default: latest)
  -f, --force       reinstall even when up to date, and replace a file that is not claude-manager
  -q, --quiet       print only warnings and errors
  -h, --help        show this help

Env: CLAUDE_MANAGER_VERSION, CLAUDE_MANAGER_INSTALL_DIR (default ~/.local/bin), CLAUDE_MANAGER_QUIET=1,
     CLAUDE_MANAGER_FORCE=1, NO_COLOR, HTTPS_PROXY
EOF
}

setup_ui() {
  FANCY=0
  if [ -t 1 ] && [ -t 2 ] && [ -z "${NO_COLOR:-}" ] && [ -z "${CI:-}" ] && [ -n "${TERM:-}" ] && [ "${TERM:-}" != dumb ]; then
    FANCY=1
  fi
  if [ "$FANCY" = 1 ]; then
    ESC="$(printf '\033')"
    B="${ESC}[1m"; BLUE="${ESC}[34m"; RED="${ESC}[31m"; YEL="${ESC}[33m"; GRN="${ESC}[32m"; R="${ESC}[0m"
  else
    B=""; BLUE=""; RED=""; YEL=""; GRN=""; R=""
  fi
}

step() { [ "$QUIET" = 1 ] || printf '%s==>%s %s%s%s\n' "$BLUE" "$R" "$B" "$*" "$R"; }
info() { [ "$QUIET" = 1 ] || printf '    %s\n' "$*"; }
good() { [ "$QUIET" = 1 ] || printf '%s%s%s\n' "$GRN" "$*" "$R"; }
warn() { printf '%swarning:%s %s\n' "$YEL" "$R" "$*" >&2; }

# fail WHAT [HINT...]: say what failed, then why / what to do, and exit 1.
fail() {
  printf '%serror:%s %s\n' "$RED" "$R" "$1" >&2
  shift
  for hint in "$@"; do printf '       %s\n' "$hint" >&2; done
  exit 1
}

cleanup() {
  [ -z "$CHILD" ] || kill "$CHILD" 2>/dev/null || true
  [ -z "$TMP" ] || rm -rf "$TMP"
}

# Prints the version `$1 -v` answers, or nothing when $1 is not a claude-manager: it prints the bare version and nothing
# else, so another program's "mytool 1.2.3" is not one.
version_of() {
  [ -x "$1" ] || return 0
  "$1" -v </dev/null 2>/dev/null | head -n 1 | sed -n 's/^v\{0,1\}\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*[0-9A-Za-z.+-]*\)$/\1/p'
}

human_mb() { awk -v b="${1:-0}" 'BEGIN { printf "%.1f MB", b / 1048576 }'; }

detect_platform() {
  uname_s="$(uname -s)"
  uname_m="$(uname -m)"
  case "$uname_s" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    MINGW* | MSYS* | CYGWIN*)
      fail "this installer does not support Windows ($uname_s)" \
        "In PowerShell run: irm https://github.com/$REPO/releases/latest/download/install.ps1 | iex"
      ;;
    *) fail "unsupported OS $uname_s" "claude-manager supports macOS and Linux." ;;
  esac
  case "$uname_m" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "unsupported architecture $uname_m" "claude-manager supports x86_64 and arm64." ;;
  esac
  if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    arch=arm64 # Rosetta shell on Apple silicon: install the native build
    ROSETTA=1
  fi
  if [ "$os" = linux ]; then
    if ls /lib/ld-musl-* /usr/lib/ld-musl-* >/dev/null 2>&1 || ldd --version 2>&1 | grep -qi musl; then
      fail "unsupported C library: musl (Alpine and similar)" \
        "The release binaries are built for glibc. Use a glibc distribution, or build from source: https://github.com/$REPO"
    fi
  fi
  asset="$BIN-$os-$arch"
}

# Pick a downloader once; curl is preferred, wget is the fallback.
pick_fetcher() {
  if command -v curl >/dev/null 2>&1; then
    FETCH=curl
  elif command -v wget >/dev/null 2>&1; then
    FETCH=wget
    # wget reads the lowercase variable only
    [ -z "${HTTPS_PROXY:-}" ] || [ -n "${https_proxy:-}" ] || export https_proxy="$HTTPS_PROXY"
  else
    fail "neither curl nor wget is installed" "Install curl (for example: apt install curl, or brew install curl) and run this again."
  fi
}

sha_tool() {
  if command -v sha256sum >/dev/null 2>&1; then
    echo "sha256sum"
  elif command -v shasum >/dev/null 2>&1; then
    echo "shasum -a 256"
  fi
}

# Explains a failed transfer. $1 = HTTP status ("000" when none), $2 = transfer exit code, $3 = URL.
explain_fetch() {
  case "$1" in
    404) fail "not found: $3" "Release $tag may not exist, or it has no $asset. See https://github.com/$REPO/releases" ;;
    403 | 429) fail "GitHub refused the request (HTTP $1): likely rate limiting" "Wait a few minutes and run this again, or try from another network." ;;
    000)
      if [ "$FETCH" = curl ] && [ "$2" = 28 ]; then
        fail "transfer stalled or timed out: $3" "Check your internet connection and run this again. The partial download is resumed."
      elif [ "$FETCH" = wget ] && [ "$2" = 8 ]; then
        # wget exits 8 for any 4xx or 5xx and cannot say which, so the text stays neutral.
        fail "the server answered with an error for $3 (wget exit 8)" \
          "Release $tag may not exist, or it has no $asset (see https://github.com/$REPO/releases); or GitHub is busy, so try again in a minute."
      fi
      fail "could not reach $3 (transfer error $2)" \
        "Check your internet connection. Behind a proxy, set HTTPS_PROXY=http://host:port and run this again." ;;
    *) fail "download failed with HTTP $1: $3" "Run this again in a minute; if it keeps failing, report it at https://github.com/$REPO/issues" ;;
  esac
}

# fetch URL OUT [bar]: download with retries and resume, show a progress bar when asked. Sets FETCH_STATS.
fetch() {
  f_url="$1"; f_out="$2"; f_bar="${3:-}"
  f_try=1
  while :; do
    if [ "$FETCH" = curl ]; then
      if [ "$f_bar" = bar ] && [ "$FANCY" = 1 ] && [ "$QUIET" = 0 ]; then f_mode="--progress-bar"; else f_mode="-s"; fi
      # -C - resumes a partial file; speed-limit aborts a stalled transfer instead of hanging forever
      # Runs in the background and is waited on, so a signal sent to the shell alone is handled at once and cleanup can kill it.
      curl -fL "$f_mode" --connect-timeout 15 --speed-limit 1024 --speed-time 30 -C - \
        -w '%{http_code} %{size_download} %{speed_download}' -o "$f_out" "$f_url" </dev/null >"$TMP/.stats" &
      CHILD=$!
      wait "$CHILD" && f_rc=0 || f_rc=$?
      CHILD=""
      f_res="$(cat "$TMP/.stats")"
      f_code="${f_res%% *}"
      [ "$f_rc" = 0 ] && FETCH_STATS="${f_res#* }"
      # curl -C - on an already complete file asks for a range past the end: that is success
      if [ "$f_code" = 416 ]; then f_rc=0; FETCH_STATS="0 0"; fi
    else
      f_flags="-q"
      if [ "$f_bar" = bar ] && [ "$FANCY" = 1 ] && [ "$QUIET" = 0 ] && wget --help 2>&1 | grep -q show-progress; then f_flags="-q --show-progress"; fi
      # shellcheck disable=SC2086
      wget $f_flags -T 30 -t 1 -c -O "$f_out" "$f_url" </dev/null &
      CHILD=$!
      wait "$CHILD" && f_rc=0 || f_rc=$?
      CHILD=""
      f_code=000 # wget exit 8 covers every HTTP error, so it is retried like a network error
      [ "$f_rc" != 0 ] || FETCH_STATS=""
    fi
    [ "$f_rc" = 0 ] && return 0
    [ "$f_rc" -le 128 ] || exit "$f_rc" # killed by a signal: the traps clean up
    case "$f_code" in 4[0-9][0-9]) [ "$f_code" = 429 ] || explain_fetch "$f_code" "$f_rc" "$f_url" ;; esac
    [ "$f_rc" != 33 ] || rm -f "$f_out" # the server cannot resume: start over
    if [ "$f_try" -ge "$RETRIES" ]; then explain_fetch "$f_code" "$f_rc" "$f_url"; fi
    warn "transfer failed (attempt $f_try of $RETRIES), retrying in $((f_try * RETRY_DELAY))s"
    sleep $((f_try * RETRY_DELAY)) &
    CHILD=$!
    wait "$CHILD" || true
    CHILD=""
    f_try=$((f_try + 1))
  done
}

# Prints the final URL of a redirect chain: the tag page behind /releases/latest.
resolve_latest() {
  r_url="$DOWNLOAD_BASE/$REPO/releases/latest"
  if [ "$FETCH" = curl ]; then
    curl -fsSIL --connect-timeout 15 --max-time 60 --retry 2 -o /dev/null -w '%{url_effective}' "$r_url" </dev/null
  else
    wget -q -S --spider --max-redirect=0 -T 30 "$r_url" 2>&1 </dev/null | sed -n 's/^ *[Ll]ocation: *//p' | tail -n 1 | tr -d '\r'
  fi
}

# probe URL: prints "STATUS LENGTH" of the final response to a HEAD request (STATUS 000 when unknown, LENGTH empty when absent).
# A 404 page has its own Content-Length, so the length only counts for a 2xx answer.
probe() {
  if [ "$FETCH" = curl ]; then
    p_out="$(curl -sIL --connect-timeout 15 --max-time 30 -w '\n%{http_code}' "$1" </dev/null 2>/dev/null | tr -d '\r')" || p_out=""
    p_code="$(printf '%s\n' "$p_out" | tail -n 1)"
    p_len="$(printf '%s\n' "$p_out" | sed -n 's/^[Cc]ontent-[Ll]ength: *//p' | tail -n 1)"
  else
    p_out="$(wget -q -S --spider -T 30 "$1" 2>&1 </dev/null | tr -d '\r')" || true
    p_code="$(printf '%s\n' "$p_out" | sed -n 's/^ *HTTP\/[0-9.]* *\([0-9][0-9]*\).*/\1/p' | tail -n 1)"
    p_len="$(printf '%s\n' "$p_out" | sed -n 's/^ *[Cc]ontent-[Ll]ength: *//p' | tail -n 1)"
  fi
  case "$p_code" in 2[0-9][0-9]) ;; *) p_len="" ;; esac
  echo "${p_code:-000} $p_len"
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      -h | --help) usage; exit 0 ;;
      -q | --quiet) QUIET=1 ;;
      -f | --force) FORCE=1 ;;
      -V | --version)
        [ $# -ge 2 ] || fail "$1 needs a value" "Example: --version 2.3.1"
        VERSION="$2"; shift ;;
      --version=*) VERSION="${1#--version=}" ;;
      *) fail "unknown option: $1" "Run with --help for the options." ;;
    esac
    shift
  done
  case "$VERSION" in
    "" | *[!0-9A-Za-z.+_-]*) fail "invalid version: $VERSION" "Use a release such as 2.3.1 or v2.3.1, or latest." ;;
  esac
}

resolve_version() {
  if [ "$VERSION" = latest ]; then
    # Resolve the tag once, so the binary and SHA256SUMS can't come from two different releases if one lands in between.
    final="$(resolve_latest)" || fail "could not resolve the latest release of $REPO" \
      "Check your internet connection (behind a proxy, set HTTPS_PROXY), or pin a release: --version X.Y.Z" \
      "A busybox wget cannot follow the release redirect: install curl, or pin a release."
    case "$final" in */releases/tag/?*) ;; *) fail "could not resolve the latest release of $REPO (got ${final:-nothing})" "Pin a release instead: --version X.Y.Z" ;; esac
    tag="${final##*/}"
  else
    case "$VERSION" in v*) tag="$VERSION" ;; *) tag="v$VERSION" ;; esac
  fi
  new_version="${tag#v}"
  url="$DOWNLOAD_BASE/$REPO/releases/download/$tag"
}

# Looks at what is at the destination: the installed version, whether it is a link, and whether we may replace it.
inspect_destination() {
  dest="$INSTALL_DIR/$BIN"
  old_version=""; was_link=0; link_target=""
  if [ -L "$dest" ]; then was_link=1; link_target="$(readlink "$dest" || true)"; fi
  if [ -d "$dest" ]; then
    fail "$dest is a directory" "Move it away, or set CLAUDE_MANAGER_INSTALL_DIR to another directory."
  fi
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    old_version="$(version_of "$dest")"
    if [ -z "$old_version" ] && [ "$FORCE" != 1 ]; then
      fail "$dest exists but does not look like claude-manager (-v did not print a bare version)" \
        "It was left untouched. Move it away, or run this again with --force to replace it."
    fi
  fi
}

preflight() {
  mkdir -p "$INSTALL_DIR" 2>/dev/null || fail "cannot create $INSTALL_DIR" \
    "Check the permissions of its parent, or set CLAUDE_MANAGER_INSTALL_DIR to a directory you own. This script never uses sudo."
  [ -w "$INSTALL_DIR" ] || fail "no write permission for $INSTALL_DIR" \
    "Set CLAUDE_MANAGER_INSTALL_DIR to a directory you own (the default is ~/.local/bin). This script never uses sudo."
  [ -n "$(sha_tool)" ] || fail "no sha256sum or shasum found to verify the download" \
    "Refusing to install an unverified binary. Install coreutils (sha256sum) or perl's shasum and run this again."
  # The temp dir sits next to the destination so the final rename is atomic and the space check is on the right disk.
  TMP="$(mktemp -d "$INSTALL_DIR/.$BIN-install.XXXXXX" 2>/dev/null)" || fail "cannot create a temp directory in $INSTALL_DIR" \
    "Check the free space and permissions of that directory."
  probe_res="$(probe "$url/$asset")"
  # Fail before any size is shown: a missing release has a body too, and it used to print as "0.0 MB".
  [ "${probe_res%% *}" != 404 ] || explain_fetch 404 0 "$url/$asset"
  size="${probe_res#* }"
  case "$size" in "" | *[!0-9]*) size="" ;; esac
  [ "${size:-0}" -gt 0 ] || size="" # Content-Length 0 means unknown, not an empty file
  if [ -n "$size" ]; then need_kb=$((size / 1024 + SLACK_KB)); else need_kb=$DEFAULT_NEED_KB; fi
  avail_kb="$(df -Pk "$INSTALL_DIR" 2>/dev/null | awk 'NR == 2 { print $4 }')"
  case "$avail_kb" in "" | *[!0-9]*) ;; *)
    [ "$avail_kb" -ge "$need_kb" ] || fail "not enough free space in $INSTALL_DIR: $((avail_kb / 1024)) MB free, need $((need_kb / 1024)) MB" \
      "Free some space or set CLAUDE_MANAGER_INSTALL_DIR to a bigger disk."
  esac
}

verify() {
  expected="$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1; exit }' "$TMP/$SUMS")"
  [ -n "$expected" ] || fail "$asset is not listed in $url/$SUMS" "This release has no build for your platform."
  actual="$($(sha_tool) "$TMP/$asset" | cut -d ' ' -f 1)"
  if [ "$actual" != "$expected" ]; then
    rm -f "$TMP/$asset"
    fail "checksum mismatch for $asset: expected $expected, got $actual" \
      "The download was deleted and nothing was installed. Run this again; if it repeats, report it at https://github.com/$REPO/issues"
  fi
}

next_steps() {
  on_path=1
  case ":$PATH:" in *":$INSTALL_DIR:"*) ;; *) on_path=0 ;; esac
  cmd="$BIN"
  [ "$on_path" = 1 ] || cmd="$dest"
  if [ "$on_path" = 0 ]; then
    warn "$INSTALL_DIR is not in PATH"
  fi
  if [ "$QUIET" = 1 ]; then return 0; fi
  path_line="export PATH=\"$INSTALL_DIR:\$PATH\""
  # shellcheck disable=SC2088 # the tilde is printed for the user to read, not expanded
  case "$(basename "${SHELL:-sh}")" in
    zsh) profile="~/.zshrc" ;;
    bash) profile="~/.bashrc" ;;
    fish) profile=""; path_line="fish_add_path $INSTALL_DIR" ;;
    *) profile="your shell profile" ;;
  esac
  n=1
  printf '\nNext steps:\n'
  if [ "$on_path" = 0 ] && [ "$mismatch" = 0 ]; then
    printf '  %s. Put %s on your PATH%s:  %s\n' "$n" "$INSTALL_DIR" "${profile:+ (add to $profile)}" "$path_line"; n=$((n + 1))
  fi
  if [ "$mismatch" = 1 ]; then
    printf '  %s. %s install    (hooks still run %s until you do; this relinks the live copy)\n' "$n" "$cmd" "${old_version:-the previous version}"
  else
    printf '  %s. %s install    (sets up roles, hooks and policy)\n' "$n" "$cmd"
  fi
  n=$((n + 1))
  if [ "$on_path" = 0 ] && [ "$mismatch" = 1 ]; then
    printf '  %s. Put %s on your PATH%s:  %s\n' "$n" "$INSTALL_DIR" "${profile:+ (add to $profile)}" "$path_line"; n=$((n + 1))
  fi
  printf '  %s. %s doctor     (checks the setup)\n' "$n" "$cmd"
  n=$((n + 1))
  # Over ssh with no display this is a server: the dashboard should outlive the login.
  if [ "$os" = linux ] && [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ] && { [ -n "${SSH_CONNECTION:-}" ] || [ -n "${SSH_TTY:-}" ]; }; then
    printf '  %s. %s service install    (keeps the dashboard running after you log out)\n' "$n" "$cmd"
  fi
}

main() {
  REPO="${CLAUDE_MANAGER_REPO:-$DEFAULT_REPO}"
  DOWNLOAD_BASE="${CLAUDE_MANAGER_RELEASE_DOWNLOAD:-https://github.com}"
  VERSION="${CLAUDE_MANAGER_VERSION:-latest}"
  INSTALL_DIR="${CLAUDE_MANAGER_INSTALL_DIR:-${HOME:-}/.local/bin}"
  QUIET=0; [ -z "${CLAUDE_MANAGER_QUIET:-}" ] || [ "${CLAUDE_MANAGER_QUIET:-}" = 0 ] || QUIET=1
  FORCE=0; [ -z "${CLAUDE_MANAGER_FORCE:-}" ] || [ "${CLAUDE_MANAGER_FORCE:-}" = 0 ] || FORCE=1
  RETRIES=3
  RETRY_DELAY="${CLAUDE_MANAGER_RETRY_DELAY:-2}"
  ROSETTA=0
  setup_ui
  parse_args "$@"
  [ "$INSTALL_DIR" != "/.local/bin" ] || fail "HOME is not set" "Set HOME or CLAUDE_MANAGER_INSTALL_DIR."

  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP

  step "Detecting platform"
  detect_platform
  info "$os-$arch$([ "$ROSETTA" = 0 ] || echo ' (native build; this shell runs under Rosetta)')"
  pick_fetcher

  step "Resolving version"
  resolve_version
  info "$tag$([ "$VERSION" != latest ] || echo ' (latest)')"

  inspect_destination
  if [ -n "$old_version" ] && [ "$old_version" = "$new_version" ] && [ "$FORCE" != 1 ]; then
    good "claude-manager $old_version is already up to date at $dest (use --force to reinstall)"
    exit 0
  fi
  if [ -z "$old_version" ]; then
    step "Installing claude-manager $new_version"
  elif [ "$old_version" = "$new_version" ]; then
    step "Reinstalling claude-manager $new_version"
  else
    step "Updating $old_version -> $new_version"
  fi

  preflight

  step "Downloading $asset${size:+ ($(human_mb "$size"))}"
  fetch "$url/$SUMS" "$TMP/$SUMS"
  fetch "$url/$asset" "$TMP/$asset" bar
  if [ "$QUIET" = 0 ] && [ -n "${FETCH_STATS:-}" ] && [ "${FETCH_STATS%% *}" != 0 ]; then
    stats_bytes="${FETCH_STATS%% *}"; stats_speed="${FETCH_STATS#* }"
    info "$(human_mb "$stats_bytes") at $(human_mb "${stats_speed%.*}")/s"
  fi

  step "Verifying checksum (SHA-256)"
  verify
  info "ok"

  step "Installing to $dest"
  # Replace the link itself, never write through it: the live copy hooks run is promoted only by `claude-manager install`.
  chmod 755 "$TMP/$asset"
  mv -f "$TMP/$asset" "$dest"
  mismatch=0; [ "$was_link" = 0 ] || mismatch=1
  good "Installed claude-manager $new_version"
  if [ "$mismatch" = 1 ]; then
    warn "$dest was a link to ${link_target:-the live copy}; it is now a regular file. Hooks still run ${old_version:-the previous version} until you run: $BIN install"
  fi
  next_steps
}

main "$@"

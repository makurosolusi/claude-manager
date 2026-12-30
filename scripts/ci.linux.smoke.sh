#!/bin/sh
# Smoke test for a headless Linux VPS: installs claude-manager with the real install.sh inside a bare container, then
# checks install, doctor, service status and a folder listing under the home (the /home bug class).
#   scripts/ci.linux.smoke.sh <image> <binary> <asset-name> [nonroot|root]
#   scripts/ci.linux.smoke.sh ubuntu:24.04 dist/claude-manager-linux-x64 claude-manager-linux-x64 nonroot
# Env: SMOKE_RUNTIME (docker; podman works), SMOKE_NETWORK (--network host), SMOKE_HOST (127.0.0.1: how the container
# reaches this machine), SMOKE_BIND (127.0.0.1: where the release server listens; 0.0.0.0 when the container is in a VM),
# SMOKE_PORT (the dashboard port inside the container, 5890).
# The same file runs again inside the container: `--as-root` (installs curl, drops to the user) and `--as-user`.
set -eu

SMOKE_USER_NAME=vps
PORT="${SMOKE_PORT:-5890}"
DEFAULT_PORT=5757 # DEFAULT_DASHBOARD_PORT in src/server/dashboard.api.ts

say() { printf '\n[smoke] %s\n' "$*"; }
die() { printf '\n[smoke] FAIL: %s\n' "$*" >&2; exit 1; }

# --- inside the container, as the user that will own the install -------------------------------------------------
as_user() {
  export PATH="$HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
  say "user $(id -un) (uid $(id -u)), HOME=$HOME"
  case "$HOME" in /home/*|/root) ;; *) die "unexpected HOME $HOME" ;; esac

  # A fake Claude Code: claude-manager only needs a binary that answers --version. First, or install.sh installs the real one.
  # Run outside a throwaway container, this must not overwrite a real one (also not through a link to it).
  claude="$HOME/.local/bin/claude"
  if [ -e "$claude" ] || [ -L "$claude" ]; then
    grep -qF '2.1.0 (Claude Code)' "$claude" || die "$claude exists and is not this test's fake; nothing was changed"
  fi
  mkdir -p "$HOME/.local/bin"
  printf '#!/bin/sh\necho "2.1.0 (Claude Code)"\n' > "$claude"
  chmod 755 "$claude"

  say "install.sh"
  curl -fsSL "$BASE/$REPO/releases/latest/download/install.sh" | CLAUDE_MANAGER_RELEASE_DOWNLOAD="$BASE" sh
  command -v claude-manager >/dev/null || die "claude-manager is not on PATH after install.sh"

  # That one command is all a person runs: it waited for the dashboard itself, also where there is no systemd.
  say "the dashboard after install.sh alone"
  curl -fsS -o /dev/null "http://127.0.0.1:$DEFAULT_PORT/api/session" || die "no dashboard answers on port $DEFAULT_PORT after install.sh"

  say "claude-manager install"
  claude-manager install

  say "claude-manager doctor"
  doctor_rc=0
  claude-manager doctor > "$HOME/doctor.out" 2>&1 || doctor_rc=$?
  cat "$HOME/doctor.out"
  ! grep -q 'FAIL' "$HOME/doctor.out" || die "doctor printed FAIL lines (exit $doctor_rc)"
  grep -q 'Server' "$HOME/doctor.out" || die "doctor has no Server section"

  say "claude-manager service status"
  status="$(claude-manager service status 2>&1 || true)"
  printf '%s\n' "$status"
  case "$status" in *"needs systemd, which is not running"*) ;; *) die "service status lacks the no-systemd text" ;; esac

  say "dashboard + folder listing under $HOME"
  mkdir -p "$HOME/smoke-project"
  claude-manager dashboard --port "$PORT" > "$HOME/dashboard.out" 2>&1 &
  dash=$!
  up=0
  for _ in $(seq 1 60); do
    if curl -fsS "http://127.0.0.1:$PORT/api/session" > "$HOME/session.json" 2>/dev/null; then up=1; break; fi
    kill -0 "$dash" 2>/dev/null || break
    sleep 1
  done
  [ "$up" = 1 ] || { cat "$HOME/dashboard.out"; die "the dashboard did not answer on port $PORT"; }
  token="$(sed -n 's/.*"token":"\([^"]*\)".*/\1/p' "$HOME/session.json")"
  [ -n "$token" ] || die "/api/session gave no token: $(cat "$HOME/session.json")"
  listing="$(curl -fsS -H "x-cm-token: $token" "http://127.0.0.1:$PORT/api/workspace/browse?path=~")" || { cat "$HOME/dashboard.out"; die "browse ~ failed"; }
  kill "$dash" 2>/dev/null || true
  case "$listing" in *unavailable*) die "browse ~ reported unavailable folders: $listing" ;; esac
  case "$listing" in *'"name":"smoke-project"'*) ;; *) die "browse ~ does not list smoke-project: $listing" ;; esac
  say "OK: $(id -un) under $HOME"
}

# --- inside the container, as root ------------------------------------------------------------------------------
as_root() {
  say "container tools (curl is not in the base image)"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends curl ca-certificates > /dev/null
  if [ "$SMOKE_AS" = root ]; then
    export HOME=/root
    as_user
  else
    useradd --create-home --home-dir "/home/$SMOKE_USER_NAME" --shell /bin/sh "$SMOKE_USER_NAME"
    su "$SMOKE_USER_NAME" -s /bin/sh -c "sh /smoke.sh --as-user"
  fi
}

case "${1:-}" in
  --as-root) as_root; exit $? ;;
  --as-user) as_user; exit $? ;;
esac

# --- on the host: serve the release, run the container ----------------------------------------------------------
IMAGE="${1:?image}"; BINARY="${2:?binary}"; ASSET="${3:?asset name}"; AS="${4:-nonroot}"
case "$AS" in nonroot|root) ;; *) die "the 4th argument is nonroot or root, not $AS" ;; esac
RUNTIME="${SMOKE_RUNTIME:-docker}"
NETWORK="${SMOKE_NETWORK---network host}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
LOG="$(mktemp)"
NAME="cm-smoke-$$"

CI_RELEASE_HOST="${SMOKE_BIND:-127.0.0.1}" bun "$HERE/ci.release.serve.ts" "$BINARY" "$ASSET" "$ROOT/install.sh" > "$LOG" 2>&1 &
SERVER=$!
cleanup() { kill "$SERVER" 2>/dev/null || true; wait "$SERVER" 2>/dev/null || true; "$RUNTIME" rm -f "$NAME" > /dev/null 2>&1 || true; rm -f "$LOG"; }
trap cleanup EXIT

PORT_OUT=""
for _ in $(seq 1 20); do
  PORT_OUT="$(sed -n 's/^PORT=//p' "$LOG")"
  [ -z "$PORT_OUT" ] || break
  kill -0 "$SERVER" 2>/dev/null || { cat "$LOG"; die "the release server stopped"; }
  sleep 0.5
done
[ -n "$PORT_OUT" ] || { cat "$LOG"; die "the release server did not start"; }
say "release server on port $PORT_OUT; image $IMAGE as $AS"

# $NETWORK is split on purpose: it holds flags (--network host).
# shellcheck disable=SC2086
"$RUNTIME" run --rm --name "$NAME" $NETWORK \
  -e "BASE=http://${SMOKE_HOST:-127.0.0.1}:$PORT_OUT" -e "REPO=${CLAUDE_MANAGER_REPO:-makurosolusi/claude-manager}" \
  -e "SMOKE_AS=$AS" -e "SMOKE_PORT=$PORT" -e CI=1 \
  -v "$HERE/ci.linux.smoke.sh:/smoke.sh:ro" "$IMAGE" sh /smoke.sh --as-root
